// A board's Tests tab: a tab for the project and one per service, and in each
// the same box — the tests as a tree on the left, the picked one on the right.
// docs/tests/services.md §The board's Tests tab is the spec.
//
// Every board draws it the same way. A parent's has its test cases under their
// criteria, and in a service's tab its unit suite above them; a test case's has
// the one test case, with the steps its trace recorded. What is where is
// `shared/testsView.ts`'s to say; a run's files are `testRuns.tsx`'s to draw.
//
// Everything here is data the host handed over: names come from disk, and the
// results folder may be pulled from git.

import { useEffect, useMemo, useRef, type ReactNode } from 'react';
import type { TestRunRecord } from '../../data/types';
import { substituteCommand } from '../../settings/commandTemplate';
import {
	actionDetail,
	formatTraceDuration,
	stepFrame,
	testSteps,
	type TraceAction,
	type TraceReport
} from '../../shared/playwrightTrace';
import {
	casesIn,
	casesKey,
	casesStanding,
	caseStanding,
	caseTree,
	defaultCase,
	defaultPlace,
	isLiveLane,
	laneNews,
	laneStanding,
	newestRun,
	placeTabs,
	runStanding,
	shownStep,
	type Place,
	type SectionView,
	type Standing
} from '../../shared/testsView';
import type { ServiceRow } from '../../testing/serviceReport';
import {
	evidenceKind,
	formatDuration,
	runHistory,
	type TestLane,
	type TestReportCase,
	type TestServiceOption
} from '../../testing/testReport';
import type { TestsState } from '../app';
import { Suite } from './suitePane';
import { EvidenceFiles } from './testRuns';
import {
	Box,
	DetailHead,
	Empty,
	Failure,
	Link,
	MarkIcon,
	Output,
	pickRun,
	Row,
	runMeta,
	Section,
	SettingsLink,
	State,
	Strip,
	useChange,
	Warnings,
	type Shared,
	type TestsPaneProps
} from './testsParts';
import { FrameImage, shortPath } from './traceViewer';

export function TestsPane(props: TestsPaneProps) {
	const { state, services, view, actions } = props;
	const { report } = state;
	const error = state.error ?? state.aborted;
	if (!report) {
		return error ? (
			<p className="detail-error">{error}</p>
		) : (
			<p className="empty">{state.loading ? 'Reading test runs…' : 'No test report yet.'}</p>
		);
	}
	const tabs = placeTabs(report, state.services, services, state.lanes);
	const wanted = view.place === undefined ? defaultPlace(report, state.services) : view.place;
	// A service can leave the settings while its tab is the one up.
	const shown = tabs.find(({ place }) => place === wanted) ?? tabs[0];
	const shared: Shared = {
		...props,
		report,
		busy: state.running !== undefined || state.starting !== undefined
	};
	return (
		<div className="tests">
			{tabs.length > 1 && (
				<div className="tests-places" role="tablist" aria-label="Where the tests run">
					{tabs.map((tab) => (
						<button
							key={tab.place ?? ''}
							type="button"
							role="tab"
							aria-selected={tab === shown}
							className="tests-place"
							onClick={() => actions.change((current) => ({ ...current, place: tab.place }))}
						>
							<MarkIcon mark={tab.mark} />
							{tab.label}
							{tab.failed > 0 && <span className="tests-failed">{tab.failed} failed</span>}
						</button>
					))}
				</div>
			)}
			{error && <p className="detail-error">{error}</p>}
			<PlacePane key={shown.place ?? ''} place={shown.place} missing={shown.missing === true} {...shared} />
		</div>
	);
}

function PlacePane({ place, missing, ...shared }: Shared & { place: Place; missing: boolean }) {
	const { report, state, services, actions } = shared;
	const option = state.services.find(({ id }) => id === place);
	if (report.ticket.type === 'testcase') {
		return (report.testCases[0]?.service ?? null) === place ? (
			<Cases place={place} option={option} missing={missing} {...shared} />
		) : (
			<Elsewhere place={place} option={option} {...shared} />
		);
	}
	if (place === null) {
		return <Cases place={place} option={undefined} missing={false} {...shared} />;
	}
	const service = services.services?.find(({ id }) => id === place);
	return (
		<>
			{service && <Suite service={service} suite="unit" {...shared} />}
			{service?.suites.e2e.command !== undefined || service?.suites.e2e.latest ? (
				<ServiceE2e place={place} option={option} service={service} missing={missing} {...shared} />
			) : casesIn(report, place).length > 0 || option?.command !== undefined ? (
				<Cases place={place} option={option} missing={missing} {...shared} />
			) : (
				<Section title="E2E" sub={option?.folder}>
					<Empty>
						{option?.label ?? place} has no e2e command yet. <SettingsLink actions={actions} />
					</Empty>
				</Section>
			)}
		</>
	);
}

/** A service's E2E: this ticket's test cases, or the suite they are part of. */
function ServiceE2e({
	service,
	...rest
}: Shared & { place: string; option: TestServiceOption | undefined; service: ServiceRow; missing: boolean }) {
	const { place, report, view, actions } = rest;
	const cases = casesIn(report, place);
	// With no test case here, the suite is all there is to show.
	const whole = view.whole[place] ?? cases.length === 0;
	const total = service.suites.e2e.latest?.tests?.total;
	const choose = (next: boolean) =>
		actions.change((current) => ({ ...current, whole: { ...current.whole, [place]: next } }));
	const scope = (
		<div className="tests-scope" role="group" aria-label="Which e2e tests">
			<button type="button" aria-pressed={!whole} onClick={() => choose(false)}>
				This {TICKET_WORD[report.ticket.type]} {cases.length}
			</button>
			<button type="button" aria-pressed={whole} onClick={() => choose(true)}>
				Whole suite{total === undefined ? '' : ` ${total}`}
			</button>
		</div>
	);
	return whole ? (
		<Suite service={service} suite="e2e" scope={scope} {...rest} />
	) : (
		<Cases scope={scope} {...rest} />
	);
}

const TICKET_WORD = { epic: 'epic', story: 'story', ac: 'criterion', testcase: 'test case' } as const;

/** A tab of a test case's board that is not where it runs. */
function Elsewhere({
	place,
	option,
	report,
	state,
	busy,
	actions
}: Shared & { place: Place; option: TestServiceOption | undefined }) {
	const { id, service } = report.testCases[0] ?? { id: report.ticket.id };
	const here = option?.label ?? 'Project';
	const home = service === undefined ? 'Project' : (state.services.find((row) => row.id === service)?.label ?? service);
	const runnable = place === null ? state.command !== undefined : option?.command !== undefined;
	return (
		<Section title="E2E" sub={commandText(place, option, state, report)}>
			<Empty>
				{runnable ? (
					<>
						{id} runs in {home}, not in {here}.{' '}
						<button
							type="button"
							className="button secondary"
							disabled={busy}
							onClick={() => actions.setService(place)}
						>
							Run it in {here} instead
						</button>
					</>
				) : (
					<>
						{here} has no command for one test case yet. <SettingsLink actions={actions} />
					</>
				)}
			</Empty>
		</Section>
	);
}

/** The test cases of one place: their tree, and the picked one. */
function Cases({
	place,
	option,
	missing,
	scope,
	...shared
}: Shared & {
	place: Place;
	option: TestServiceOption | undefined;
	missing: boolean;
	scope?: ReactNode;
}) {
	const { report, state, view, busy, actions } = shared;
	const key = casesKey(place);
	const section = view.sections[key] ?? {};
	const change = useChange(key, actions);
	const cases = casesIn(report, place);
	const single = report.ticket.type === 'testcase';
	const rows = useMemo(
		() => (single ? [] : caseTree(report, place, state.lanes, section.open)),
		[single, report, place, state.lanes, section.open]
	);
	const picked = cases.find(({ id }) => id === section.picked) ?? defaultCase(cases, state.lanes);
	const command = place === null ? state.command : option?.command;
	const standing = casesStanding(cases, state.lanes);
	const starting = state.starting !== undefined && state.starting.service === place;
	const live = starting || standing.mark === 'running' || cases.some(({ id }) => state.lanes[id]?.status === 'waiting');
	// The newest run on disk is not when that was, for a test case whose last try left none.
	const news = live || cases.some(({ id }) => laneStanding(state.lanes[id]));
	const title = 'E2E';
	const sub = commandText(place, option, state, report);

	// A place with nothing in it says so, and why: no command, or no test case.
	if (cases.length === 0 && rows.length === 0) {
		return (
			<Section title={title} sub={sub} aside={scope}>
				<Empty>
					{command === undefined ? (
						<>
							{option?.label ?? 'The project'} has no {place === null ? 'test' : 'e2e'} command yet.{' '}
							<SettingsLink actions={actions} />
						</>
					) : (
						`No test case of ${report.ticket.id} runs in ${option?.label ?? 'Project'}.`
					)}
				</Empty>
			</Section>
		);
	}

	const why = missing
		? `“${place}” is not a service in the Tests settings.`
		: command === undefined
			? `${option?.label ?? 'The project'} has no command for a test case yet.`
			: undefined;
	return (
		<Section
			title={title}
			sub={sub}
			aside={
				<>
					{scope}
					{cases.length > 0 && (
						<State
							standing={live && standing.mark !== 'running' ? { mark: 'running', label: 'Starting…' } : standing}
							at={news ? undefined : newestRun(cases)}
						/>
					)}
					{live ? (
						<button type="button" className="button danger" onClick={actions.stop}>
							Stop
						</button>
					) : (
						<button
							type="button"
							className="button"
							disabled={why !== undefined || busy || cases.length === 0}
							title={why ?? (busy ? 'Another tab’s test cases are running' : undefined)}
							onClick={() => actions.run(place)}
						>
							{single ? 'Run' : `Run ${cases.length}`}
						</button>
					)}
				</>
			}
		>
			{why && (
				<p className="tests-note">
					⚠ {why} <SettingsLink actions={actions} />
				</p>
			)}
			{place === null && state.evidenceConfigured && state.concurrency > 1 && (
				<p className="tests-note">
					⚠ Tests at once is {state.concurrency}. A test tool that clears its output folder when a run
					starts will lose evidence when two runs overlap.
				</p>
			)}
			{single && picked ? (
				<OneCase testCase={picked} section={section} change={change} {...shared} />
			) : (
				<Box
					list={
						<ul className="tests-rows">
							{rows.map((row) =>
								row.kind === 'group' ? (
									<Row
										key={row.node.id}
										depth={row.depth}
										mark={row.mark}
										open={row.open}
										label={row.node.title}
										prefix={row.node.key}
										failed={row.failed}
										note={
											row.total === 0
												? 'no test case yet'
												: `${row.total} test ${row.total === 1 ? 'case' : 'cases'}`
										}
										onPick={() => change({ open: { ...section.open, [row.node.id]: !row.open } })}
										link={{
											label: 'Open',
											title: `Open ${row.node.id}`,
											onClick: () => actions.openTicket(row.node.id)
										}}
									/>
								) : (
									<Row
										key={row.testCase.id}
										depth={row.depth}
										mark={caseStanding(row.testCase, state.lanes[row.testCase.id]).mark}
										picked={row.testCase.id === picked?.id}
										label={row.testCase.title}
										prefix={row.testCase.key}
										note={caseNote(row.testCase, state.lanes[row.testCase.id])}
										onPick={() => change({ picked: row.testCase.id, run: undefined })}
									/>
								)
							)}
						</ul>
					}
				>
					{picked ? (
						<PickedCase
							key={picked.id}
							testCase={picked}
							section={section}
							change={change}
							canRun={why === undefined}
							{...shared}
						/>
					) : (
						<p className="tests-note">No test case yet. Write one for a criterion on the left.</p>
					)}
				</Box>
			)}
		</Section>
	);
}

function caseNote(testCase: TestReportCase, lane: TestLane | undefined): string {
	if (lane && laneStanding(lane)) {
		return isLiveLane(lane) ? lane.status : '';
	}
	return formatDuration(testCase.latest?.startedAt, testCase.latest?.finishedAt) ?? (testCase.latest ? '' : 'not run');
}

/** The command a place's test cases run with; on a test case's board, with its id in it. */
function commandText(
	place: Place,
	option: TestServiceOption | undefined,
	state: TestsState,
	report: Shared['report']
): string | undefined {
	const command = place === null ? state.command : option?.command;
	if (command === undefined) {
		return option?.folder;
	}
	const { type, id, key } = report.ticket;
	return [
		option?.folder,
		type === 'testcase' ? substituteCommand(command, { id, key }) : command,
		option && option.compose.length > 0 ? `starts ${option.compose.join(', ')} first` : undefined
	]
		.filter(Boolean)
		.join(' · ');
}

interface CaseProps extends Shared {
	testCase: TestReportCase;
	section: SectionView;
	change: (patch: SectionView) => void;
}

/** A test case's runs, newest first, the earlier ones asked for once. */
function useCaseRuns(testCase: TestReportCase, { state, actions }: Shared): TestRunRecord[] {
	const fetched = state.runs[testCase.id];
	const missing = testCase.runCount > 1 && fetched === undefined;
	useEffect(() => {
		if (missing) {
			actions.loadRuns(testCase.id);
		}
	}, [testCase.id, missing, actions]);
	return runHistory(testCase.latest, fetched?.runs);
}

/** A test case's own board: the tree goes on into the steps its trace recorded. */
function OneCase(props: CaseProps) {
	const { testCase, section, change, report, state, actions } = props;
	const runs = useCaseRuns(testCase, props);
	const run = pickRun(runs, section);
	const lane = state.lanes[testCase.id];
	const archive = run?.files.find((file) => !file.missing && evidenceKind(file.name) === 'archive');
	const traceKey = run && archive ? `${testCase.id}/${run.id}/${archive.name}` : undefined;
	const entry = traceKey === undefined ? undefined : state.traces[traceKey];
	useEffect(() => {
		if (run && archive && entry === undefined) {
			actions.loadTrace(testCase.id, run.id, archive.name);
		}
	}, [traceKey, entry === undefined, actions]);
	const trace = entry && 'trace' in entry ? entry.trace : undefined;
	const live = isLiveLane(lane);
	// While it goes, the steps there are belong to the run before.
	const steps = useMemo(() => (trace && !live ? testSteps(trace) : []), [trace, live]);

	const parent = report.ancestors[0];
	const news = laneNews(lane, section);
	const standing = news ?? (run ? runStanding(run) : caseStanding(testCase, lane));
	const step = shownStep(steps, testCase.id, section, run, lane);
	const open = section.open?.[parent?.id ?? ''] ?? true;
	const deep = parent ? 1 : 0;
	return (
		<Box
			list={
				<>
					<ul className="tests-rows">
						{parent && (
							<Row
								depth={0}
								mark={standing.mark}
								open={open}
								prefix={parent.key}
								label={parent.title}
								note=""
								onPick={() => change({ open: { ...section.open, [parent.id]: !open } })}
								link={{
									label: 'Open',
									title: `Open ${parent.id}`,
									onClick: () => actions.openTicket(parent.id)
								}}
							/>
						)}
						{open && (
							<Row
								depth={deep}
								mark={standing.mark}
								picked={step === undefined}
								prefix={testCase.key}
								label={testCase.title}
								note={(run && !news && formatDuration(run.startedAt, run.finishedAt)) || ''}
								onPick={() => change({ picked: testCase.id })}
							/>
						)}
						{open &&
							steps.map((candidate) => (
								<Row
									key={candidate.callId}
									depth={deep + 1 + candidate.depth}
									mark={stepStanding(candidate).mark}
									picked={candidate === step}
									label={stepTitle(candidate)}
									note={
										candidate.endTime === undefined
											? 'unfinished'
											: formatTraceDuration(candidate.endTime - candidate.startTime)
									}
									onPick={() => change({ picked: candidate.callId })}
								/>
							))}
					</ul>
					{run && !live && steps.length === 0 && (
						<p className="tests-note tests-rows-note">
							{entry && 'status' in entry
								? 'Reading its steps…'
								: entry && 'error' in entry && !entry.notATrace
									? entry.error
									: 'This run recorded no steps. A Playwright trace among its evidence files lists them.'}
						</p>
					)}
				</>
			}
		>
			{step && trace && run && archive && traceKey !== undefined ? (
				<StepDetail
					step={step}
					number={steps.indexOf(step) + 1}
					steps={steps}
					trace={trace}
					traceKey={traceKey}
					run={run}
					runs={runs}
					file={archive.name}
					{...props}
				/>
			) : (
				<CaseDetail canRun={false} runs={runs} {...props} />
			)}
		</Box>
	);
}

const stepStanding = (step: TraceAction): Standing =>
	step.error !== undefined
		? { mark: 'failed', label: 'Failed' }
		: step.unfinished
			? { mark: 'none', label: 'Did not finish' }
			: { mark: 'passed', label: 'Passed' };

function stepTitle(step: TraceAction): string {
	const detail = actionDetail(step);
	return detail === undefined ? step.title : `${step.title} ${detail}`;
}

/** The picked test case of a list, whose runs are read once it is picked. */
function PickedCase(props: CaseProps & { canRun: boolean }) {
	return <CaseDetail runs={useCaseRuns(props.testCase, props)} {...props} />;
}

/** The right side on a test case: which run, and what it left behind. */
function CaseDetail({
	canRun,
	runs,
	...props
}: CaseProps & { canRun: boolean; runs: readonly TestRunRecord[] }) {
	const { testCase, section, change, report, state, busy, actions } = props;
	const run = pickRun(runs, section);
	const lane = state.lanes[testCase.id];
	const live = isLiveLane(lane);
	const news = laneNews(lane, section);
	const standing = news ?? (run ? runStanding(run) : caseStanding(testCase, lane));
	const single = report.ticket.type === 'testcase';
	const story = report.ancestors.find(({ type }) => type === 'story') ?? report.ancestors.at(-1);
	return (
		<>
			<DetailHead
				title={
					<>
						<span className="test-key">{testCase.id}</span> {testCase.title}
					</>
				}
				standing={standing}
				meta={news ? [] : runMeta(run)}
				aside={
					<>
						{single ? (
							story && (
								<Link onClick={() => actions.openTicket(story.id, 'tests')}>All tests of {story.key}</Link>
							)
						) : (
							<Link onClick={() => actions.openTicket(testCase.id, 'tests')}>Open test case</Link>
						)}
						{canRun && !live && (
							<button
								type="button"
								className="button secondary"
								disabled={busy}
								aria-label={`Run ${testCase.id}`}
								onClick={() => actions.run(testCase.service ?? null, testCase.id)}
							>
								Run
							</button>
						)}
					</>
				}
			/>
			<Strip runs={runs} picked={run?.id} markOf={(one) => runStanding(one).mark} onPick={(id) => change({ run: id, picked: single ? undefined : testCase.id })} />
			{testCase.warning && <p className="tests-note">⚠ {testCase.warning}</p>}
			<LaneNote lane={lane} run={run} />
			{live ? (
				<LiveOutput testCase={testCase.id} state={state} />
			) : run ? (
				// Keyed by the run: a player that fell back to this run's bytes must not play them for the next.
				<CaseRun key={run.id} id={testCase.id} inService={testCase.service !== undefined} run={run} {...props} />
			) : (
				!news && <p className="tests-note">This test case has never been run.</p>
			)}
		</>
	);
}

/** Why the last try left no run, above whichever one is shown instead. */
function LaneNote({ lane, run }: { lane: TestLane | undefined; run: TestRunRecord | undefined }) {
	if (!lane?.note || isLiveLane(lane) || !laneStanding(lane)) {
		return null;
	}
	// The run can be this very one: it was kept, and the ticket could not be written.
	const earlier = run !== undefined && (lane.startedAt === undefined || run.startedAt !== lane.startedAt);
	return (
		<p className="detail-error">
			{lane.note} {earlier && <span className="tests-note">What is below is an earlier run.</span>}
		</p>
	);
}

/** A run of a test case: its files on one side, its output on the other. */
function CaseRun({
	id,
	inService,
	run,
	state,
	actions
}: Shared & { id: string; inService: boolean; run: TestRunRecord }) {
	const output = state.output[`${id}/${run.id}`];
	const wanted = run.hasOutput && output === undefined;
	useEffect(() => {
		if (wanted) {
			actions.loadOutput(id, run.id);
		}
	}, [id, run.id, wanted, actions]);
	return (
		<>
			<Warnings run={run} />
			<div className="tests-result">
				{/* `tests.evidence` describes the project's files: a service's run with none is not worth a word. */}
				{(run.files.length > 0 || !inService) && (
					<EvidenceFiles
						testCase={id}
						run={run}
						base={state.evidenceBases[id]}
						eager
						canOpen={state.canOpenEvidence}
						media={state.media}
						traces={state.traces}
						traceFrames={state.traceFrames}
						traceViewer={state.traceViewer}
						onLoadMedia={actions.loadMedia}
						onLoadTrace={actions.loadTrace}
						onLoadTraceFrame={actions.loadTraceFrame}
						onOpenTraceViewer={actions.openTraceViewer}
						onOpenTraceSource={actions.openTraceSource}
						onOpenEvidence={actions.openEvidence}
					/>
				)}
				<Output run={run} output={output} />
			</div>
			<div className="tests-links">
				{run.hasOutput && (
					<Link onClick={() => actions.openEvidence(id, run.id, 'output.log')}>Open full log</Link>
				)}
				<Link onClick={() => actions.openEvidence(id, run.id)}>Reveal folder</Link>
			</div>
		</>
	);
}

/** One step of a test case's trace: why it failed, and the page after it. */
function StepDetail({
	step,
	number,
	steps,
	trace,
	traceKey,
	run,
	runs,
	file,
	testCase,
	change,
	state,
	actions
}: CaseProps & {
	step: TraceAction;
	number: number;
	steps: readonly TraceAction[];
	trace: TraceReport;
	traceKey: string;
	run: TestRunRecord;
	runs: readonly TestRunRecord[];
	file: string;
}) {
	const frame = stepFrame(trace, steps, step);
	const source = step.stack?.[0];
	return (
		<>
			<DetailHead
				title={stepTitle(step)}
				standing={stepStanding(step)}
				meta={[
					`Step ${number} of ${steps.length}`,
					...(step.endTime === undefined ? [] : [formatTraceDuration(step.endTime - step.startTime)])
				]}
			/>
			<Strip runs={runs} picked={run.id} markOf={(one) => runStanding(one).mark} onPick={(id) => change({ run: id, picked: undefined })} />
			<LaneNote lane={state.lanes[testCase.id]} run={run} />
			{step.error && (
				<Failure
					message={step.error.message}
					source={source && `${shortPath(source.file)}:${source.line}`}
					onOpen={source && (() => actions.openTraceSource(source.file, source.line, source.column))}
				/>
			)}
			{frame && (
				<figure className="tests-frame">
					<FrameImage
						frame={frame}
						frames={state.traceFrames}
						frameKey={(name) => `${traceKey}#${name}`}
						onLoadFrame={(name) => actions.loadTraceFrame(testCase.id, run.id, file, name)}
					/>
					<figcaption>
						{number < steps.length ? 'The page just before the next step' : 'The page at the end of the run'}
					</figcaption>
				</figure>
			)}
			<div className="tests-links">
				{!step.error && source && (
					<Link onClick={() => actions.openTraceSource(source.file, source.line, source.column)}>
						Open in the test
					</Link>
				)}
				<Link onClick={() => actions.openTraceViewer(testCase.id, run.id, file)}>
					Open in Playwright Trace Viewer
				</Link>
			</div>
		</>
	);
}

/** What the batch prints about this test case while it goes, its own lines and the batch's. */
function LiveOutput({ testCase, state }: { testCase: string; state: TestsState }) {
	const ref = useRef<HTMLPreElement>(null);
	const lines = state.log.filter((line) => line.testCase === undefined || line.testCase === testCase);
	useEffect(() => {
		if (ref.current) {
			ref.current.scrollTop = ref.current.scrollHeight;
		}
	}, [lines.length]);
	return (
		<pre className="tests-output" ref={ref} aria-live="polite">
			{lines.length === 0
				? 'Output appears here as the command runs.'
				: lines.map(({ text }) => text).join('\n')}
		</pre>
	);
}
