// `audit/sandbox.cjs`, run as an agent runs it, against a `docker` that is a
// script of ours. What it must refuse is the point of it.

import * as assert from 'assert';
import { spawnSync } from 'child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import * as path from 'path';
import { COMMAND_LIMIT_MS, EXIT_NOT_SHOWN, EXIT_SHOWN, Journal } from '../audit/sandbox/journal';
import { EXTENSION_ROOT } from './auditScratch';

const SCRIPT = path.join(EXTENSION_ROOT, 'audit', 'sandbox.cjs');

/** Answers `ps`, `inspect` and `network inspect` from a file; `exec` runs the words after `timeout`'s here. */
const DOCKER = `#!${process.execPath}
const fs = require('fs'), { spawnSync } = require('child_process');
const state = JSON.parse(fs.readFileSync(process.env.FAKE_DOCKER, 'utf8'));
const args = process.argv.slice(2);
if (args[0] === 'ps') console.log(state.containers.map((c) => c.Id).join('\\n'));
else if (args[0] === 'inspect') console.log(JSON.stringify(state.containers));
else if (args[0] === 'network') console.log(JSON.stringify([state.network]));
else if (args[0] === 'exec') {
	const words = args.slice(args.indexOf('timeout') + 4);
	const done = spawnSync(words[0], words.slice(1), { stdio: 'inherit' });
	process.exit(done.status ?? 1);
} else console.log('docker ' + args.join(' '));
`;

suite('audit sandbox script', function () {
	// Each call is a few Node processes.
	this.timeout(30_000);
	let folder: string;
	let state: { containers: any[]; network: any };

	suiteSetup(function () {
		if (process.platform === 'win32') {
			this.skip();
		}
	});
	setup(() => {
		folder = mkdtempSync(path.join(tmpdir(), 'bfast-script-'));
		mkdirSync(path.join(folder, 'bin'));
		writeFileSync(path.join(folder, 'bin', 'docker'), DOCKER);
		chmodSync(path.join(folder, 'bin', 'docker'), 0o755);
		const container = (id: string, labels: object) => ({
			Id: id,
			Name: `/${id}`,
			Config: { Labels: { 'bfast.audit': 'a1', ...labels } },
			State: { Running: true, Status: 'running' },
			HostConfig: { Privileged: false, PortBindings: {}, NetworkMode: 'n' },
			Mounts: [{ Type: 'volume' }],
			NetworkSettings: { Networks: { n: {} } }
		});
		state = {
			containers: [
				container('attacker', {
					'bfast.audit.role': 'attacker',
					'bfast.audit.journal': path.join(folder, 'run', 'sandbox'),
					'bfast.audit.agents': path.join(folder, 'run', 'agents')
				}),
				container('web', { 'com.docker.compose.service': 'web' })
			],
			network: {
				Name: 'n',
				Internal: true,
				Options: { 'com.docker.network.bridge.gateway_mode_ipv4': 'isolated' },
				Labels: { 'bfast.audit': 'a1' }
			}
		};
	});
	teardown(() => rmSync(folder, { recursive: true, force: true }));

	function run(args: string[], input = '', env: NodeJS.ProcessEnv = {}): { code: number | null; out: string; err: string } {
		writeFileSync(path.join(folder, 'state.json'), JSON.stringify(state));
		const done = spawnSync(process.execPath, [SCRIPT, ...args], {
			input,
			encoding: 'utf8',
			env: {
				...process.env,
				...env,
				ELECTRON_RUN_AS_NODE: '1',
				FAKE_DOCKER: path.join(folder, 'state.json'),
				PATH: `${path.join(folder, 'bin')}${path.delimiter}${process.env.PATH}`
			}
		});
		return { code: done.status, out: done.stdout, err: done.stderr };
	}
	const attack = (input: string, agent = 'hunter-1') => run(['a1', 'attack', 'quiz:x', '--agent', agent], input);
	const events = () => {
		const journal = new Journal();
		journal.add(readFileSync(path.join(folder, 'run', 'sandbox', 'events.jsonl'), 'utf8').split('\n'));
		return journal.commands;
	};

	test('an attack is stored byte for byte, run, and its answer passed on', () => {
		const script = '# Reads another one’s quiz\r\necho "it leaks"\nexit 10\n\n';
		const { code, out } = attack(script);
		assert.strictEqual(code, EXIT_SHOWN);
		assert.match(out, /it leaks[^]*sandbox: shown · agents\/hunter-1\/artifacts\/sandbox-0001\.txt/);
		const [command] = events();
		assert.strictEqual(command.title, 'Reads another one’s quiz');
		assert.strictEqual(command.code, 10);
		assert.strictEqual(readFileSync(path.join(folder, 'run', 'sandbox', command.script!), 'utf8'), script);
		assert.match(
			readFileSync(path.join(folder, 'run', 'agents', 'hunter-1', 'artifacts', 'sandbox-0001.txt'), 'utf8'),
			/it leaks/
		);
		assert.strictEqual(attack('exit 11').code, EXIT_NOT_SHOWN);
		assert.match(attack('exit 0').out, /not an answer/);
		assert.strictEqual(events()[2].attempt, 3);
	});

	test('a sandbox that is no longer sealed runs nothing', () => {
		const broken: ((s: typeof state) => void)[] = [
			(s) => (s.network.Internal = false),
			(s) => (s.network.Options = {}),
			(s) => (s.network.Labels = {}),
			(s) => (s.containers[1].Config.Labels = { 'com.docker.compose.service': 'web' }),
			(s) => (s.containers[1].HostConfig.Privileged = true),
			(s) => (s.containers[1].HostConfig.PortBindings = { '80/tcp': [{ HostPort: '80' }] }),
			(s) => (s.containers[1].HostConfig.NetworkMode = 'host'),
			(s) => (s.containers[1].Mounts = [{ Type: 'bind' }]),
			(s) => (s.containers = [])
		];
		const whole = JSON.stringify(state);
		for (const spoil of broken) {
			state = JSON.parse(whole);
			spoil(state);
			const { code, err } = attack('exit 10');
			assert.strictEqual(code, 64, String(spoil));
			assert.match(err, /not sealed|is gone/, String(spoil));
		}
		assert.ok(!existsSync(path.join(folder, 'run')), 'and nothing was written');
	});

	test('where it writes down is the label’s to say, and the environment’s only without one', () => {
		const elsewhere = { BFAST_AUDIT_JOURNAL: path.join(folder, 'else'), BFAST_AUDIT_AGENTS: path.join(folder, 'else-agents') };
		const again = () => run(['a1', 'attack', 'quiz:x', '--agent', 'hunter-1'], 'exit 10', elsewhere);
		assert.strictEqual(again().code, EXIT_SHOWN);
		assert.ok(existsSync(path.join(folder, 'run', 'sandbox', 'events.jsonl')));
		assert.ok(!existsSync(path.join(folder, 'else')), 'an agent beside the user cannot lead its record astray');

		delete state.containers[0].Config.Labels['bfast.audit.journal'];
		delete state.containers[0].Config.Labels['bfast.audit.agents'];
		assert.match(again().out, /artifacts\/sandbox-0001\.txt/);
		assert.ok(existsSync(path.join(folder, 'else', 'events.jsonl')));
		assert.ok(existsSync(path.join(folder, 'else-agents', 'hunter-1', 'artifacts', 'sandbox-0001.txt')));
	});

	test('what is not one of its commands is refused', () => {
		for (const args of [
			['a1', 'exec', '--agent', 'x'],
			['a1', 'run', '--', 'ls'],
			['a1', 'run', '--agent', 'x', '--privileged', '--', 'ls'],
			['a1', 'run', '--agent', '../x', '--', 'ls'],
			['a1', 'run', '--agent', 'x', '--in', 'other', '--', 'ls'],
			['a1', 'logs', 'attacker', '--agent', 'x'],
			['a1', 'attack', '../x', '--agent', 'x'],
			['--help']
		]) {
			assert.strictEqual(run(args, 'exit 10').code, 64, args.join(' '));
		}
		assert.strictEqual(attack('  \n').code, 64);
		assert.strictEqual(attack('x'.repeat(64 * 1024 + 1)).code, 64);
	});

	test('its limit is the one the tab counts with', () => {
		assert.match(readFileSync(SCRIPT, 'utf8'), new RegExp(`const LIMIT_S = ${COMMAND_LIMIT_MS / 1000};`));
	});
});
