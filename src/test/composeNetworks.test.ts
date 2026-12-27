import * as assert from 'assert';
import * as os from 'os';
import { DockerComposeProvider } from '../environments/dockerComposeProvider';
import type { EnvironmentDescriptor } from '../environments/environmentProvider';
import { masterStack } from '../environments/masterStack';
import { networkOverride, NoSubnetError, type ComposeStack } from '../platform/composeNetworks';
import type { AddressesHere, AddressPool } from '../platform/freeSubnet';
import type { RunProcessRequest, RunProcessResult } from '../platform/runProcess';
import { SonarQubeProvider } from '../scan/sonarqube/sonarQubeProvider';
import type { ScanServerDescriptor } from '../scan/scanProvider';
import { FakeProcessRunner } from './fakeProcessRunner';

/** The machine where it happened: SSH from behind the default gateway. */
const REMOTE: AddressesHere = {
	here: ['127.0.0.1/8', '172.18.0.2/16', '192.168.32.0/20'],
	others: ['127.0.0.11', '192.168.64.5', '22', '172.18.0.1', '140.82.112.3']
};
const PROJECT = 'bfast-st-1';

interface Engine {
	pools?: AddressPool[];
	networks?: { Name: string; subnet: string; labels?: Record<string, string> }[];
	/** What `config` says the compose files declare. */
	declared?: Record<string, object>;
	broken?: string;
}

function engine({ pools, networks = [], declared, broken }: Engine): FakeProcessRunner {
	const answer = ({ args }: RunProcessRequest): Partial<RunProcessResult> => {
		if (broken && args.includes(broken)) {
			return { stdout: 'not json' };
		}
		if (args[0] === 'info') {
			return { stdout: JSON.stringify(pools ?? null) };
		}
		if (args[0] === 'network' && args[1] === 'ls') {
			return { stdout: networks.map(({ Name }) => `${Name}\n`).join('') };
		}
		if (args[0] === 'network') {
			return {
				stdout: JSON.stringify(
					networks.map(({ Name, subnet, labels }) => ({ Name, Labels: labels, IPAM: { Config: [{ Subnet: subnet }] } }))
				)
			};
		}
		return args.includes('config')
			? { stdout: JSON.stringify({ networks: declared ?? { default: { name: `${PROJECT}_default`, ipam: {} } } }) }
			: {};
	};
	return new FakeProcessRunner({ respond: answer });
}

const asked = (fake: FakeProcessRunner, word: string): RunProcessRequest | undefined =>
	fake.requests.find(({ args }) => args.includes(word));

suite('the addresses of a compose stack’s networks', () => {
	const choose = async (
		about: Engine,
		addresses: AddressesHere | 'unknown' = REMOTE
	): Promise<{ fake: FakeProcessRunner; subnets: Record<string, string> | undefined }> => {
		const fake = engine(about);
		const stack: ComposeStack = {
			runner: fake.runner,
			project: PROJECT,
			files: ['docker-compose.yml', 'more.yml'],
			cwd: '/repo',
			env: {},
			addresses: async () => (addresses === 'unknown' ? undefined : addresses)
		};
		const override = await networkOverride(stack);
		const { networks } = JSON.parse(override?.file ?? '{}') as {
			networks?: Record<string, { labels: Record<string, string>; ipam: { config: { subnet: string }[] } }>;
		};
		return {
			fake,
			subnets:
				networks &&
				Object.fromEntries(
					Object.entries(networks).map(([key, { labels, ipam }]) => {
						assert.strictEqual(labels['bfast.subnet'], ipam.config[0].subnet, 'and it is remembered');
						return [key, ipam.config[0].subnet];
					})
				)
		};
	};

	test('with nobody Docker could cover, it chooses as it always did', async () => {
		for (const others of [
			[],
			['140.82.112.3', '10.0.0.9'],
			// On a link of this machine, which Docker keeps clear of by itself.
			['172.18.0.1', '192.168.33.7']
		]) {
			const { fake, subnets } = await choose({}, { ...REMOTE, others });
			assert.strictEqual(subnets, undefined);
			assert.strictEqual(asked(fake, 'config'), undefined, 'the user’s files are not even read');
		}
		const { fake } = await choose({}, 'unknown');
		assert.strictEqual(fake.requests.length, 0, 'where Docker has a machine of its own, it is not asked');
	});

	test('somebody connected from its pools gets every new network out of their way', async () => {
		const { fake, subnets } = await choose({
			declared: {
				default: { name: `${PROJECT}_default`, ipam: {} },
				back: { name: 'shop-back', driver: 'bridge', internal: true, ipam: {} }
			}
		});
		assert.deepStrictEqual(Object.keys(subnets ?? {}), ['default', 'back']);
		assert.ok(Object.values(subnets ?? {}).every((subnet) => /^10\.213\.\d+\.0\/24$/.test(subnet)));
		assert.strictEqual(new Set(Object.values(subnets ?? {})).size, 2);
		assert.deepStrictEqual(asked(fake, 'config')?.args.slice(0, 7), [
			...['compose', '-p', PROJECT, '--file', 'docker-compose.yml', '--file', 'more.yml']
		]);
	});

	test('what the user decided stays theirs', async () => {
		const { subnets } = await choose({
			declared: {
				own: { name: 'own', ipam: { config: [{ subnet: '172.28.0.0/16' }] } },
				shared: { name: 'shared', external: true },
				lan: { name: 'lan', driver: 'macvlan', ipam: {} },
				six: { name: 'six', enable_ipv6: true, ipam: {} }
			}
		});
		assert.strictEqual(subnets, undefined);
	});

	test('a network that is there is never moved: Compose would stop the stack to do it', async () => {
		const Name = `${PROJECT}_default`;
		assert.strictEqual((await choose({ networks: [{ Name, subnet: '172.19.0.0/16' }] })).subnets, undefined);

		const labels = { 'com.docker.compose.project': PROJECT, 'bfast.subnet': '10.213.9.0/24' };
		const networks = [{ Name, subnet: '10.213.9.0/24', labels }];
		for (const addresses of [REMOTE, { ...REMOTE, others: [] }]) {
			assert.deepStrictEqual((await choose({ networks }, addresses)).subnets, { default: '10.213.9.0/24' });
		}
	});

	test('an administrator’s own pools are kept to', async () => {
		const pools = [{ Base: '192.168.64.0/18', Size: 19 }];
		assert.deepStrictEqual((await choose({ pools })).subnets, { default: '192.168.96.0/19' });
		assert.strictEqual(
			(await choose({ pools: [{ Base: '10.9.0.0/16', Size: 24 }] })).subnets,
			undefined,
			'nobody is connected from these'
		);
		await assert.rejects(
			choose({ pools, networks: [{ Name: 'x', subnet: '192.168.96.0/19' }] }),
			(error) => error instanceof NoSubnetError && /no addresses left/.test(error.message)
		);
	});

	test('a question Docker cannot answer is left for `up` to complain about', async () => {
		for (const broken of ['info', 'inspect', 'config']) {
			const networks = [{ Name: 'x', subnet: '172.19.0.0/16' }];
			assert.strictEqual((await choose({ broken, networks })).subnets, undefined, broken);
		}
	});

	suite('where it is used', () => {
		const addresses = async (): Promise<AddressesHere> => REMOTE;
		const env: EnvironmentDescriptor = {
			id: 'ST-1',
			scope: 'ticket',
			ticketId: 'ST-1',
			branch: 'story/ST-1',
			worktreePath: os.tmpdir(),
			projectName: PROJECT,
			ports: { WEB_PORT: 33000 },
			createdAt: ''
		} as unknown as EnvironmentDescriptor;
		const overlaid = ({ args, stdin }: RunProcessRequest): void => {
			assert.strictEqual(args[args.indexOf('up') - 1], '-', 'the last file is the one on stdin');
			assert.match(String(stdin), /"subnet":"10\.213\./);
		};

		test('an environment’s Start, and no other command of it', async () => {
			const fake = engine({});
			const provider = new DockerComposeProvider(
				{ repositoryRoot: () => os.tmpdir(), settings: () => ({ composeFile: '.' }) } as never,
				fake.runner,
				addresses
			);
			const said: string[] = [];
			await provider.start(env, (progress) => progress.kind === 'output' && said.push(progress.text)).completed;
			overlaid(asked(fake, 'up')!);
			assert.strictEqual(asked(fake, 'config')?.env?.WEB_PORT, '33000');
			assert.match(said.join(''), /kept clear of whoever is connected.*default 10\.213/);

			await provider.stop(env).completed;
			await provider.destroy(env).completed;
			for (const { args, stdin } of fake.requests.filter(({ args }) => args.includes('down'))) {
				assert.ok(!args.includes('-') && stdin === undefined);
			}
		});

		test('compose services brought up for a service’s tests', async () => {
			const fake = engine({});
			const stack = masterStack({
				environments: {
					find: async () => undefined,
					runExclusive: async (_id, work) => work(env, () => undefined)
				},
				settings: () => undefined,
				runner: fake.runner,
				idleTimeoutMs: () => 1000,
				addresses
			});
			await stack.composeUp(['db'], { onOutput: () => undefined, onCancel: () => undefined });
			overlaid(asked(fake, 'up')!);
			assert.deepStrictEqual(asked(fake, 'up')?.args.slice(-2), ['--wait', 'db']);
		});

		test('the SonarQube server', async () => {
			const fake = engine({});
			const provider = new SonarQubeProvider({
				context: { workspaceRoot: () => os.tmpdir(), settings: () => undefined } as never,
				extensionRoot: os.tmpdir(),
				runner: fake.runner,
				clientFor: () => ({ request: async () => ({ status: 200, body: { status: 'UP' } }) }) as never,
				addresses
			});
			const server = { projectName: PROJECT, home: os.tmpdir(), port: 20500 } as ScanServerDescriptor;
			await provider.server.start(server).completed;
			overlaid(asked(fake, 'up')!);
			assert.ok(!asked(fake, 'logs')?.args.includes('-'));
		});
	});
});
