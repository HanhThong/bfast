// The tests of a suite: what is read out of a JUnit report, and the tree the
// board draws of it. docs/tests/services.md §The tests of a suite. The reports
// are what each tool really writes, cut down. No VS Code needed.

import * as assert from 'assert';
import { mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
	countSentence,
	countTests,
	MAX_FAILING,
	MAX_PASSED_IDS,
	MAX_TREE_ROWS,
	outcomeIn,
	parseTestCounts,
	parseTestFiles,
	suiteTree,
	summarizeTests,
	type SuiteTestFile
} from '../shared/suiteTests';
import { filesOf, readJunit } from '../testing/junitReport';
import { takeSuiteTests } from '../testing/suiteTestsFile';
import { stampFile } from '../testing/writtenFile';

/** What the report says by itself, with no look at the disk. */
function parseJunit(xml: string): SuiteTestFile[] | undefined {
	const tests = readJunit(xml);
	return tests && filesOf(tests);
}

const VITEST = `<?xml version="1.0" encoding="UTF-8" ?>
<testsuites name="vitest tests" tests="3" failures="1" errors="0" time="0.01">
    <testsuite name="src/zz/sample.test.ts" tests="3" failures="1" skipped="1" time="0.01">
        <testcase classname="src/zz/sample.test.ts" name="sample &gt; adds &lt;b&gt; &amp; &quot;quotes&quot;" time="0.009760847">
            <failure message="expected 2 to be 3 // Object.is equality" type="AssertionError">
AssertionError: expected 2 to be 3 // Object.is equality
 ❯ helper src/other.ts:9:1
 ❯ src/zz/sample.test.ts:3:78
            </failure>
        </testcase>
        <testcase classname="src/zz/sample.test.ts" name="sample &gt; is skipped" time="0">
            <skipped/>
        </testcase>
        <testcase classname="src/zz/sample.test.ts" name="sample &gt; logs" time="0.0016">
            <system-out>
&lt;failure&gt; in a log is ]]&gt; not a failure
            </system-out>
        </testcase>
    </testsuite>
</testsuites>`;

const PLAYWRIGHT = `<testsuites id="" name="" tests="2" failures="1">
<testsuite name="accounts/a.spec.ts" tests="2" failures="1">
<testcase name="group › passes" classname="accounts/a.spec.ts" time="0.004">
</testcase>
<testcase name="group › fails" classname="accounts/a.spec.ts" time="1.5">
<system-out>
<![CDATA[
[[ATTACHMENT|test-results/<failure>/error-context.md]]
]]>
</system-out>
<failure message="expect(received).toBe(expected) // Object.is equality" type="expect.toBe">
<![CDATA[  accounts/a.spec.ts:2:69 › group › fails ───

    Error: expect(received).toBe(expected) // Object.is equality
      at /repo/e2e/tests/accounts/a.spec.ts:14:101
]]>
</failure>
</testcase>
</testsuite>
</testsuites>`;

const only = (xml: string) => {
	const files = parseJunit(xml);
	assert.strictEqual(files?.length, 1);
	return files[0];
};

suite('JUnit report', () => {
	test('Vitest: files, names, times, and where a test failed', () => {
		const file = only(VITEST);
		assert.strictEqual(file.path, 'src/zz/sample.test.ts');
		assert.deepStrictEqual(file.tests, [
			{
				name: 'sample > adds <b> & "quotes"',
				outcome: 'failed',
				ms: 10,
				message: 'expected 2 to be 3 // Object.is equality',
				// Its own file's frame, not the helper's above it.
				line: 3
			},
			{ name: 'sample > is skipped', outcome: 'skipped', ms: 0 },
			{ name: 'sample > logs', outcome: 'passed', ms: 2 }
		]);
	});

	test('Playwright: the failing line is the frame’s, not the title’s', () => {
		const file = only(PLAYWRIGHT);
		assert.strictEqual(file.path, 'accounts/a.spec.ts');
		assert.deepStrictEqual(file.tests.map(({ outcome, line }) => [outcome, line]), [
			['passed', undefined],
			['failed', 14]
		]);
	});

	test('a tool that groups another way still gets a sensible file', () => {
		const path = (suite: string, testcase: string) =>
			only(`<testsuite ${suite}><testcase ${testcase} name="works"/></testsuite>`).path;
		// pytest, Surefire, gotestsum, jest-junit, mocha-junit-reporter.
		assert.strictEqual(path('name="pytest"', 'classname="tests.test_login.TestLogin"'), 'tests.test_login.TestLogin');
		assert.strictEqual(path('name="com.acme.FooTest"', 'classname="com.acme.FooTest"'), 'com.acme.FooTest');
		assert.strictEqual(path('name="github.com/acme/api/auth"', 'classname="github.com/acme/api/auth"'), 'github.com/acme/api/auth');
		assert.strictEqual(path('name="Sign in"', 'classname="Sign in works"'), 'Sign in');
		assert.strictEqual(path('name="Sign in" file="/repo/test/a.spec.js"', 'classname="works"'), '/repo/test/a.spec.js');
		assert.strictEqual(path('name="x"', 'classname="y" file=".\\src\\b.test.ts"'), 'src/b.test.ts');
		assert.strictEqual(path('', ''), '(no file)');
	});

	test('Go says “Failed” of every test, so what the test printed is the reason', () => {
		const pkg = 'github.com/acme/api/auth';
		const failed = (name: string, text: string) =>
			`<testcase classname="${pkg}" name="${name}" time="0.000000"><failure message="Failed" type="">` +
			`${text.replace(/\n/g, '&#xA;').replace(/\t/g, '&#x9;')}</failure></testcase>`;
		const file = only(
			`<testsuite name="${pkg}">` +
				failed('TestPlain', '=== RUN   TestPlain\n    auth_test.go:11: setting up\n    auth_test.go:12: want 1, got 2\n--- FAIL: TestPlain (0.00s)\n') +
				failed('TestParallel', '=== RUN   TestParallel\n=== PAUSE TestParallel\n=== CONT  TestParallel\n    auth_test.go:28: no session\n--- FAIL: TestParallel (0.00s)\n') +
				failed('TestTable/bad', '=== RUN   TestTable/bad\nprinted by bad\n    auth_test.go:20: status:\n          want 200\n--- FAIL: TestTable/bad (0.00s)\n') +
				// Failed only by a subtest: it printed nothing of its own.
				failed('TestTable', '=== RUN   TestTable\n--- FAIL: TestTable (0.00s)\n') +
				failed('TestPanic', '=== RUN   TestPanic\n--- FAIL: TestPanic (0.00s)\npanic: nil map\n\ngoroutine 6 [running]:\n') +
				failed('TestMain', 'FAIL\tgithub.com/acme/api/auth [build failed]\n') +
				'</testsuite>'
		);
		assert.deepStrictEqual(file.tests.map(({ message }) => message), [
			'auth_test.go:11: setting up\nauth_test.go:12: want 1, got 2',
			'auth_test.go:28: no session',
			'printed by bad\n    auth_test.go:20: status:\n          want 200',
			'Failed',
			'panic: nil map\n\ngoroutine 6 [running]:',
			'FAIL\tgithub.com/acme/api/auth [build failed]'
		]);
	});

	test('errors are failures, the first reason is kept, and colour is not', () => {
		const [test] = only(
			`<testsuite name="a.ts"><testcase name="t"><error message='boom &#x1b;[31mred&#x1b;[0m'/>` +
				`<failure message="second">x</failure></testcase></testsuite>`
		).tests;
		assert.deepStrictEqual(test, { name: 't', outcome: 'failed', message: 'boom red' });
		const [bare] = only('<testsuite name="a.ts"><testcase name="t"><failure>\n  why\n  more</failure></testcase></testsuite>').tests;
		assert.strictEqual(bare.message, 'why');
	});

	test('tests that share a name each get their own, by browser and then by number', () => {
		const names = (xml: string) =>
			only(xml).tests.map(({ name, outcome }) => `${name}: ${outcome}`);
		const inBrowser = (project: string, body: string) =>
			`<testsuite name="a.spec.ts" hostname="${project}"><testcase name="signs in">${body}</testcase>` +
			`<testcase name="only in ${project}"/></testsuite>`;
		// Playwright writes each file once per project, with the project as its hostname.
		assert.deepStrictEqual(
			names(`<testsuites>${inBrowser('chromium', '')}${inBrowser('firefox', '<failure message="no"/>')}</testsuites>`),
			['signs in [chromium]: passed', 'only in chromium: passed', 'signs in [firefox]: failed', 'only in firefox: passed']
		);
		// A table of cases whose titles do not say which; elsewhere the hostname is the machine's.
		assert.deepStrictEqual(
			names(
				'<testsuite name="a.test.ts" hostname="laptop"><testcase name="adds"/><testcase name="adds (2)"/>' +
					'<testcase name="adds"><failure message="no"/></testcase><testcase name="adds"/></testsuite>'
			),
			['adds: passed', 'adds (2): passed', 'adds (3): failed', 'adds (4): passed']
		);
	});

	test('a package, a class and a title are no file to open; a path is', () => {
		const noSource = (suite: string, testcase: string) =>
			only(`<testsuite ${suite}><testcase ${testcase} name="works"/></testsuite>`).noSource;
		assert.strictEqual(noSource('name="github.com/acme/api/auth"', 'classname="github.com/acme/api/auth"'), true);
		assert.strictEqual(noSource('name="com.acme.FooTest"', 'classname="com.acme.FooTest"'), true);
		assert.strictEqual(noSource('name="Sign in"', 'classname="Sign in works"'), true);
		assert.strictEqual(noSource('name="src/a.test.ts"', 'classname="src/a.test.ts"'), undefined);
		assert.strictEqual(noSource('name="pytest"', 'classname="test_a" file="test_a.py"'), undefined);
	});

	test('a failure that holds one very long line is read at once', () => {
		const long = 'x'.repeat(400_000);
		const started = Date.now();
		const [test] = only(
			`<testsuite name="src/a.test.ts"><testcase name="t"><failure message="m">${long} ab/a.test.ts:oops ` +
				`src/ba.test.ts:7 ${long}:8\n at f (src\\a.test.ts:12:3)</failure></testcase></testsuite>`.replace('\\n', '\n')
		).tests;
		assert.strictEqual(test.line, 12);
		// A `<` nobody escaped makes a tag of everything up to the next `>`.
		only(`<testsuite name="a.ts"><testcase name="t"><system-out>a <${long} </system-out></testcase></testsuite>`);
		// Square in the line's length it would be minutes.
		assert.ok(Date.now() - started < 2_000, `${Date.now() - started} ms`);
	});

	test('what is not a report is none, and a broken one gives what it can', () => {
		assert.strictEqual(parseJunit('SF:src/a.ts\nDA:1,1\n'), undefined);
		assert.strictEqual(parseJunit('<html><body>404</body></html>'), undefined);
		assert.strictEqual(parseJunit(''), undefined);
		assert.deepStrictEqual(parseJunit('<testsuites/>'), []);
		// Cut off in the middle of a tag, as a killed run leaves it.
		const cut = only(VITEST.slice(0, VITEST.indexOf('is skipped') + 4));
		assert.strictEqual(cut.tests[0].outcome, 'failed');
	});

	suite('from a run', () => {
		const ROOT = path.join(os.tmpdir(), `bfast-test-junit-${process.pid}`);
		const take = (extra: Partial<Parameters<typeof takeSuiteTests>[0]> = {}) =>
			takeSuiteTests({ cwd: ROOT, file: 'out/junit.xml', before: undefined, ...extra });
		const write = (file: string, text = '') => {
			mkdirSync(path.dirname(path.join(ROOT, file)), { recursive: true });
			writeFileSync(path.join(ROOT, file), text);
		};
		setup(() => {
			rmSync(ROOT, { recursive: true, force: true });
			mkdirSync(path.join(ROOT, 'out'), { recursive: true });
		});
		suiteTeardown(() => rmSync(ROOT, { recursive: true, force: true }));

		test('absolute paths become the service’s own', async () => {
			writeFileSync(
				path.join(ROOT, 'out', 'junit.xml'),
				`<testsuite file="${path.join(ROOT, 'src', 'a.test.ts')}"><testcase name="t"/></testsuite>`
			);
			const { tests, warnings } = await take();
			assert.deepStrictEqual(warnings, []);
			assert.strictEqual(tests?.[0].path, 'src/a.test.ts');
		});

		test('…also when the folder was opened through a link, which the tool resolves', async function () {
			if (process.platform === 'win32') {
				this.skip();
			}
			const link = `${ROOT}-link`;
			rmSync(link, { force: true });
			symlinkSync(ROOT, link);
			try {
				write('out/junit.xml', `<testsuite file="${realpathSync(ROOT)}/src/a.test.ts"><testcase name="t"/></testsuite>`);
				assert.strictEqual((await take({ cwd: link })).tests?.[0].path, 'src/a.test.ts');
			} finally {
				rmSync(link);
			}
		});

		test('a class is looked for on disk, and its test gets a file to open and a line', async () => {
			write('tests/test_login.py');
			write('test_root.py');
			write('src/test/java/com/acme/FooTest.java');
			write(
				'out/junit.xml',
				`<testsuites><testsuite name="pytest">
					<testcase classname="tests.test_login" name="test_ok"/>
					<testcase classname="tests.test_login.TestLogin" name="test_ok"/>
					<testcase classname="tests.test_login.TestLogin" name="test_locked"><failure message="assert 1 == 2">
def test_locked():
>       assert 1 == 2
tests/test_login.py:14: AssertionError</failure></testcase>
					<testcase classname="test_root" name="test_root"/>
					<testcase classname="tests.test_gone.TestGone" name="test_gone"/>
				</testsuite>
				<testsuite name="com.acme.FooTest">
					<testcase classname="com.acme.FooTest$Nested" name="works"><failure message="no">
	at com.acme.Assert.fail(Assert.java:3)
	at com.acme.FooTest$Nested.works(FooTest.java:21)</failure></testcase>
				</testsuite></testsuites>`
			);
			const { tests } = await take();
			assert.deepStrictEqual(
				tests?.map(({ path: file, noSource, tests: inside }) => [
					file,
					noSource ?? false,
					inside.map(({ name, line }) => (line === undefined ? name : `${name}:${line}`))
				]),
				[
					['tests/test_login.py', false, ['test_ok', 'TestLogin > test_ok', 'TestLogin > test_locked:14']],
					['test_root.py', false, ['test_root']],
					['tests.test_gone.TestGone', true, ['test_gone']],
					['src/test/java/com/acme/FooTest.java', false, ['Nested > works:21']]
				]
			);
		});

		test('missing, old, linked or not a report: a warning, and no tests', async () => {
			const file = path.join(ROOT, 'out', 'junit.xml');
			const expect = async (why: RegExp) => {
				const { tests, warnings } = await take();
				assert.strictEqual(tests, undefined);
				assert.strictEqual(warnings.length, 1);
				assert.match(warnings[0], why);
			};
			await expect(/^Test report: the run wrote no out\/junit\.xml/);
			writeFileSync(file, 'TAP version 13');
			await expect(/is not a JUnit report/);
			writeFileSync(file, VITEST);
			const before = await stampFile(ROOT, 'out/junit.xml');
			const stale = await take({ before });
			assert.strictEqual(stale.tests, undefined);
			assert.match(stale.warnings[0], /was not written by this run/);
			assert.ok((await take()).tests, 'and is this run’s when it was not there before');
			if (process.platform !== 'win32') {
				rmSync(file);
				writeFileSync(path.join(ROOT, 'real.xml'), VITEST);
				symlinkSync(path.join(ROOT, 'real.xml'), file);
				await expect(/symbolic link/);
			}
		});
	});
});

suite('Suite tests', () => {
	const FILES: SuiteTestFile[] = [
		{ path: 'src/app.test.ts', tests: [{ name: 'app > starts', outcome: 'passed' }] },
		{
			path: 'src/modules/quiz/input.test.ts',
			tests: [
				{ name: 'counts an emoji', outcome: 'failed' },
				{ name: 'trims', outcome: 'passed' }
			]
		},
		{ path: 'src/modules/quiz/pin.test.ts', tests: [{ name: 'has six digits', outcome: 'skipped' }] }
	];
	const draw = (options: Partial<Parameters<typeof suiteTree>[1]> = {}) =>
		suiteTree(FILES, { filter: 'all', query: '', open: {}, ...options }).rows.map((row) =>
			row.kind === 'test'
				? `${'  '.repeat(row.depth)}${row.test.name}`
				: `${'  '.repeat(row.depth)}${row.label} ${row.failed}/${row.total}`
		);

	test('folders that hold one thing are one row; only the top is open', () => {
		assert.deepStrictEqual(draw(), ['src/ 1/4', '  modules/quiz/ 1/3', '  app.test.ts 0/1']);
		assert.deepStrictEqual(draw({ open: { 'src/modules/quiz': true, 'src/modules/quiz/input.test.ts': true } }), [
			'src/ 1/4',
			'  modules/quiz/ 1/3',
			'    input.test.ts 1/2',
			'      counts an emoji',
			'      trims',
			'    pin.test.ts 0/1',
			'  app.test.ts 0/1'
		]);
	});

	test('a filter or a search opens what it found, and the counts stay of everything', () => {
		const found = ['src/modules/quiz/ 1/3', '  input.test.ts 1/2', '    counts an emoji'];
		assert.deepStrictEqual(draw({ filter: 'failed' }), found);
		assert.deepStrictEqual(draw({ query: ' EMOJI ' }), found);
		assert.deepStrictEqual(draw({ query: 'pin.test' }).at(-1), '    has six digits', 'a file’s name finds its tests');
		assert.deepStrictEqual(draw({ query: 'nothing' }), []);
		assert.deepStrictEqual(draw({ filter: 'failed', open: { 'src/modules/quiz': false } }), ['src/modules/quiz/ 1/3']);
	});

	test('a folder outside the service keeps its whole path, and its counts', () => {
		const tests: SuiteTestFile['tests'] = [
			{ name: 'a', outcome: 'failed' },
			{ name: 'b', outcome: 'passed' }
		];
		const folders = (...paths: string[]) =>
			suiteTree(paths.map((file) => ({ path: file, tests })), { filter: 'all', query: '', open: {} }).rows.flatMap((row) =>
				row.kind === 'folder' ? [[row.path, row.label, row.failed, row.total]] : []
			);
		assert.deepStrictEqual(folders('/other/x/a.test.ts'), [['/other/x', '/other/x/', 1, 2]]);
		assert.deepStrictEqual(folders('/a/x.ts', '/b/y.ts', 'src/z.ts'), [
			['', '/', 2, 4],
			['/a', 'a/', 1, 2],
			['/b', 'b/', 1, 2],
			['src', 'src/', 1, 2]
		]);
		assert.deepStrictEqual(folders('C:/x/a.ts'), [['C:/x', 'C:/x/', 1, 2]]);
	});

	test('a tree too long to draw says how much is left', () => {
		const many = [{ path: 'a.ts', tests: Array.from({ length: MAX_TREE_ROWS + 9 }, (_, n) => ({ name: `t${n}`, outcome: 'passed' as const })) }];
		const { rows, more } = suiteTree(many, { filter: 'all', query: 't', open: {} });
		assert.strictEqual(rows.length, MAX_TREE_ROWS);
		assert.strictEqual(more, 10, 'nine tests and the file’s own row');
	});

	test('the counts say how it went, and which tests failed', () => {
		const counts = countTests(FILES);
		assert.deepStrictEqual(counts, {
			total: 4,
			failed: 1,
			skipped: 1,
			failing: [{ file: 'src/modules/quiz/input.test.ts', name: 'counts an emoji' }]
		});
		assert.strictEqual(countSentence(counts), '1 of 4 failed · 1 skipped');
		assert.strictEqual(countSentence({ total: 3, failed: 0, skipped: 0, failing: [] }), '3 passed');
		assert.deepStrictEqual(parseTestCounts(JSON.parse(JSON.stringify(counts))), counts);
		for (const bad of [null, 'x', {}, { total: 1, failed: 2, skipped: 0 }, { total: -1, failed: 0, skipped: 0 }]) {
			assert.strictEqual(parseTestCounts(bad), undefined);
		}
	});

	test('one test has a history without a list of tests, and only what is known of it', () => {
		const counts = parseTestCounts(JSON.parse(JSON.stringify(summarizeTests(FILES))))!;
		assert.strictEqual(outcomeIn(counts, counts.failing[0]), 'failed');
		assert.strictEqual(outcomeIn(counts, { file: 'src/app.test.ts', name: 'app > starts' }), 'passed');
		assert.strictEqual(outcomeIn(counts, { file: 'src/modules/quiz/input.test.ts', name: 'trims' }), 'passed');
		// Skipped, not written yet, in another file: green would be a claim nobody made.
		for (const [file, name] of [['src/modules/quiz/pin.test.ts', 'has six digits'], ['src/app.test.ts', 'is new'], ['b.ts', 'trims']]) {
			assert.strictEqual(outcomeIn(counts, { file, name }), undefined, name);
		}
		assert.strictEqual(outcomeIn(undefined, counts.failing[0]), undefined);

		const of = (length: number, outcome: 'passed' | 'failed') =>
			summarizeTests([{ path: 'a.ts', tests: Array.from({ length }, (_, n) => ({ name: `t${n}`, outcome })) }]);
		const red = of(MAX_FAILING + 1, 'failed');
		assert.strictEqual(red.failing.length, MAX_FAILING);
		assert.strictEqual(outcomeIn(red, { file: 'a.ts', name: `t${MAX_FAILING}` }), undefined);
		assert.strictEqual(of(1_000, 'passed').passedIds?.length, 5_000);
		assert.strictEqual(of(MAX_PASSED_IDS + 1, 'passed').passedIds, undefined);
	});

	test('a list from git is read for what is usable in it', () => {
		assert.deepStrictEqual(parseTestFiles(JSON.stringify(FILES)), FILES);
		const go: SuiteTestFile[] = [{ path: 'github.com/acme/api', noSource: true, tests: [] }];
		assert.deepStrictEqual(parseTestFiles(JSON.stringify(go)), go);
		assert.deepStrictEqual(
			parseTestFiles('[null, {"path":1}, {"path":"a","tests":[{"name":"x","outcome":"maybe"}, null]}]'),
			[{ path: 'a', tests: [] }]
		);
		assert.strictEqual(parseTestFiles('{'), undefined);
		assert.strictEqual(parseTestFiles(undefined), undefined);
	});
});
