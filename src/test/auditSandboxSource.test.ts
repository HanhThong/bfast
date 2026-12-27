import * as assert from 'assert';
import {
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync
} from 'fs';
import * as os from 'os';
import * as path from 'path';
import { buildSandbox } from '../audit/sandbox/sandboxRunner';
import { copySource } from '../audit/sandbox/sourceCopy';
import type { AddressPool } from '../platform/freeSubnet';
import type { ProcessRunner } from '../platform/runProcess';

const SECRET = 'KEY=from-this-machine\n';

/** What Docker and this machine have given away already. */
interface Docker {
	networks?: string[];
	pools?: AddressPool[];
	inUse?: string[];
}

suite('audit sandbox: what a link in the repository can reach', () => {
	let root: string;
	let repo: string;
	let machine: string;
	let stage: string;
	let secret: string;

	setup(function () {
		if (process.platform === 'win32') {
			// Making a link needs a right there that a test cannot count on.
			this.skip();
		}
		root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'bfast-source-')));
		[repo, machine, stage] = ['repo', 'machine', 'stage'].map((name) => path.join(root, name));
		[repo, machine, stage].forEach((folder) => mkdirSync(folder));
		secret = path.join(machine, 'real.env');
		writeFileSync(secret, SECRET, { mode: 0o600 });
		write('docker-compose.yml', 'services: {}\n');
	});

	teardown(() => root && rmSync(root, { recursive: true, force: true }));

	const write = (file: string, text: string): void => {
		mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
		writeFileSync(path.join(repo, file), text);
	};
	const link = (target: string, file: string): void => symlinkSync(target, path.join(repo, file));
	const untouched = (): void => {
		assert.strictEqual(readFileSync(secret, 'utf8'), SECRET);
		assert.strictEqual(statSync(secret).mode & 0o777, 0o600);
	};

	/** Runs `buildSandbox` up to where it would make the volumes, and says what Compose was shown. */
	const build = async (files: string[], envFile?: string, context = '/source', docker: Docker = {}) => {
		const calls: string[][] = [];
		let env: string | undefined;
		let work = '';
		let made: { networks?: unknown } | undefined;
		const runner: ProcessRunner = ({ args = [] }) => {
			calls.push(args);
			const answer = (stdout = ''): ReturnType<ProcessRunner> => ({
				completed: Promise.resolve({ code: 0, stdout, stderr: '' }),
				cancel: () => undefined
			});
			if (args[0] === 'context') {
				return answer('unix:///var/run/docker.sock');
			}
			if (args[0] === 'cp') {
				const copied = args[1].replace(/\/\.$/, '');
				work = path.dirname(copied);
				const file = path.join(copied, '.env');
				env = existsSync(file) ? readFileSync(file, 'utf8') : undefined;
			}
			if (args.includes('config')) {
				return answer(
					JSON.stringify({
						services: {
							web: {
								build: { context, dockerfile: 'Dockerfile' },
								ports: [{ target: 80, published: '1' }]
							}
						}
					})
				);
			}
			if (args[0] === 'network' && args[1] === 'ls') {
				return answer('n1\n');
			}
			if (args[0] === 'network' && args[1] === 'inspect') {
				return answer(JSON.stringify([{ IPAM: { Config: docker.networks?.map((Subnet) => ({ Subnet })) ?? null } }]));
			}
			if (args[0] === 'info' && args[2]?.includes('Pools')) {
				return answer(JSON.stringify(docker.pools ?? null));
			}
			if (args[0] === 'volume' && args[1] === 'create') {
				made = JSON.parse(readFileSync(path.join(work, 'compose.json'), 'utf8')) as typeof made;
				return { completed: Promise.reject(new Error('far enough')), cancel: () => undefined };
			}
			return answer();
		};
		const error = await buildSandbox(
			{ runner, inUse: () => Promise.resolve(docker.inUse) },
			{
				id: 'a1',
				workspace: 'w1',
				source: { kind: 'checkout', folder: repo, files },
				folder: '',
				composeFiles: ['docker-compose.yml'],
				portVariables: ['WEB_PORT'],
				mainPort: undefined,
				journal: path.join(root, 'journal'),
				...(envFile ? { envFile: { file: path.join(repo, envFile), repository: repo } } : {})
			},
			() => undefined,
			new AbortController().signal
		).then(
			() => '',
			(reason: Error) => reason.message
		);
		return { calls, env, error, networks: made?.networks };
	};

	test('a link that leads out of the repository is not copied, and one that stays inside is', async () => {
		write('app/main.js', 'x');
		link(secret, '.env');
		link('../machine/real.env', 'up');
		link('app/main.js', 'main');
		link('not-there', 'dangling');
		const { leftOut } = await copySource(repo, ['.env', 'up', 'main', 'dangling', 'app/main.js'], stage);
		assert.deepStrictEqual(leftOut, ['.env', 'up']);
		assert.ok(!existsSync(path.join(stage, '.env')));
		assert.strictEqual(readFileSync(path.join(stage, 'main'), 'utf8'), 'x');
		assert.ok(lstatSync(path.join(stage, 'dangling')).isSymbolicLink());
	});

	test('a link that leads out by way of another link is not copied either', async () => {
		mkdirSync(path.join(repo, 'a/b'), { recursive: true });
		mkdirSync(path.join(stage, '../machine/x'), { recursive: true });
		write('a/keep', 'x');
		// `a/b/top` is the root, so `top/../machine` is beside it, whatever the text looks like.
		link('../..', 'a/b/top');
		link('top/../machine/real.env', 'a/b/out');
		const { leftOut } = await copySource(repo, ['a/keep', 'a/b/top', 'a/b/out'], stage);
		assert.deepStrictEqual(leftOut, ['a/b/out']);
	});

	test('a tracked folder that became a link is not read through', async () => {
		writeFileSync(path.join(machine, 'key.txt'), 'real key');
		link(machine, 'conf');
		for (const files of [['conf', 'conf/key.txt'], ['conf/key.txt', 'conf'], ['conf/key.txt']]) {
			const { leftOut } = await copySource(repo, files, stage);
			assert.ok(!existsSync(path.join(stage, 'conf')), files.join());
			assert.deepStrictEqual(leftOut, files.filter((file) => file === 'conf'));
		}
	});

	test('test values replace a `.env` that is a link, and never go through it', async () => {
		link(secret, '.env');
		write('.env.audit', 'KEY=made-up\n');
		const out = await build(['.env', '.env.audit', 'docker-compose.yml'], '.env.audit');
		assert.strictEqual(out.env, 'KEY=made-up\n');
		untouched();

		// The same for a link that stays inside the repository.
		rmSync(path.join(repo, '.env'));
		link('shared.env', '.env');
		write('shared.env', 'KEY=shared\n');
		assert.strictEqual(
			(await build(['.env', 'shared.env', 'docker-compose.yml'], '.env.audit')).env,
			'KEY=made-up\n'
		);
	});

	test('test values that are themselves a link out of the repository are refused', async () => {
		link(secret, '.env.audit');
		const { error, env } = await build(['docker-compose.yml'], '.env.audit');
		assert.match(error, /leads out of the repository/);
		assert.strictEqual(env, undefined);
	});

	test('a `.env` that leads out does not reach Compose', async () => {
		link(secret, '.env');
		assert.strictEqual((await build(['.env', 'docker-compose.yml'])).env, undefined);
		untouched();
	});

	test('a build that is not from a folder of the copy is refused before anything is made of it', async () => {
		link(machine, 'ctx');
		const files = ['ctx', 'docker-compose.yml'];
		for (const [context, reason] of [
			['https://example.invalid/x.git', /^web: it is built from https:.*outside the repository/],
			['git@example.invalid:x.git', /outside the repository/],
			['/source/../etc', /outside the repository/],
			['/etc', /outside the repository/],
			['/source/ctx', /^web: it is built from ctx, which is not in the copy/]
		] as const) {
			const { calls, error } = await build(files, undefined, context);
			assert.match(error, reason);
			assert.ok(!calls.some(([kind, verb]) => kind === 'volume' && verb === 'create'), context);
		}
	});

	test('its network is where nobody on this machine is, and nobody who is connected to it', async () => {
		const files = ['docker-compose.yml'];
		const pools = [{ Base: '192.168.0.0/16', Size: 18 }];
		const subnetOf = async (docker: Docker): Promise<unknown> =>
			((await build(files, undefined, undefined, docker)).networks as { default: { ipam?: unknown } }).default.ipam;
		const given = (subnet: string): object => ({ config: [{ subnet }] });

		const taken = { networks: ['192.168.0.0/18', '192.168.128.0/18'], pools };
		assert.deepStrictEqual(await subnetOf({ ...taken, inUse: ['192.168.64.5'] }), given('192.168.192.0/18'));
		assert.deepStrictEqual(await subnetOf({ ...taken, inUse: ['192.168.192.9'] }), given('192.168.64.0/18'));
		assert.match(JSON.stringify(await subnetOf({ inUse: [] })), /"10\.213\.\d+\.0\/24"/);
		assert.strictEqual(await subnetOf({ ...taken, inUse: undefined }), undefined, 'Docker’s own machine: it chooses');

		const { error, calls } = await build(files, undefined, undefined, { ...taken, inUse: ['192.168.64.5', '192.168.192.9'] });
		assert.match(error, /no addresses left/);
		assert.ok(!calls.some(([command]) => command === 'compose'), 'and nothing was started');
	});

	test('Compose reads the user’s files only in a container that has no network and nothing of this machine', async () => {
		const { calls, error } = await build(['docker-compose.yml']);
		assert.strictEqual(error, 'far enough');
		assert.ok(!calls.some(([command]) => command === 'compose'), 'on this machine it was asked nothing');
		const run = calls.find(([command]) => command === 'run') ?? [];
		assert.strictEqual(run[run.indexOf('--network') + 1], 'none');
		assert.ok(run.includes('bfast.audit=a1'), 'and it is removed with everything else');
		for (const flag of ['-v', '--volume', '--mount', '--env-file', '--privileged']) {
			assert.ok(!run.includes(flag), flag);
		}
		const name = run[run.indexOf('--name') + 1];
		const reads = calls.filter((args) => args.includes('config'));
		assert.strictEqual(reads.length, 2);
		assert.ok(reads.every((args) => args[0] === 'exec' && args.includes(name)));
		const removed = calls.findIndex((args) => args[0] === 'rm' && args.includes(name));
		assert.ok(removed > calls.lastIndexOf(reads[1]) && removed < calls.findIndex(([, second]) => second === 'create'));
	});
});
