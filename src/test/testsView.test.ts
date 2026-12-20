// What a board's Tests tab shows: its tabs, the tree in each, and how each row
// stands. docs/tests/services.md §The board's Tests tab. No VS Code needed.

import * as assert from 'assert';
import type { TestRunRecord } from '../data/types';
import { EMPTY_SERVICES, type ServicesPanel } from '../shared/servicesPanel';
import {
	casesStanding,
	caseStanding,
	caseTree,
	changeSection,
	defaultCase,
	defaultPlace,
	EMPTY_VIEW,
	laneNews,
	placeTabs,
	runStanding,
	settleLanes,
	shortWhen,
	shownStep,
	testMarkIn
} from '../shared/testsView';
import type { TraceAction } from '../shared/playwrightTrace';
import { summarizeTests } from '../shared/suiteTests';
import type { SuiteRow } from '../testing/serviceReport';
import type { TestLane, TestReport, TestReportCase, TestReportNode, TestServiceOption } from '../testing/testReport';

const run = (outcome: TestRunRecord['outcome'], extra: Partial<TestRunRecord> = {}): TestRunRecord => ({
	id: '2026-12-20T09-12-00.000Z',
	startedAt: '2026-12-20T09:12:00.000Z',
	outcome,
	files: [],
	hasOutput: true,
	...extra
});
const counts = (total: number, failed: number) => ({
	total,
	failed,
	skipped: 0,
	failing: Array.from({ length: failed }, (_, n) => ({ file: 'a.ts', name: `t${n}` }))
});
const testCase = (id: string, service?: string, latest?: TestRunRecord): TestReportCase => ({
	id,
	key: id,
	title: id,
	status: 'todo',
	runCount: latest ? 1 : 0,
	...(service ? { service } : {}),
	...(latest ? { latest } : {})
});
const node = (id: string, children: TestReportNode[] = []): TestReportNode => ({
	id,
	key: id,
	title: id,
	type: id.startsWith('ST') ? 'story' : id.startsWith('AC') ? 'ac' : 'testcase',
	status: 'todo',
	children
});
const report = (testCases: TestReportCase[], tree: TestReportNode[], type: TestReport['ticket']['type'] = 'story'): TestReport => ({
	ticket: { id: 'X', key: 'X', title: 'X', type },
	testCases,
	tree,
	ancestors: []
});
const API: TestServiceOption = { id: 'api', label: 'API', folder: 'services/api', command: 'x {{id}}', compose: [] };
const WEB: TestServiceOption = { id: 'web', label: 'Web', folder: 'services/web', compose: [] };
const suiteRow = (extra: Partial<SuiteRow> = {}): SuiteRow => ({ command: 'x', report: true, runCount: 0, ...extra });
const panel = (unit: SuiteRow, e2e: SuiteRow = suiteRow()): ServicesPanel => ({
	...EMPTY_SERVICES,
	services: [{ id: 'api', label: 'API', folder: 'services/api', compose: [], suites: { unit, e2e } }]
});
const lane = (status: TestLane['status']): TestLane => ({ status });

const STORY = report(
	[testCase('TC-1', undefined, run('passed')), testCase('TC-2', 'api', run('failed')), testCase('TC-3', 'api')],
	[node('AC-1', [node('TC-1'), node('TC-2')]), node('AC-2', [node('TC-3')]), node('AC-3')]
);

suite('Tests tab', () => {
	test('a tab for the project, then one per service, each with how it stands', () => {
		const tabs = placeTabs(STORY, [API, WEB], EMPTY_SERVICES, {});
		assert.deepStrictEqual(
			tabs.map(({ label, mark, failed }) => [label, mark, failed]),
			[['Project', 'passed', 0], ['API', 'failed', 1], ['Web', 'none', 0]]
		);
	});

	test('a service’s tab counts what failed in its suites, and one test only once', () => {
		const api = (state: ServicesPanel) => placeTabs(STORY, [API], state, {})[1];
		const red = run('failed', { tests: counts(115, 2) });
		// TC-2 failed by itself and again inside the e2e suite.
		assert.strictEqual(api(panel(suiteRow({ latest: red }), suiteRow({ latest: run('failed', { tests: counts(53, 1) }) }))).failed, 3);
		assert.strictEqual(api(panel(suiteRow({ latest: run('failed') }))).failed, 2, 'a suite that lists no tests counts as one');
		assert.strictEqual(api(panel(suiteRow({ latest: red, live: { status: 'waiting' } }))).mark, 'running');
	});

	test('a service the settings lost keeps a tab for the test cases that name it', () => {
		const tabs = placeTabs(report([testCase('TC-1', 'old')], []), [API], EMPTY_SERVICES, {});
		assert.deepStrictEqual(tabs.map(({ place, missing }) => [place, missing]), [[null, undefined], ['api', undefined], ['old', true]]);
	});

	test('it opens where the test cases are', () => {
		assert.strictEqual(defaultPlace(STORY, [API]), null);
		assert.strictEqual(defaultPlace(report([testCase('TC-1', 'api')], []), [WEB, API]), 'api');
		assert.strictEqual(defaultPlace(report([], []), [API, WEB]), 'api');
		assert.strictEqual(defaultPlace(report([], []), []), null);
	});

	test('a place’s tree has its own test cases, and the project’s the criteria with none', () => {
		const draw = (place: string | null, open = {}) =>
			caseTree(STORY, place, {}, open).map((row) =>
				row.kind === 'case' ? `  ${row.testCase.id}` : `${row.node.id} ${row.failed}/${row.total} ${row.mark}`
			);
		assert.deepStrictEqual(draw(null), ['AC-1 0/1 passed', '  TC-1', 'AC-3 0/0 none']);
		assert.deepStrictEqual(draw('api'), ['AC-1 1/1 failed', '  TC-2', 'AC-2 0/1 none', '  TC-3']);
		assert.deepStrictEqual(draw('api', { 'AC-1': false }), ['AC-1 1/1 failed', 'AC-2 0/1 none', '  TC-3']);
		assert.deepStrictEqual(draw('web'), []);
	});

	test('a big epic opens on its stories, and on the ones something failed in', () => {
		const ids = Array.from({ length: 24 }, (_, n) => `TC-${n}`);
		const epic = report(
			ids.map((id) => testCase(id, undefined, run(id === 'TC-20' ? 'failed' : 'passed'))),
			[node('ST-1', [node('AC-1', ids.slice(0, 12).map((id) => node(id)))]), node('ST-2', [node('AC-2', ids.slice(12).map((id) => node(id)))])],
			'epic'
		);
		const rows = caseTree(epic, null, {});
		assert.deepStrictEqual(
			rows.slice(0, 3).map((row) => row.kind === 'group' && [row.node.id, row.open, row.failed]),
			[['ST-1', false, 0], ['ST-2', true, 1], ['AC-2', true, 1]]
		);
		assert.strictEqual(defaultCase(epic.testCases, {})?.id, 'TC-20');
		assert.strictEqual(defaultCase(epic.testCases, { 'TC-3': lane('running') })?.id, 'TC-3');
		assert.strictEqual(defaultCase([], {}), undefined);
	});

	test('a head says how many failed, passed and never ran, and how far a batch has got', () => {
		const { testCases } = STORY;
		assert.deepStrictEqual(casesStanding(testCases, {}), { mark: 'failed', label: '1 of 3 failed · 1 not run yet' });
		assert.deepStrictEqual(casesStanding(testCases.slice(0, 1), {}), { mark: 'passed', label: 'Passed' });
		assert.deepStrictEqual(casesStanding(testCases.slice(2), {}), { mark: 'none', label: 'Not run yet' });
		assert.deepStrictEqual(
			casesStanding(testCases, { 'TC-1': lane('passed'), 'TC-2': lane('running'), 'TC-3': lane('waiting') }),
			{ mark: 'running', label: 'Running · 1 of 3 done' }
		);
	});

	test('a test case that could not be run does not show its last run’s verdict', () => {
		const passed = testCase('TC-1', undefined, run('passed'));
		assert.deepStrictEqual(caseStanding(passed, lane('error')), { mark: 'failed', label: 'Could not run' });
		// Stopped or skipped is no news of it.
		assert.strictEqual(caseStanding(passed, lane('cancelled')).mark, 'passed');
	});

	test('a run that could not be kept shows its own verdict, not the last kept one’s', () => {
		const passed = testCase('TC-1', undefined, run('passed'));
		const lost = (status: TestLane['status']): TestLane => ({ status, unrecorded: true, note: 'disk full' });
		assert.deepStrictEqual(caseStanding(passed, lost('failed')), { mark: 'failed', label: 'Failed' });
		assert.deepStrictEqual(caseStanding(passed, lost('timeout')), { mark: 'failed', label: 'Stopped: no output' });
		assert.deepStrictEqual(caseStanding(testCase('TC-1', undefined, run('failed')), lost('passed')), { mark: 'passed', label: 'Passed' });
		assert.strictEqual(caseStanding(passed, lane('failed')).mark, 'passed', 'one that was kept is on disk');
		assert.strictEqual(placeTabs(report([passed], []), [], EMPTY_SERVICES, { 'TC-1': lost('failed') })[0].failed, 1);

		// An earlier run that was clicked is shown for what it was, unless the test case is going.
		assert.strictEqual(laneNews(lost('failed'), {})?.mark, 'failed');
		assert.strictEqual(laneNews(lost('failed'), { run: 'x' }), undefined);
		assert.strictEqual(laneNews(lane('running'), { run: 'x' })?.mark, 'running');
		assert.strictEqual(laneNews(undefined, {}), undefined);
	});

	test('a test case opens on the step a failed run stopped at, and on no other run’s', () => {
		const step = (callId: string, error?: string) =>
			({ callId, ...(error ? { error: { message: error } } : {}) }) as TraceAction;
		const steps = [step('1'), step('2', 'not yet'), step('3', 'no')];
		const red = run('failed');
		const shown = (section = {}, of: TestRunRecord | undefined = red, at?: TestLane) =>
			shownStep(steps, 'TC-1', section, of, at)?.callId;
		assert.strictEqual(shown(), '2');
		assert.strictEqual(shown({}, run('timeout')), '2');
		assert.strictEqual(shown({ picked: '3' }), '3');
		assert.strictEqual(shown({ picked: 'TC-1' }), undefined);
		assert.strictEqual(shown({ picked: 'gone' }), undefined);

		// A retried `toPass` leaves a failed step in a run that passed.
		assert.strictEqual(shown({}, run('passed')), undefined);
		assert.strictEqual(shown({ picked: '2' }, run('passed')), '2', 'but a click still opens it');

		for (const status of ['waiting', 'running'] as const) {
			assert.strictEqual(shown({}, red, lane(status)), undefined, status);
			assert.strictEqual(shown({ picked: '3' }, red, lane(status)), undefined, status);
		}
		// It could not run: why is on the test case, and these steps are an older run's.
		assert.strictEqual(shown({}, red, lane('error')), undefined);
		assert.strictEqual(shown({ picked: '3' }, red, lane('error')), '3');
		assert.strictEqual(shown({ run: red.id }, red, lane('error')), '2');
		assert.strictEqual(shown({}, red, lane('failed')), '2');
	});

	test('a batch that is over leaves nothing running, and its verdicts as they were', () => {
		const lanes = { 'TC-1': lane('running'), 'TC-2': lane('waiting'), 'TC-3': lane('error'), 'TC-4': lane('passed') };
		assert.deepStrictEqual(
			Object.values(settleLanes(lanes)).map(({ status }) => status),
			['skipped', 'skipped', 'error', 'passed']
		);
	});

	test('a run that failed with every test green does not read as passed', () => {
		assert.deepStrictEqual(runStanding(run('passed', { tests: counts(115, 0) })), { mark: 'passed', label: '115 passed' });
		assert.deepStrictEqual(runStanding(run('failed', { tests: counts(115, 2) })), { mark: 'failed', label: '2 of 115 failed' });
		assert.deepStrictEqual(runStanding(run('failed', { tests: counts(115, 0) })), { mark: 'failed', label: 'Failed · 115 passed' });
		assert.deepStrictEqual(runStanding(run('passed', { tests: counts(0, 0) })), { mark: 'passed', label: 'Passed' });
		assert.deepStrictEqual(runStanding(run('unknown')), { mark: 'none', label: 'Unknown' });
	});

	test('one test’s mark in a run is its own, and none where the run does not say', () => {
		const tests = summarizeTests([
			{ path: 'a.ts', tests: [{ name: 't0', outcome: 'failed' }, { name: 't1', outcome: 'passed' }, { name: 't2', outcome: 'skipped' }] }
		]);
		const marks = (of: TestRunRecord) => ['t0', 't1', 't2', 'new'].map((name) => testMarkIn(of, { file: 'a.ts', name }));
		assert.deepStrictEqual(marks(run('failed', { tests })), ['failed', 'passed', 'none', 'none']);
		assert.deepStrictEqual(marks(run('passed')), ['none', 'none', 'none', 'none'], 'the suite’s verdict is not the test’s');
	});

	test('a section’s changes add up and leave the others alone', () => {
		let view = changeSection(EMPTY_VIEW, 'api:unit', { picked: 'x' });
		view = changeSection(view, 'api:unit', { query: 'y' });
		view = changeSection(view, ':', { run: 'z' });
		assert.deepStrictEqual(view.sections, { 'api:unit': { picked: 'x', query: 'y' }, ':': { run: 'z' } });
	});

	test('a time is today’s, or a date, with the year when it is another', () => {
		const now = new Date(2026, 11, 20, 12);
		const at = (date: Date) => shortWhen(date.toISOString(), now)?.day;
		assert.strictEqual(at(new Date(2026, 11, 20, 9)), 'Today');
		assert.doesNotMatch(at(new Date(2026, 11, 19, 9)) ?? '', /Today|2026/);
		assert.match(at(new Date(2025, 11, 20, 9)) ?? '', /2025/);
		assert.strictEqual(shortWhen(undefined), undefined);
		assert.strictEqual(shortWhen('not a time'), undefined);
	});
});
