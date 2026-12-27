import * as assert from 'assert';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import * as path from 'path';
import {
	attackResult,
	attacks,
	brokeInARow,
	COMMAND_LIMIT_MS,
	commandState,
	Journal
} from '../audit/sandbox/journal';
import { JournalReader, MAX_OUTPUT_LINES, plainText } from '../audit/sandbox/journalReader';

const AT = '2026-12-22T10:15:20.000Z';
const start = (n: number, fingerprint?: string, extra: object = {}): string =>
	JSON.stringify({
		n,
		at: AT,
		event: 'start',
		kind: fingerprint ? 'attack' : 'run',
		agent: 'hunter-1',
		...(fingerprint
			? { fingerprint, attempt: n, script: `attacks/${fingerprint}/${n}.script`, title: `Title ${fingerprint}` }
			: { command: 'ls' }),
		...extra
	});
const end = (n: number, code?: number): string =>
	JSON.stringify({ n, at: AT, event: 'end', ...(code === undefined ? {} : { code }), ms: 900 });

suite('audit journal', () => {
	test('only 10 and 11 are answers', () => {
		assert.strictEqual(attackResult(10), 'shown');
		assert.strictEqual(attackResult(11), 'not-shown');
		for (const code of [0, 1, 2, 12, 64, 137, undefined, null]) {
			assert.strictEqual(attackResult(code), 'broke', String(code));
		}
	});

	test('a command with no end is running until its limit has passed, and then stopped', () => {
		const journal = new Journal();
		journal.add([start(1, 'a')]);
		const [command] = journal.commands;
		assert.strictEqual(commandState(command, Date.parse(AT) + COMMAND_LIMIT_MS), 'running');
		assert.strictEqual(commandState(command, Date.parse(AT) + COMMAND_LIMIT_MS + 60_000), 'stopped');
	});

	test('a row per finding, the newest on top, remembering the attempt that showed it', () => {
		const journal = new Journal();
		journal.add([start(1, 'a'), end(1, 10), start(2, 'b'), end(2, 11), start(3), end(3, 0), start(4, 'a'), end(4, 1)]);
		const rows = attacks(journal.commands, Date.parse(AT));
		assert.deepStrictEqual(
			rows.map((row) => [row.fingerprint, row.state, row.tries, row.shown?.n]),
			[
				['a', 'broke', 2, 1],
				['b', 'not-shown', 1, undefined]
			]
		);
		assert.strictEqual(brokeInARow(journal.commands), 1);
	});

	test('junk lines, and an end with no start, are skipped', () => {
		const journal = new Journal();
		assert.strictEqual(journal.add(['', '{', 'null', '7', '{"n":"1","event":"start"}', end(9, 10)]), false);
		assert.deepStrictEqual(journal.commands, []);
	});
});

suite('audit journal reader', () => {
	let folder: string;
	let reader: JournalReader;
	const write = (text: string | Buffer) => appendFileSync(path.join(folder, 'events.jsonl'), text);
	setup(() => {
		folder = mkdtempSync(path.join(tmpdir(), 'bfast-journal-'));
		mkdirSync(path.join(folder, 'log'));
		reader = new JournalReader(folder);
	});
	teardown(() => rmSync(folder, { recursive: true, force: true }));

	test('a line cut off in the middle, inside a character too, loses nothing', async () => {
		assert.strictEqual(await reader.read(), false, 'no file yet');
		const line = Buffer.from(`${start(1, 'a', { title: 'Đọc được bài của người khác' })}\n`);
		for (let at = 0; at < line.length; at += 7) {
			write(line.subarray(at, at + 7));
			const changed = await reader.read();
			assert.strictEqual(changed, at + 7 >= line.length);
		}
		assert.strictEqual(reader.commands[0].title, 'Đọc được bài của người khác');
		assert.strictEqual(await reader.read(), false, 'nothing is taken in twice');
	});

	test('reads at the same moment do not take a line in twice', async () => {
		write(`${start(1, 'a')}\n${end(1, 11)}\n`);
		await Promise.all([reader.read(), reader.read(), reader.read()]);
		assert.strictEqual(reader.attacks(Date.parse(AT))[0].tries, 1);
	});

	test('output comes as characters, and only its last lines', async () => {
		assert.strictEqual(plainText('\x1b[31mred\x1b[0m\r\nnext\x07\x1b]0;title\x07 \x9b1m'), 'red\nnext 1m');
		const lines = Array.from({ length: MAX_OUTPUT_LINES + 5 }, (_, index) => `line ${index}`);
		writeFileSync(path.join(folder, 'log', '0001.txt'), lines.join('\n'));
		const text = await reader.output(1);
		assert.ok(text.startsWith('line 5\n'));
		assert.strictEqual(await reader.output(2), '');
	});

	test('a script outside the kept ones is not opened', () => {
		assert.strictEqual(
			reader.scriptFile({ script: 'attacks/a/1.script' }),
			path.join(folder, 'attacks', 'a', '1.script')
		);
		for (const script of ['../../x', 'attacks/../../x', '/etc/passwd', 'attacks', undefined]) {
			assert.strictEqual(reader.scriptFile({ script }), undefined);
		}
	});
});
