// lcov read, counted and written — and a run's report taken into its folder
// with workspace paths and source hashes. No VS Code needed.

import * as assert from 'assert';
import { mkdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { joinFile, parseLcov, parseTotals, percentText, serializeLcov, totalsOf } from '../shared/coverage';
import { takeCoverage, workspacePath } from '../testing/coverageFile';
import { MAX_WRITTEN_BYTES, stampFile } from '../testing/writtenFile';

const REPORT = `TN:
SF:src/a.ts
FN:1,load
FN:9,12,(anonymous_2)
FNDA:4,load
FNDA:0,(anonymous_2)
FNF:2
FNH:1
DA:1,4
DA:2,0,9f8e
DA:3,1
LF:3
LH:2
BRDA:2,0,0,4
BRDA:2,0,1,-
BRDA:3,0,(a, b),0
BRF:3
BRH:1
end_of_record
`;

suite('Coverage: lcov', () => {
	test('a report reads into files, and writes back to the same counts', () => {
		const { files, broken } = parseLcov(REPORT);
		assert.strictEqual(broken, 0);
		assert.strictEqual(files.length, 1);
		const [file] = files;
		assert.deepStrictEqual([...file.lines], [[1, 4], [2, 0], [3, 1]]);
		assert.deepStrictEqual([...file.branches.values()], [4, 0, 0]);
		assert.deepStrictEqual(file.functions.get('(anonymous_2)'), { line: 9, hits: 0 });
		const totals = { lines: { found: 3, hit: 2 }, branches: { found: 3, hit: 1 } };
		assert.deepStrictEqual(totalsOf(files), totals);
		assert.deepStrictEqual(totalsOf(parseLcov(serializeLcov(files)).files), totals);
	});

	test('totals are counted, whatever the report claims or leaves out', () => {
		const lying = REPORT.replace('LF:3', 'LF:99').replace('LH:2', 'LH:99').replace('BRH:1', 'BRH:3');
		const bare = REPORT.replace(/^(LF|LH|BRF|BRH|FNF|FNH):.*\n/gm, '');
		for (const text of [lying, bare]) {
			assert.deepStrictEqual(totalsOf(parseLcov(text).files), totalsOf(parseLcov(REPORT).files));
		}
	});

	test('one file in two records is one file, with its hits added', () => {
		const { files } = parseLcov(`${REPORT}SF:src/a.ts\nDA:2,5\nDA:4,0\nend_of_record\n`);
		assert.strictEqual(files.length, 1);
		assert.deepStrictEqual([...files[0].lines], [[1, 4], [2, 5], [3, 1], [4, 0]]);
		const other = parseLcov('SF:src/a.ts\nBRDA:2,0,1,2\nFNDA:3,load\nend_of_record\n').files[0];
		joinFile(files[0], other);
		assert.strictEqual(files[0].branches.get('2,0,1'), 2);
		assert.strictEqual(files[0].functions.get('load')?.hits, 7);
	});

	test('reading never throws: broken lines are counted, unknown ones skipped', () => {
		const { files, broken } = parseLcov(
			'DA:1,1\nSF:\nSF:a.ts\r\nVER:abc\nDA:x,1\nDA:2\nDA:3,-4\nBRDA:1,0\nFN:nope\nFNDA:1\nhello\nSF:b.ts\nDA:1,1'
		);
		assert.deepStrictEqual(files.map((file) => file.path), ['a.ts', 'b.ts']);
		assert.strictEqual(broken, 7);
		assert.deepStrictEqual([...files[0].lines], [[3, 0]], 'a negative count is no hit');
		assert.deepStrictEqual(parseLcov(''), { files: [], broken: 0 });
		assert.strictEqual(serializeLcov([]), '');
	});

	test('a percentage rounds down, and nothing to cover is not 0%', () => {
		assert.strictEqual(percentText({ found: 1072, hit: 795 }), '74.1%');
		assert.strictEqual(percentText({ found: 10000, hit: 9999 }), '99.9%');
		assert.strictEqual(percentText({ found: 4, hit: 4 }), '100%');
		assert.strictEqual(percentText({ found: 2, hit: 1 }), '50%');
		assert.strictEqual(percentText({ found: 3, hit: 0 }), '0%');
		assert.strictEqual(percentText({ found: 0, hit: 0 }), undefined);
	});

	test('totals from a file are taken only when they are totals', () => {
		const good = { lines: { found: 2, hit: 1 }, branches: { found: 0, hit: 0 } };
		assert.deepStrictEqual(parseTotals({ ...good, extra: 1 }), good);
		for (const bad of [undefined, null, {}, { lines: good.lines }, { ...good, lines: { found: 1, hit: 2 } }]) {
			assert.strictEqual(parseTotals(bad), undefined);
		}
	});
});

suite('Coverage: a run’s report', () => {
	const ROOT = path.join(os.tmpdir(), `bfast-test-coverage-${process.pid}`);
	const CWD = path.join(ROOT, 'services', 'api');
	const take = (extra: object = {}) =>
		takeCoverage({
			workspaceRoot: ROOT,
			cwd: CWD,
			file: 'coverage/lcov.info',
			before: undefined,
			optional: false,
			...extra
		});
	const write = (file: string, text: string) => {
		mkdirSync(path.dirname(path.join(ROOT, file)), { recursive: true });
		writeFileSync(path.join(ROOT, file), text);
	};
	const report = (...paths: string[]) =>
		write(
			'services/api/coverage/lcov.info',
			paths.map((file) => `SF:${file}\nDA:1,1\nend_of_record\n`).join('')
		);

	setup(() => {
		rmSync(ROOT, { recursive: true, force: true });
		write('services/api/src/a.ts', 'a\n');
		write('shared/b.ts', 'b\r\n');
	});
	suiteTeardown(() => rmSync(ROOT, { recursive: true, force: true }));

	test('paths become the workspace’s, however the tool wrote them, with each source’s hash', async () => {
		report('src/a.ts', './src/a.ts', path.join(ROOT, 'shared', 'b.ts'));
		const { coverage, warnings } = await take();
		assert.deepStrictEqual(warnings, []);
		assert.deepStrictEqual(Object.keys(coverage?.hashes ?? {}), ['services/api/src/a.ts', 'shared/b.ts']);
		assert.deepStrictEqual(coverage?.totals.lines, { found: 2, hit: 2 });

		// The same code with the other line endings is the same code.
		const before = coverage?.hashes['shared/b.ts'];
		write('shared/b.ts', 'b\n');
		report('../../shared/b.ts');
		assert.strictEqual((await take()).coverage?.hashes['shared/b.ts'], before);
		write('shared/b.ts', 'changed\n');
		report('../../shared/b.ts');
		assert.notStrictEqual((await take()).coverage?.hashes['shared/b.ts'], before);
	});

	test('what is not a file of the workspace is dropped, and said once', async () => {
		report('src/a.ts', '/workspace/services/api/src/a.ts', '../../../outside.ts', 'src/gone.ts');
		const { coverage, warnings } = await take();
		assert.deepStrictEqual(Object.keys(coverage?.hashes ?? {}), ['services/api/src/a.ts']);
		assert.strictEqual(warnings.length, 1);
		assert.match(warnings[0], /3 files in coverage\/lcov\.info left out.*\/workspace/);

		report('/workspace/only.ts');
		const none = await take();
		assert.strictEqual(none.coverage, undefined);
		assert.strictEqual(none.warnings.length, 1);
	});

	test('a missing or an older file is a warning, or nothing when the run may have written none', async () => {
		assert.match((await take()).warnings[0], /the run wrote no coverage\/lcov\.info/);
		assert.deepStrictEqual(await take({ optional: true }), { warnings: [] });

		// Written a moment ago, by the run before: in a batch the next one starts at once.
		report('src/a.ts');
		const before = await stampFile(CWD, 'coverage/lcov.info');
		const stale = await take({ before });
		assert.strictEqual(stale.coverage, undefined);
		assert.match(stale.warnings[0], /not written by this run/);
		assert.deepStrictEqual(await take({ before, optional: true }), { warnings: [] });

		// The same report again is this run's once it has been written again, whatever its time says.
		report('src/a.ts');
		const old = new Date(Date.now() - 60_000);
		utimesSync(path.join(CWD, 'coverage', 'lcov.info'), old, old);
		assert.ok((await take({ before })).coverage);
	});

	test('an empty, a foreign and an oversized file are said even when the report was optional', async () => {
		write('services/api/coverage/lcov.info', '');
		assert.match((await take({ optional: true })).warnings[0], /not an lcov report/);
		write('services/api/coverage/lcov.info', '<coverage line-rate="0.9"/>');
		assert.match((await take({ optional: true })).warnings[0], /not an lcov report/);
		write('services/api/coverage/lcov.info', 'x'.repeat(MAX_WRITTEN_BYTES + 1));
		assert.match((await take({ optional: true })).warnings[0], /over the 20(\.0)? MB cap/);
		write('services/api/coverage/lcov.info', 'SF:src/a.ts\nDA:1,1\nDA:oops\nend_of_record\n');
		const partly = await take();
		assert.strictEqual(partly.coverage?.totals.lines.found, 1);
		assert.match(partly.warnings[0], /1 line of .* could not be read/);
	});

	(process.platform === 'win32' ? test.skip : test)('a symbolic link on the way is not followed', async () => {
		write('elsewhere/lcov.info', 'SF:src/a.ts\nDA:1,1\nend_of_record\n');
		symlinkSync(path.join(ROOT, 'elsewhere'), path.join(CWD, 'coverage'), 'dir');
		const { coverage, warnings } = await take();
		assert.strictEqual(coverage, undefined);
		assert.match(warnings[0], /symbolic link/);
	});

	test('Windows paths, on any machine', () => {
		const win = (reported: string) =>
			workspacePath(reported, 'C:\\repo\\services\\api', ['C:\\repo'], path.win32);
		assert.strictEqual(win('src\\a.ts'), 'services/api/src/a.ts');
		assert.strictEqual(win('src/a.ts'), 'services/api/src/a.ts');
		assert.strictEqual(win('C:\\repo\\web\\b.ts'), 'web/b.ts');
		assert.strictEqual(win('D:\\repo\\web\\b.ts'), undefined);
		assert.strictEqual(win('..\\..\\..\\x.ts'), undefined);
		const posix = (reported: string) => workspacePath(reported, '/repo/api', ['/repo'], path.posix);
		assert.strictEqual(posix('src\\a.ts'), 'api/src/a.ts');
		assert.strictEqual(posix('..hidden/a.ts'), 'api/..hidden/a.ts');
		assert.strictEqual(posix('/repository/a.ts'), undefined);
	});
});
