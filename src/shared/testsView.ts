// What a board's Tests tab shows: which places its tests run in, the tree under
// each, and how each one stands. docs/tests/services.md §The board's Tests tab
// is the spec; the components in `webview/components/testsPane.tsx` draw it.
//
// Pure, and out of the webview, so `testsView.test.ts` can hold it. No `vscode`
// and no `node:` import.

import type { TestRunRecord } from '../data/types';
import type { SuiteRow } from '../testing/serviceReport';
import type { TraceAction } from './playwrightTrace';
import {
	isRed,
	NEVER_RUN_LABEL,
	outcomeLabel,
	type TestLane,
	type TestReport,
	type TestReportCase,
	type TestReportNode,
	type TestServiceOption
} from '../testing/testReport';
import type { ServicesPanel } from './servicesPanel';
import { countSentence, outcomeIn, type SuiteTestRef } from './suiteTests';

/** Where a test runs: a service, by id, or `null` for the project's own command. */
export type Place = string | null;

/** What was picked, opened, filtered and typed in one section of the tab. */
export interface SectionView {
	/** The row whose detail is up; absent is the section's own default. */
	picked?: string;
	/** An earlier run; absent follows the latest. */
	run?: string;
	filter?: 'failed' | 'all';
	query?: string;
	/** Rows opened or closed by hand. */
	open?: Readonly<Record<string, boolean>>;
}

export interface TestsView {
	/** The tab that was clicked; absent is `defaultPlace`. */
	place?: Place;
	/** Services whose E2E section shows the whole suite rather than this ticket's test cases. */
	whole: Readonly<Record<string, boolean>>;
	sections: Readonly<Record<string, SectionView>>;
}

export const EMPTY_VIEW: TestsView = { whole: {}, sections: {} };

/** The section of a place's test cases. A suite's is `suiteKey`, which never starts with a colon. */
export const casesKey = (place: Place): string => `:${place ?? ''}`;

export function changeSection(view: TestsView, key: string, patch: SectionView): TestsView {
	return { ...view, sections: { ...view.sections, [key]: { ...view.sections[key], ...patch } } };
}

export type Mark = 'passed' | 'failed' | 'running' | 'none';

/** How something stands: the icon, and the words beside it. */
export interface Standing {
	mark: Mark;
	label: string;
}

export const placeOf = (testCase: Pick<TestReportCase, 'service'>): Place => testCase.service ?? null;

export const casesIn = (report: TestReport, place: Place): TestReportCase[] =>
	report.testCases.filter((testCase) => placeOf(testCase) === place);

export const isLiveLane = (lane: TestLane | undefined): boolean =>
	lane?.status === 'running' || lane?.status === 'waiting';

/**
 * The lanes of a batch that is over. One that ended before it got to a test case
 * — it threw, or its end is all that reached this board — must not leave that
 * test case running for ever.
 */
export function settleLanes(lanes: Readonly<Record<string, TestLane>>): Record<string, TestLane> {
	return Object.fromEntries(
		Object.entries(lanes).map(([id, lane]) => [id, isLiveLane(lane) ? { ...lane, status: 'skipped' } : lane])
	);
}

/**
 * What a test case's lane says that no run on disk does: it is going, it could
 * not run, or it ran and the run could not be kept. Its latest run would read as
 * this one's. `undefined` when the runs on disk say it all.
 */
export function laneStanding(lane: TestLane | undefined): Standing | undefined {
	if (!lane || !(isLiveLane(lane) || lane.status === 'error' || lane.unrecorded)) {
		return undefined;
	}
	const mark: Mark =
		lane.status === 'running' || lane.status === 'passed'
			? lane.status
			: lane.status === 'waiting'
				? 'none'
				: 'failed';
	return { mark, label: outcomeLabel(lane.status) };
}

/** The same beside one run: an earlier run that was clicked speaks for itself, unless the test case is going. */
export const laneNews = (lane: TestLane | undefined, { run }: SectionView): Standing | undefined =>
	run === undefined || isLiveLane(lane) ? laneStanding(lane) : undefined;

/** A test case: its lane while that has news, and its latest run otherwise. */
export function caseStanding(testCase: TestReportCase, lane: TestLane | undefined): Standing {
	return (
		laneStanding(lane) ??
		(testCase.latest ? runStanding(testCase.latest) : { mark: 'none', label: NEVER_RUN_LABEL })
	);
}

/**
 * The step a test case's board shows: the one that was clicked, else the one a
 * failed run stopped at. Only a failed run's: a passed one has failed steps too,
 * a `toPass` that was retried or a timeout that was caught. None while it is
 * going, and none by itself when the last try left no run: the steps are then an
 * older run's, and what there is to say is on the test case.
 */
export function shownStep(
	steps: readonly TraceAction[],
	testCase: string,
	section: SectionView,
	run: TestRunRecord | undefined,
	lane: TestLane | undefined
): TraceAction | undefined {
	if (isLiveLane(lane) || section.picked === testCase) {
		return undefined;
	}
	if (section.picked !== undefined) {
		return steps.find(({ callId }) => callId === section.picked);
	}
	return run && isRed(run) && !laneNews(lane, section)
		? steps.find(({ error }) => error !== undefined)
		: undefined;
}

/** A recorded run, with its tests counted when the suite listed them. */
export function runStanding(run: TestRunRecord): Standing {
	const mark: Mark = run.outcome === 'passed' ? 'passed' : isRed(run) ? 'failed' : 'none';
	const { tests } = run;
	// Failed with every test green — a coverage threshold, a crash at the end —
	// must not read as "115 passed".
	const agrees = tests !== undefined && tests.total > 0 && (run.outcome === 'passed') === (tests.failed === 0);
	return {
		mark,
		label: agrees
			? countSentence(tests)
			: [outcomeLabel(run.outcome), ...(tests && tests.total > 0 ? [countSentence(tests)] : [])].join(' · ')
	};
}

/** A list of test cases, as its section's head says it. */
export function casesStanding(
	cases: readonly TestReportCase[],
	lanes: Readonly<Record<string, TestLane>>
): Standing {
	const live = cases.filter((testCase) => testCase.id in lanes);
	if (live.some((testCase) => isLiveLane(lanes[testCase.id]))) {
		const done = live.filter((testCase) => !isLiveLane(lanes[testCase.id])).length;
		return { mark: 'running', label: live.length > 1 ? `Running · ${done} of ${live.length} done` : 'Running' };
	}
	const standings = cases.map((testCase) => caseStanding(testCase, lanes[testCase.id]));
	if (standings.length === 1) {
		return standings[0];
	}
	const failed = standings.filter(({ mark }) => mark === 'failed').length;
	const passed = standings.filter(({ mark }) => mark === 'passed').length;
	const rest = cases.length - failed - passed;
	return {
		mark: failed > 0 ? 'failed' : passed > 0 ? 'passed' : 'none',
		label: [
			...(failed > 0 ? [`${failed} of ${cases.length} failed`] : passed > 0 ? [`${passed} passed`] : []),
			...(rest > 0 ? [`${rest} ${NEVER_RUN_LABEL.toLowerCase()}`] : [])
		].join(' · ')
	};
}

/** When the newest of them ran. */
export function newestRun(cases: readonly TestReportCase[]): string | undefined {
	return cases
		.map(({ latest }) => latest?.startedAt)
		.filter((at): at is string => at !== undefined)
		.sort()
		.at(-1);
}

/** One tab of the Tests tab. */
export interface PlaceTab {
	place: Place;
	label: string;
	mark: Mark;
	/** How many tests failed there. */
	failed: number;
	/** The service the test case names is not in the settings. */
	missing?: boolean;
}

/** The project's tab, then one per service; on a test case's board, the same, with only its own marked. */
export function placeTabs(
	report: TestReport,
	options: readonly TestServiceOption[],
	panel: ServicesPanel,
	lanes: Readonly<Record<string, TestLane>>
): PlaceTab[] {
	const tab = (place: Place, label: string): PlaceTab => {
		const cases = casesIn(report, place);
		const standing = casesStanding(cases, lanes);
		const red = cases.filter((testCase) => caseStanding(testCase, lanes[testCase.id]).mark === 'failed').length;
		const suites = panel.services?.find((service) => service.id === place)?.suites;
		const all: Mark[] = [
			...(cases.length > 0 ? [standing.mark] : []),
			...(suites ? [suiteMark(suites.unit), suiteMark(suites.e2e)] : [])
		];
		return {
			place,
			label,
			mark: (['running', 'failed', 'passed'] as const).find((mark) => all.includes(mark)) ?? 'none',
			// A test case that failed in its suite and by itself is one failed test.
			failed: suites ? failedTests(suites.unit) + Math.max(failedTests(suites.e2e), red) : red
		};
	};
	const tabs = [tab(null, 'Project'), ...options.map(({ id, label }) => tab(id, label))];
	for (const { service } of report.testCases) {
		if (service !== undefined && !tabs.some(({ place }) => place === service)) {
			tabs.push({ ...tab(service, service), missing: true });
		}
	}
	return tabs;
}

const suiteMark = (row: SuiteRow): Mark =>
	row.live ? 'running' : row.latest ? runStanding(row.latest).mark : 'none';

const failedTests = ({ latest }: SuiteRow): number =>
	latest && isRed(latest) ? latest.tests?.failed || 1 : 0;

/**
 * The tab a board opens on: where its first test case runs — the project's
 * when any does — and the first service when nothing has a test case yet.
 */
export function defaultPlace(report: TestReport, options: readonly TestServiceOption[]): Place {
	const { testCases } = report;
	if (testCases.length > 0) {
		return testCases.some((testCase) => placeOf(testCase) === null) ? null : placeOf(testCases[0]);
	}
	return options[0]?.id ?? null;
}

/** One line of the tree of test cases: a story or a criterion, or a test case. */
export type CaseRow =
	| {
			kind: 'group';
			node: TestReportNode;
			depth: number;
			open: boolean;
			total: number;
			mark: Mark;
			failed: number;
	  }
	| { kind: 'case'; testCase: TestReportCase; depth: number };

/** Up to here every group is open; past it, only the ones something failed in. */
const ALL_OPEN = 20;

/**
 * The test cases of one place, under their stories and criteria. A criterion
 * with no test case at all belongs to no place, and shows in the project's:
 * it is the gap a person opens this tab to find.
 */
export function caseTree(
	report: TestReport,
	place: Place,
	lanes: Readonly<Record<string, TestLane>>,
	open: Readonly<Record<string, boolean>> = {}
): CaseRow[] {
	const here = new Map(casesIn(report, place).map((testCase) => [testCase.id, testCase] as const));
	const below = (node: TestReportNode): TestReportCase[] =>
		node.children.flatMap((child) => {
			const testCase = here.get(child.id);
			return testCase ? [testCase] : below(child);
		});
	const isGap = (node: TestReportNode): boolean =>
		node.type === 'ac'
			? !node.children.some((child) => child.type === 'testcase')
			: node.children.some(isGap);

	const rows: CaseRow[] = [];
	const walk = (nodes: readonly TestReportNode[], depth: number): void => {
		for (const node of nodes) {
			const testCase = here.get(node.id);
			if (testCase) {
				rows.push({ kind: 'case', testCase, depth });
				continue;
			}
			const cases = node.type === 'testcase' ? [] : below(node);
			if (cases.length === 0 && !(place === null && node.type !== 'testcase' && isGap(node))) {
				continue;
			}
			const failed = cases.filter(
				({ id, ...rest }) => caseStanding({ id, ...rest }, lanes[id]).mark === 'failed'
			).length;
			const isOpen = open[node.id] ?? (here.size <= ALL_OPEN || depth > 0 || failed > 0);
			rows.push({
				kind: 'group',
				node,
				depth,
				open: isOpen,
				total: cases.length,
				mark: cases.length === 0 ? 'none' : casesStanding(cases, lanes).mark,
				failed
			});
			if (isOpen) {
				walk(node.children, depth + 1);
			}
		}
	};
	walk(report.tree, 0);
	return rows;
}

/** The test case shown before one is clicked: the one running, else the first that failed, else the first. */
export function defaultCase(
	cases: readonly TestReportCase[],
	lanes: Readonly<Record<string, TestLane>>
): TestReportCase | undefined {
	return (
		cases.find(({ id }) => lanes[id]?.status === 'running') ??
		cases.find((testCase) => caseStanding(testCase, lanes[testCase.id]).mark === 'failed') ??
		cases[0]
	);
}

/**
 * How one test did in a run of its suite, from `run.json` alone, so a strip of
 * runs needs no list of tests. A run that does not say has no verdict on it:
 * how the suite did says nothing of a test that was skipped, or not written yet.
 */
export const testMarkIn = (run: TestRunRecord, test: SuiteTestRef): Mark => outcomeIn(run.tests, test) ?? 'none';

/** `Today 09:12`, `19 Dec 18:20`, in two parts; the year only when it is another one. */
export function shortWhen(at: string | undefined, now = new Date()): { day: string; time: string } | undefined {
	const date = new Date(at ?? '');
	if (Number.isNaN(date.getTime())) {
		return undefined;
	}
	const day =
		date.toDateString() === now.toDateString()
			? 'Today'
			: date.toLocaleDateString(undefined, {
					day: 'numeric',
					month: 'short',
					...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' })
				});
	return { day, time: date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) };
}
