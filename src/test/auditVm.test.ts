// The Isolated VM mode without a virtual machine: what its scripts refuse, what
// BFAST asks of Docker, and what it believes of the files that come out.

import * as assert from 'assert';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'fs';
import { tmpdir } from 'os';
import * as path from 'path';
import type { RunProcessRequest } from '../platform/runProcess';
import { ProcessError, type ProcessRunner } from '../platform/runProcess';
import { INTERNET_PROBES, machineProbes, METADATA_PROBE, type ProbeAnswer } from '../audit/sandbox/sealCheck';
import { INSIDE, IsolatedVm, isolationVerdict, managedSettings } from '../audit/vm/isolatedVm';
import { Machine, machineRefusal } from '../audit/vm/machine';
import { isPlainPath, parseListing, placeOf, ResultFiles, type ListedFile, type ResultRoot } from '../audit/vm/results';
import { EXTENSION_ROOT } from './auditScratch';

const FOLDER = path.join(EXTENSION_ROOT, 'audit', 'vm');
const gate = require(path.join(FOLDER, 'gate.cjs')) as {
	refusal(method: string, url: string, headers: object, body: Buffer): string | undefined;
	outgoing(headers: object, apiKey: string, length: number): Record<string, unknown>;
};
const limiter = require(path.join(FOLDER, 'agent-limit.cjs')) as { admit(folder: string, limit: number): boolean };
const door = require(path.join(FOLDER, 'door.cjs')) as { wordsOf(line: string): string[] | undefined };

suite('audit in an Isolated VM', () => {
	suite('the gate', () => {
		const ask = (body: unknown, url = '/v1/messages?beta=true', method = 'POST', headers = {}) =>
			gate.refusal(method, url, headers, Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)));
		const message = (extra: object = {}, content: unknown = 'hi') => ({
			model: 'm',
			messages: [{ role: 'user', content }],
			...extra
		});

		test('a message to Claude passes, with the tools the agent carries out itself', () => {
			assert.strictEqual(ask(message()), undefined);
			assert.strictEqual(ask(message(), '/v1/messages/count_tokens'), undefined);
			assert.strictEqual(
				ask(message({ tools: [{ name: 'Read' }, { type: 'custom', name: 'x' }, { type: 'bash_20250124', name: 'bash' }] })),
				undefined
			);
			const image = { type: 'image', source: { type: 'base64', data: 'AA' } };
			assert.strictEqual(ask(message({}, [image, { type: 'tool_result', content: [image] }])), undefined);
			// What a tool was called with is text to Claude, whatever it looks like.
			assert.strictEqual(ask(message({}, [{ type: 'tool_use', input: { source: { type: 'url' } } }])), undefined);
		});

		test('nothing else does, nor a message that has Anthropic fetch something', () => {
			assert.ok(ask('{}', '/v1/files'));
			assert.ok(ask('{}', '/v1/messages/../files'));
			assert.ok(ask('{}', 'http://evil.example/v1/messages'));
			assert.ok(ask(message(), '/v1/messages', 'GET'));
			assert.ok(ask('not json'));
			assert.ok(ask('[]'));
			assert.ok(ask(message(), '/v1/messages', 'POST', { 'content-encoding': 'gzip' }));
			for (const type of ['web_fetch_20250910', 'web_search_20250305', 'code_execution_20250825', 'mcp_toolset', 'new_1']) {
				assert.ok(ask(message({ tools: [{ type, name: 'x' }] })), type);
			}
			assert.ok(ask(message({ mcp_servers: [] })));
			assert.ok(ask(message({ container: 'c' })));
			const away = { type: 'image', source: { type: 'url', url: 'https://evil.example/?d=1' } };
			assert.ok(ask(message({}, [away])));
			assert.ok(ask(message({}, [{ type: 'tool_result', content: [away] }])));
			assert.ok(ask(message({}, [{ type: 'document', source: { type: 'file', file_id: 'f' } }])));
			assert.ok(ask({ ...message(), system: [away] }));
		});

		test('the API key is its own, and whatever the machine sends for one is dropped', () => {
			const sent = {
				authorization: 'Bearer theirs',
				'X-Api-Key': 'theirs',
				cookie: 'a=b',
				host: 'x',
				'anthropic-beta': 'some-2026-01-01'
			};
			assert.deepStrictEqual(gate.outgoing(sent, 's', 2), {
				'anthropic-beta': 'some-2026-01-01',
				'content-length': 2,
				'x-api-key': 's'
			});
		});
	});

	test('as many agents start as the user allowed, and not one more', () => {
		const folder = path.join(mkdtempSync(path.join(tmpdir(), 'bfast-limit-')), 'started');
		try {
			assert.deepStrictEqual([1, 2, 3, 4].map(() => limiter.admit(folder, 3)), [true, true, true, false]);
			assert.strictEqual(limiter.admit(folder, 4), true, 'a count goes on where it was');
			assert.throws(() => limiter.admit(path.join(FOLDER, 'gate.cjs', 'x'), 3), 'and none starts uncounted');
		} finally {
			rmSync(path.dirname(folder), { recursive: true, force: true });
		}
	});

	test('the agents’ settings hold them to that, and offer nothing that starts agents unseen', () => {
		const { permissions, hooks } = managedSettings(40) as {
			permissions: { deny: string[] };
			hooks: { PreToolUse: { matcher: string; hooks: { command: string }[] }[] };
		};
		for (const tool of ['WebFetch', 'WebSearch', 'Workflow', 'Bash(claude *)']) {
			assert.ok(permissions.deny.includes(tool), tool);
		}
		const [{ matcher, hooks: [hook] }] = hooks.PreToolUse;
		assert.ok(['Agent', 'Task'].every((tool) => new RegExp(`^(${matcher})$`).test(tool)));
		assert.match(hook.command, /agent-limit\.cjs 40$/);
	});

	test('the door takes words and nothing else', () => {
		assert.deepStrictEqual(door.wordsOf('{"args":["a1","status"]}'), ['a1', 'status']);
		for (const bad of ['', 'x', '{}', '{"args":"ls"}', '{"args":[1]}', '{"args":["a\\u0000b"]}', 'null']) {
			assert.strictEqual(door.wordsOf(bad), undefined, bad);
		}
	});

	suite('what comes out', () => {
		let folder: string;
		setup(() => {
			folder = path.join(mkdtempSync(path.join(tmpdir(), 'bfast-results-')), 'run');
			mkdirSync(folder);
		});
		teardown(() => rmSync(path.dirname(folder), { recursive: true, force: true }));

		const listed = (file: string, size: number, time = 1, root: ResultRoot = 'run'): ListedFile => ({ root, file, size, time });
		const answer = (...pieces: [ListedFile, string, number?][]): string =>
			pieces
				.map(([{ root, file }, text, from = 0]) =>
					JSON.stringify({ root, file, from, content: Buffer.from(text).toString('base64') })
				)
				.join('\n');

		test('no name leads out of the run’s folder', () => {
			for (const good of ['findings.json', 'agents/hunter-1/artifacts/a b.txt', 'attacks/quiz%3Aidor/1.script']) {
				assert.ok(isPlainPath(good), good);
			}
			for (const bad of [
				...['', '/etc/passwd', '../x', 'a/../../x', 'a//b', './a', 'a/.', 'C:\\x', 'a\\b', 'a\nb', 'a\0b', 'x:y'],
				...['a.', 'a ', 'a/'.repeat(12) + 'b', 'x'.repeat(300)]
			]) {
				assert.ok(!isPlainPath(bad), JSON.stringify(bad));
				assert.strictEqual(placeOf({ root: 'run', file: bad }), undefined);
			}
		});

		test('BFAST’s own files are not the agent’s to write', () => {
			for (const own of ['audit.json', 'AUDIT.JSON', 'prompt.md', 'replays.jsonl', 'sandbox/events.jsonl', 'replays/a', 'fix/1.md', 'sessions/x']) {
				assert.strictEqual(placeOf({ root: 'run', file: own }), undefined, own);
			}
			assert.strictEqual(placeOf({ root: 'run', file: 'findings.json' }), 'findings.json');
			assert.strictEqual(placeOf({ root: 'journal', file: 'events.jsonl' }), 'sandbox/events.jsonl');
			assert.strictEqual(placeOf({ root: 'claude', file: '-audit-source/a.jsonl' }), 'sessions/-audit-source/a.jsonl');
			assert.strictEqual(placeOf({ root: 'claude', file: 'settings.json' }), undefined);
		});

		test('a file is taken whole, and a log goes on where it was', async () => {
			const files = new ResultFiles(folder);
			const report = listed('REPORT.md', 4);
			const log = listed('events.jsonl', 2, 1, 'journal');
			assert.strictEqual(
				files.wanted([listed('run-metadata.json', 1), report, log]).at(-1)!.file,
				'run-metadata.json',
				'that it is over comes last'
			);
			const asked = files.wanted([report, log]);
			assert.deepStrictEqual(asked.map(({ file, from }) => [file, from]), [['REPORT.md', 0], ['events.jsonl', 0]]);
			assert.strictEqual((await files.take([report, log], asked, answer([report, 'four'], [log, 'a\n']))).length, 2);
			assert.deepStrictEqual(files.wanted([report, log]), [], 'nothing new, nothing fetched');

			const [later, more] = [listed('REPORT.md', 6, 2), listed('events.jsonl', 4, 2, 'journal')];
			const again = files.wanted([later, more]);
			assert.deepStrictEqual(again.map(({ from }) => from), [0, 2]);
			await files.take([later, more], again, answer([later, 'longer'], [more, 'b\n', 2]));
			assert.strictEqual(readFileSync(path.join(folder, 'REPORT.md'), 'utf8'), 'longer');
			assert.strictEqual(readFileSync(path.join(folder, 'sandbox', 'events.jsonl'), 'utf8'), 'a\nb\n');

			// A log that got shorter is another file by now.
			const [anew] = files.wanted([listed('events.jsonl', 1, 3, 'journal')]);
			assert.strictEqual(anew.from, 0);
		});

		test('an answer nobody asked for is not written', async () => {
			const files = new ResultFiles(folder);
			const real = listed('findings.json', 2);
			const asked = files.wanted([real]);
			assert.deepStrictEqual(
				await files.take(
					[real, listed('../x', 1), listed('audit.json', 1)],
					asked,
					[answer([listed('../x', 1), 'x'], [listed('audit.json', 1), 'x'], [listed('other', 1), 'x'], [real, '[]', 7]), 'x', 'null'].join('\n')
				),
				[]
			);
			assert.deepStrictEqual(readdirSync(folder), []);
			assert.deepStrictEqual(readdirSync(path.dirname(folder)), ['run'], 'nor beside the folder');
		});

		/** Looks until nothing is wanted any more, at a machine that answers with what is in `held`. */
		async function look(files: ResultFiles, held: [ListedFile, string][], looks: number): Promise<string[]> {
			const listing = held.map(([entry]) => entry);
			const order: string[] = [];
			for (let i = 0; i < looks; i++) {
				const asked = files.wanted(listing);
				if (asked.length === 0) {
					return order;
				}
				order.push(...asked.map(({ file }) => file));
				const pieces = asked.map(({ root, file, from, most }): [ListedFile, string, number] => {
					const [entry, text] = held.find(([one]) => one.root === root && one.file === file)!;
					return [entry, text.slice(from, from + most), from];
				});
				await files.take(listing, asked, answer(...pieces));
			}
			throw new Error(`still wanted after ${looks} looks: ${files.wanted(listing).map(({ file }) => file).join(', ')}`);
		}
		const MB = 1024 * 1024;
		const big = (name: string, size: number): [ListedFile, string] => [listed(name, size), 'x'.repeat(size)];

		test('a big file does not keep the results in the machine', async function () {
			this.timeout(20_000);
			const files = new ResultFiles(folder);
			const order = await look(
				files,
				[
					big('agents/dump.bin', 20 * MB),
					big('core', 33 * MB),
					[listed('findings.json', 2), '[]'],
					[listed('run-metadata.json', 2), '{}']
				],
				4
			);
			assert.deepStrictEqual(order, ['findings.json', 'run-metadata.json', 'agents/dump.bin'], 'what counts comes first');
			assert.strictEqual(readFileSync(path.join(folder, 'findings.json'), 'utf8'), '[]');
			assert.strictEqual(statSync(path.join(folder, 'agents', 'dump.bin')).size, 20 * MB, 'whole');
			assert.ok(!existsSync(path.join(folder, 'core')), 'too big, and half of it is of no use');
			assert.deepStrictEqual(files.leftOut, ['core']);
		});

		test('a file that does not fit into this look waits, and is never written by halves', async function () {
			this.timeout(20_000);
			const files = new ResultFiles(folder);
			const held = [big('a.bin', 10 * MB), big('b.bin', 10 * MB)];
			const listing = held.map(([entry]) => entry);
			assert.deepStrictEqual(files.wanted(listing).map(({ file }) => file), ['a.bin']);
			await look(files, held, 3);
			assert.strictEqual(statSync(path.join(folder, 'b.bin')).size, 10 * MB);
		});

		test('that it is over never comes before what it is about', () => {
			const order = new ResultFiles(folder).wanted([
				listed('notes.md', 1),
				listed('run-metadata.json', 1),
				listed('events.jsonl', 9, 1, 'journal'),
				listed('findings.json', 9),
				listed('REPORT.md', 9)
			]);
			assert.deepStrictEqual(
				order.map(({ file }) => file),
				['findings.json', 'REPORT.md', 'events.jsonl', 'run-metadata.json', 'notes.md']
			);
			const crowded = new ResultFiles(folder).wanted([
				listed('findings.json', 9 * MB),
				listed('REPORT.md', 9 * MB),
				listed('run-metadata.json', 1)
			]);
			assert.deepStrictEqual(crowded.map(({ file }) => file), ['findings.json'], 'nor when there is no room for all of it');
		});

		test('a file written again and again costs no more than it holds', async () => {
			const files = new ResultFiles(folder, { all: 1_000, spare: 400 });
			for (let time = 1; time <= 20; time++) {
				await look(files, [[listed('coverage-ledger.json', 300, time), 'x'.repeat(300)]], 2);
			}
			await look(files, [[listed('findings.json', 2), '[]']], 2);
			assert.ok(existsSync(path.join(folder, 'findings.json')));
		});

		test('a machine full of files fills this one only so far, and the results still come', async () => {
			const files = new ResultFiles(folder, { all: 1_000, spare: 400 });
			const held = ['a.bin', 'b.bin', 'c.bin', 'findings.json'].map((name) => big(name, 250));
			assert.deepStrictEqual(await look(files, held, 5), ['findings.json', 'a.bin']);
			assert.deepStrictEqual(files.leftOut, ['b.bin', 'c.bin']);
		});

		test('a log written down twice is there once', async () => {
			const files = new ResultFiles(folder);
			const [first, more] = [listed('events.jsonl', 2, 1, 'journal'), listed('events.jsonl', 4, 2, 'journal')];
			await files.take([first], files.wanted([first]), answer([first, 'a\n']));
			const asked = files.wanted([more]);
			await Promise.all([
				files.take([more], asked, answer([more, 'b\n', 2])),
				files.take([more], asked, answer([more, 'b\n', 2]))
			]);
			assert.strictEqual(readFileSync(path.join(folder, 'sandbox', 'events.jsonl'), 'utf8'), 'a\nb\n');
		});

		suite('of a machine', () => {
			let held: Record<string, string>;
			let reads: number;
			let atOnce: number;
			/** What `list` names and `read` does not answer. */
			let gone: string[];
			let vm: IsolatedVm;
			setup(() => {
				held = {};
				gone = [];
				reads = 0;
				atOnce = 0;
				let now = 0;
				const runner: ProcessRunner = ({ args, stdin }) => ({
					completed: (async () => {
						atOnce = Math.max(atOnce, ++now);
						await new Promise((done) => setTimeout(done, 5));
						now--;
						const stdout =
							args.at(-1) === 'list'
								? JSON.stringify(Object.entries(held).map(([file, text]) => listed(file, text.length, text.length, 'journal')))
								: (JSON.parse(String(stdin)) as { file: string; from: number; most: number }[])
										.filter(({ file }) => !gone.includes(file))
										.map(({ file, from, most }) => answer([listed(file, 0, 0, 'journal'), held[file].slice(from, from + most), from]))
										.join('\n');
						reads += args.at(-1) === 'read' ? 1 : 0;
						return { code: 0, stdout, stderr: '' };
					})(),
					cancel: () => undefined
				});
				vm = new IsolatedVm({
					runner,
					folder: FOLDER,
					sandboxScript: '',
					apiKey: async () => undefined,
					size: () => ({ cpus: 1, memoryGb: 1 }),
					openTerminal: () => undefined
				});
			});
			teardown(() => vm.dispose());
			const got = (file: string): string => readFileSync(path.join(folder, 'sandbox', ...file.split('/')), 'utf8');

			test('two looks come one after the other, and a log is there once', async () => {
				held = { 'events.jsonl': 'a\n' };
				await vm.pull('a1-1', folder, { now: true });
				held = { 'events.jsonl': 'a\nb\n', 'log/0001.txt': 'out' };
				await Promise.all([vm.pull('a1-1', folder, { now: true }), vm.pull('a1-1', folder, { now: true })]);
				assert.strictEqual(got('events.jsonl'), 'a\nb\n');
				assert.strictEqual(got('log/0001.txt'), 'out');
				assert.strictEqual(atOnce, 1);
			});

			test('what is gone by now holds nothing up, also when all is asked for', async function () {
				this.timeout(20_000);
				const text = 'x'.repeat(20 * MB);
				held = { 'log/0001.txt': 'a', 'log/0002.txt': `${text}b`, 'log/0003.txt': `${text}cc` };
				gone = ['log/0001.txt', 'log/0002.txt'];
				await vm.pull('a1-1', folder, { now: true });
				assert.strictEqual(got('log/0003.txt').length, 20 * MB + 2);
				assert.ok(reads < 6, String(reads));
			});
		});

		test('a listing that cannot be read is an empty one', () => {
			for (const bad of ['', '{}', 'null', '[null,1,{"root":"etc","file":"a","size":1,"time":1},{"root":"run","file":"a","size":-1,"time":1}]']) {
				assert.deepStrictEqual(parseListing(bad), [], bad);
			}
		});
	});

	suite('the machine', () => {
		let calls: { args: string[]; stdin?: string }[];
		let answers: (args: string[]) => string | Error;
		const runner: ProcessRunner = ({ args, stdin }: RunProcessRequest) => {
			calls.push({ args, ...(stdin === undefined ? {} : { stdin: String(stdin) }) });
			const found = answers(args);
			return {
				completed:
					found instanceof Error
						? Promise.reject(new ProcessError('failed', found.message, { code: 1, stdout: '', stderr: found.message }))
						: Promise.resolve({ code: 0, stdout: found, stderr: '' }),
				cancel: () => undefined
			};
		};
		const about = (extra: object = {}): string =>
			JSON.stringify([
				{
					State: { Running: true },
					HostConfig: { Privileged: false, CapAdd: null, PortBindings: {} },
					Mounts: [{ Type: 'volume' }, { Type: 'tmpfs' }],
					NetworkSettings: { Networks: {} },
					...extra
				}
			]);
		setup(() => {
			calls = [];
			answers = () => '';
		});
		const machine = () => new Machine({ runner, folder: FOLDER }, 'a1-1');

		test('it is locked by Docker, and that is read back', async () => {
			answers = (args) => (args[0] === 'inspect' ? about() : '');
			await machine().lock();
			assert.deepStrictEqual(calls[0].args, ['network', 'disconnect', '-f', 'bridge', 'bfast-audit-a1-1-machine']);
			for (const [spoilt, why] of [
				[{ NetworkSettings: { Networks: { bridge: {} } } }, /still has a network/],
				[{ State: { Running: false } }, /not running/],
				[{ HostConfig: { Privileged: true } }, /rights/],
				[{ HostConfig: { CapAdd: ['NET_ADMIN'] } }, /rights/],
				[{ HostConfig: { PortBindings: { '22/tcp': [{ HostPort: '22' }] } } }, /opens a port/],
				[{ Mounts: [{ Type: 'bind' }] }, /mounts something/]
			] as [object, RegExp][]) {
				answers = () => about(spoilt);
				await assert.rejects(machine().requireLocked(), why);
			}
		});

		test('the gate gets the API key by its input alone, and lies outside the machine', async () => {
			await machine().openGate('w', 'S3CRET', 'https://api.anthropic.com');
			assert.ok(calls.every(({ args }) => !args.join(' ').includes('S3CRET')), 'never in a command line');
			assert.strictEqual(calls.at(-1)!.stdin, 'S3CRET');
			const run = calls.find(({ args }) => args[0] === 'run')!.args;
			assert.ok(run.includes('--read-only') && run.includes('ALL') && run.includes('no-new-privileges'));
			assert.ok(run.includes('bfast.audit=a1-1'), 'removed with the rest');
			assert.ok(!run.includes('-p') && !run.some((word) => word.startsWith('/') && word.includes(':/')), 'no port, no folder of ours');
		});

		test('what QEMU says is an error, and silence is success', async () => {
			answers = (args) => (args.includes('monitor') ? '{"QMP":{}}\n{"return":{}}\n{"return":""}\n' : '');
			await machine().keep();
			answers = (args) => (args.includes('monitor') ? '{"return":{}}\n{"return":"Error: no space\\r\\n"}\n' : '');
			await assert.rejects(machine().keep(), /could not be kept: Error: no space/);
		});

		test('a machine that stopped says why', async () => {
			answers = (args) => (args[0] === 'inspect' ? 'false\n' : 'BFAST: stopped: less than 3 GB of disk is left\n');
			await assert.rejects(machine().requireRunning(), /machine stopped\. stopped: less than 3 GB/);
			answers = () => new Error('No such object');
			await assert.rejects(machine().requireRunning(), /gone/);
		});

		test('the setup screen is told what is missing, and Docker is not asked in a circle', async () => {
			answers = (args) => (args[0] === 'info' ? 'linux x86_64\n' : new Error('"/dev/kvm": no such file or directory'));
			const vm = new IsolatedVm({
				runner,
				folder: FOLDER,
				sandboxScript: '',
				apiKey: async () => undefined,
				size: () => ({ cpus: 1, memoryGb: 4 }),
				openTerminal: () => undefined
			});
			let told = 0;
			// As the tab does: whatever changed, it asks for the whole screen again.
			const look = async (): Promise<void> => void (told++, await vm.state(() => void look()));
			assert.deepStrictEqual(await vm.state(() => void look()), { checking: true, firstTime: false, hasKey: false });
			for (let i = 0; told === 0 && i < 400; i++) {
				await new Promise((done) => setTimeout(done, 20));
			}
			const asked = calls.length;
			await new Promise((done) => setTimeout(done, 50));
			assert.strictEqual(told, 1);
			assert.strictEqual(calls.length, asked);
			const { checking, refusal, hasKey } = await vm.state(() => undefined);
			assert.deepStrictEqual([checking, hasKey], [false, false]);
			assert.match(refusal!, /no KVM/);
		});

		test('why there can be no machine is said in words', async () => {
			const refusal = () => machineRefusal({ runner, folder: FOLDER });
			answers = (args) => (args[0] === 'info' ? 'linux x86_64\n' : '');
			assert.strictEqual(await refusal(), undefined);
			const probe = calls.at(-1)!.args;
			assert.ok(probe.includes('/dev/kvm') && probe.includes('ALL'), 'it asks for the device and for no right');
			answers = (args) => (args[0] === 'info' ? 'linux x86_64\n' : new Error('error gathering device information while adding custom device "/dev/kvm": no such file or directory'));
			assert.match((await refusal())!, /no KVM/);
			answers = () => 'linux aarch64\n';
			assert.match((await refusal())!, /64-bit Intel or AMD/);
			answers = () => new Error('Cannot connect to the Docker daemon');
			assert.match((await refusal())!, /Docker daemon/);
		});
	});

	test('isolated means: reachable from elsewhere, and from the machine never and not now', () => {
		const probes = [...machineProbes(['172.18.0.2'], 1), ...INTERNET_PROBES, METADATA_PROBE];
		const answer = (...open: string[]): ProbeAnswer => ({ open, routes: 1, addresses6: 0 });
		const all = answer('this machine at 172.18.0.2', 'the Internet by address', 'a name lookup');
		const net = answer('the Internet by address');
		const verdict = (...args: (ProbeAnswer | undefined)[]) => {
			const found = isolationVerdict(probes, args[0], args[1], args[2]);
			return found.sealed ? 'sealed' : `${found.kind}: ${found.message}`;
		};
		assert.strictEqual(verdict(all, net, answer()), 'sealed');
		assert.match(verdict(all, all, answer()), /open: .*reached this machine at 172\.18\.0\.2 while your stack was built/);
		assert.match(verdict(all, net, net), /open: .*still reaches the Internet/);
		assert.match(verdict(net, net, answer()), /unchecked: .*services of this machine/, 'a probe that never works proves nothing');
		assert.match(verdict(all, net, undefined), /unchecked/);
	});

	test('the shipped files agree with what BFAST calls them', () => {
		const read = (file: string) => readFileSync(path.join(FOLDER, file), 'utf8');
		assert.match(read('user-data'), /^#cloud-config\n/);
		for (const token of ['@KEY@', '@AGENT@']) {
			assert.ok(read('user-data').includes(token) && read('provision.sh').includes(token), token);
		}
		assert.match(read('start.sh'), new RegExp(`cd ${INSIDE.source}`));
		assert.ok(read('files.cjs').includes(`run: '${INSIDE.run}'`));
		// Both walls: no right to change the firewall, and none for QEMU to start a program.
		assert.match(read('qemu.sh'), /spawn=deny/);
		assert.match(read('host.sh'), /10\.0\.0\.0\/8[^\n]*169\.254\.0\.0\/16[^\n]*192\.168\.0\.0\/16/);
		assert.doesNotMatch(read('start.sh') + read('agent.Dockerfile'), /docker\.sock/);
	});
});
