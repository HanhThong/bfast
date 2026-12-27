// The record Claude Code keeps of a session, in the shape 2.1.357 writes it.

import * as assert from 'assert';
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { AgentLog, projectFolder } from '../audit/agentLog';
import { LineTail } from '../audit/lineTail';

const SENTENCE = 'Your task is in .bfast/security/audit/run-1/prompt.md. Read that file first, then do what it says.';
const at = (second: number): string => new Date(Date.now() - 60_000 + second * 1000).toISOString();

/** Lines as Claude Code writes them. */
const user = (second: number, content: unknown, extra: object = {}): object => ({
	type: 'user',
	timestamp: at(second),
	message: { role: 'user', content },
	...extra
});
const agent = (second: number, block: object, stop = 'tool_use', extra: object = {}): object => ({
	type: 'assistant',
	timestamp: at(second),
	message: { role: 'assistant', stop_reason: stop, content: [block] },
	...extra
});
const call = (second: number, id: string, name: string, input: object): object =>
	agent(second, { type: 'tool_use', id, name, input });
const says = (second: number, text: string, stop = 'tool_use', extra: object = {}): object =>
	agent(second, { type: 'text', text }, stop, extra);
const answer = (second: number, id: string, content = 'ok', failed = false): object =>
	user(second, [{ type: 'tool_result', tool_use_id: id, content, is_error: failed }]);

suite('what the coding agent is doing', () => {
	let root: string;
	let app: string;
	let sessions: string;
	let log: AgentLog;

	const write = (file: string, ...lines: object[]): void => {
		mkdirSync(path.dirname(path.join(sessions, file)), { recursive: true });
		appendFileSync(path.join(sessions, file), lines.map((line) => `${JSON.stringify(line)}\n`).join(''));
	};
	const make = (folder = app, target = folder): AgentLog =>
		new AgentLog({
			projects: path.join(root, 'projects'),
			root: folder,
			target,
			sentence: SENTENCE,
			since: Date.now() - 90_000
		});
	const told = (): string[] =>
		(log.activity?.lines ?? []).map(({ agent: who, kind, text }) => `${who || 'main'} ${kind}: ${text}`);

	setup(() => {
		root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'bfast-agentlog-')));
		app = path.join(root, 'my_app.v2');
		mkdirSync(app);
		sessions = path.join(root, 'projects', projectFolder(app));
		mkdirSync(sessions, { recursive: true });
		log = make();
	});
	teardown(() => rmSync(root, { recursive: true, force: true }));

	test('it begins when the request is sent, and not before', async () => {
		assert.strictEqual(await log.read(), false);
		assert.strictEqual(log.activity, undefined);
		// Another session of the same folder, which only read about this audit.
		write('other.jsonl', user(1, 'What is in there?'), answer(2, 'x', SENTENCE), says(3, SENTENCE));
		await log.read();
		assert.strictEqual(log.started, false);

		write('mine.jsonl', { type: 'queue-operation', content: SENTENCE }, user(4, [{ type: 'text', text: SENTENCE }]));
		assert.strictEqual(await log.read(), true);
		assert.strictEqual(log.started, true);
		assert.deepStrictEqual(told(), []);
	});

	test('each step is said as a person would, with the paths of the project', async () => {
		write(
			'mine.jsonl',
			says(0, 'Something from before the audit.'),
			user(1, SENTENCE),
			call(2, 'a', 'Read', { file_path: path.join(app, 'src', 'auth.ts') }),
			answer(3, 'a'),
			call(4, 'b', 'Bash', { command: 'git ls-files | wc -l', description: 'Count the files' }),
			answer(5, 'b', 'Exit code 1\nno such thing', true),
			call(6, 'c', 'Bash', { command: 'node /ext/audit/sandbox.cjs 1f-2 attack quiz:owner --agent v1 < a.sh' }),
			answer(7, 'c', 'Exit code 10', true),
			call(8, 'd', 'TodoWrite', { todos: [] }),
			agent(9, { type: 'thinking', thinking: 'Hm.' }),
			says(10, 'Two\n\u001b[31mlines\u001b[0m')
		);
		await log.read();
		assert.deepStrictEqual(told(), [
			`main does: Read ${path.join('src', 'auth.ts')}`,
			'main does: Count the files',
			'main fails: Exit code 1 no such thing',
			'main does: Sandbox: attack quiz:owner',
			'main says: Two lines'
		]);
	});

	test('of another branch, a file read in the open folder keeps its whole path', async () => {
		log = make(app, path.join(root, 'branch'));
		write(
			'mine.jsonl',
			user(1, SENTENCE),
			call(2, 'a', 'Read', { file_path: path.join(root, 'branch', 'src', 'auth.ts') }),
			call(3, 'b', 'Read', { file_path: path.join(app, 'src', 'auth.ts') })
		);
		await log.read();
		assert.deepStrictEqual(told(), [
			`main does: Read ${path.join('src', 'auth.ts')}`,
			`main does: Read ${path.join(app, 'src', 'auth.ts')}`
		]);
	});

	test('its helpers write in files of their own, and are named after what they were started for', async () => {
		write('mine.jsonl', user(1, SENTENCE), call(2, 's', 'Agent', { description: 'Hunt in the API', prompt: '…' }));
		write('mine/subagents/agent-a1.meta.json', { description: 'Hunt in the API' });
		write('mine/subagents/agent-a1.jsonl', user(3, 'Look at…'), call(4, 'x', 'Grep', { pattern: 'exec\\(' }));
		await log.read();
		assert.deepStrictEqual(told(), ['main starts: Hunt in the API', 'Hunt in the API does: Grep exec\\(']);
		assert.deepStrictEqual(
			[log.activity?.agents, log.activity?.working, log.activity?.now?.text, log.activity?.now?.agent],
			[1, 1, 'Grep exec\\(', 'Hunt in the API']
		);

		write('mine/subagents/agent-a1.jsonl', answer(5, 'x'), says(6, 'Nothing found.', 'end_turn'));
		assert.strictEqual(await log.read(), true);
		assert.deepStrictEqual([log.activity?.agents, log.activity?.working, log.activity?.now], [1, 0, undefined]);
		assert.strictEqual(await log.read(), false, 'nothing new');
	});

	test('when it stops, what it last said is what the user has to answer', async () => {
		write('mine.jsonl', user(1, SENTENCE), says(2, 'I would start 38 agents.\nShall I?', 'end_turn'));
		await log.read();
		assert.strictEqual(log.activity?.asks, 'I would start 38 agents.\nShall I?');
		write('mine.jsonl', user(3, 'Yes'), says(4, 'Starting.'));
		await log.read();
		assert.strictEqual(log.activity?.asks, undefined);

		write('mine/subagents/agent-a1.jsonl', user(5, 'Look at…'));
		write('mine.jsonl', says(6, 'Waiting for the hunters.', 'end_turn'));
		await log.read();
		assert.strictEqual(log.activity?.asks, undefined, 'it waits for a helper, not for the user');
	});

	test('a question, a limit and an interruption all need the user', async () => {
		const asks = async (...lines: object[]): Promise<string | undefined> => {
			write('mine.jsonl', ...lines);
			await log.read();
			return log.activity?.asks;
		};
		await asks(user(1, SENTENCE));
		assert.strictEqual(
			await asks(call(2, 'q', 'AskUserQuestion', { questions: [{ question: 'Which depth?' }] })),
			'Which depth?'
		);
		assert.strictEqual(await asks(answer(3, 'q')), undefined);
		assert.strictEqual(
			await asks(says(4, 'You have hit your limit.', 'stop_sequence', { isApiErrorMessage: true })),
			'You have hit your limit.'
		);
		assert.strictEqual(await asks(user(5, 'Go on')), undefined);
		assert.match(
			(await asks(user(6, [{ type: 'text', text: '[Request interrupted by user]' }]))) ?? '',
			/interrupted/
		);
		assert.deepStrictEqual(told().slice(-2), ['main fails: You have hit your limit.', 'main fails: Interrupted']);
	});

	test('a session that was not written since the hand-over is not opened', async () => {
		write('old.jsonl', user(1, SENTENCE));
		const before = new Date(Date.now() - 3_600_000);
		utimesSync(path.join(sessions, 'old.jsonl'), before, before);
		await log.read();
		assert.strictEqual(log.started, false);
	});

	test('a folder reached through a link has its sessions under its real name', async function () {
		if (process.platform === 'win32') {
			this.skip();
		}
		symlinkSync(app, path.join(root, 'link'));
		log = make(path.join(root, 'link'));
		write('mine.jsonl', user(1, SENTENCE));
		await log.read();
		assert.strictEqual(log.started, true);
	});

	test('what it cannot read is passed over', async () => {
		write('mine.jsonl', user(1, SENTENCE));
		appendFileSync(
			path.join(sessions, 'mine.jsonl'),
			'{"type":"assistant", broken\n{"type":"assistant"}\n{"type":"assistant","timestamp":"9999","message":{"content":[null,3,{"type":"tool_use"}]}}\n'
		);
		await log.read();
		write('mine.jsonl', says(9, 'Still here.'));
		await log.read();
		assert.ok(told().includes('main says: Still here.'));
	});

	test('a file is read from where the last read stopped, a cut line and a cut character included', async () => {
		const file = path.join(root, 'tail');
		const tail = new LineTail(file);
		assert.deepStrictEqual(await tail.read(), []);
		const bytes = Buffer.from('một\nhai\nba');
		writeFileSync(file, bytes.subarray(0, 2));
		assert.deepStrictEqual(await tail.read(), []);
		writeFileSync(file, bytes);
		assert.deepStrictEqual(await tail.read(), ['một', 'hai']);
		appendFileSync(file, '\n');
		assert.deepStrictEqual(await tail.read(), ['ba']);
		assert.deepStrictEqual(await new LineTail(file, 6).read(), ['ba'], 'of a long one, whole lines at its end');
	});
});
