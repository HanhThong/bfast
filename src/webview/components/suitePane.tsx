// A service's whole unit or e2e suite on a board's Tests tab: the tests its
// report listed, as folders and files, and what one run of it left behind.
// docs/tests/services.md §The board's Tests tab is the spec.

import { useEffect, useMemo, type ReactNode } from 'react';
import type { TestRunRecord } from '../../data/types';
import type { SuiteKind } from '../../settings/testServices';
import { percentText } from '../../shared/coverage';
import { formatTraceDuration } from '../../shared/playwrightTrace';
import { isSuiteLive, suiteKey, suiteRunKey } from '../../shared/servicesPanel';
import { suiteTree, type SuiteTest, type SuiteTreeRow } from '../../shared/suiteTests';
import { runStanding, testMarkIn, type Standing } from '../../shared/testsView';
import type { ServiceRow } from '../../testing/serviceReport';
import { runHistory } from '../../testing/testReport';
import { formatTime } from './testRuns';
import {
	Box,
	Chip,
	DetailHead,
	Empty,
	Failure,
	Link,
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
	whenText,
	type Shared
} from './testsParts';

/** The row for the suite as a whole; no test's key has this shape. */
const WHOLE = '';
const testKey = (file: string, name: string): string => `${file}\n${name}`;

/** A service's whole unit or e2e suite: the tests in it, as folders and files. */
export function Suite({
	service,
	suite,
	scope,
	services,
	view,
	actions
}: Shared & { service: ServiceRow; suite: SuiteKind; scope?: ReactNode }) {
	const row = service.suites[suite];
	const key = suiteKey(service.id, suite);
	const section = view.sections[key] ?? {};
	const change = useChange(key, actions);
	const name = `${service.label} ${suite} tests`;
	const title = suite === 'unit' ? 'Unit' : 'E2E';
	const live = isSuiteLive(services, service.id, suite);
	const fetched = services.runs[key];
	const runs = runHistory(row.latest, fetched?.runs);
	const run = pickRun(runs, section);
	const runKey = run && suiteRunKey(service.id, suite, run.id);
	const files = runKey === undefined ? undefined : services.tests[runKey];
	const output = runKey === undefined ? undefined : services.output[runKey];

	const wantsRuns = row.runCount > 1 && fetched === undefined;
	useEffect(() => {
		if (wantsRuns) {
			actions.loadSuiteRuns(service.id, suite);
		}
	}, [wantsRuns, service.id, suite, actions]);
	const wantsTests = run?.tests !== undefined && files === undefined;
	useEffect(() => {
		if (wantsTests && run) {
			actions.loadSuiteTests(service.id, suite, run.id);
		}
	}, [wantsTests, run?.id, service.id, suite, actions]);

	const counts = run?.tests;
	const filter = section.filter ?? (counts && counts.failed > 0 ? 'failed' : 'all');
	const query = section.query ?? '';
	const tree = useMemo(
		() => suiteTree(files ?? [], { filter: query.trim() === '' ? filter : 'all', query, open: section.open ?? {} }),
		[files, filter, query, section.open]
	);

	const firstFailed = counts?.failing[0];
	const pickedKey = section.picked ?? (firstFailed ? testKey(firstFailed.file, firstFailed.name) : WHOLE);
	const picked = useMemo(() => {
		for (const { path, noSource, tests } of files ?? []) {
			const test = tests.find(({ name: own }) => testKey(path, own) === pickedKey);
			if (test) {
				return { file: path, test, canOpen: !noSource };
			}
		}
		return undefined;
	}, [files, pickedKey]);

	const wantsOutput = run?.hasOutput === true && output === undefined && !picked;
	useEffect(() => {
		if (wantsOutput && run) {
			actions.loadSuiteOutput(service.id, suite, run.id);
		}
	}, [wantsOutput, run?.id, service.id, suite, actions]);

	const sub = [
		service.folder,
		row.command,
		suite === 'e2e' && service.compose.length > 0 ? `starts ${service.compose.join(', ')} first` : undefined
	]
		.filter(Boolean)
		.join(' · ');
	if (row.command === undefined && !run) {
		return (
			<Section title={title} sub={service.folder} aside={scope}>
				<Empty>
					{service.label} has no {suite} command yet. <SettingsLink actions={actions} />
				</Empty>
			</Section>
		);
	}

	const error = services.errors[key];
	const notice = live ? undefined : row.notice;
	const all = counts ? `All ${counts.total} tests` : 'All tests';
	return (
		<Section
			title={title}
			sub={sub}
			aside={
				<>
					{scope}
					<State
						standing={
							live
								? { mark: 'running', label: liveLabel(row.live?.status) }
								: row.latest
									? runStanding(row.latest)
									: { mark: 'none', label: 'Not run yet' }
						}
						at={live ? undefined : row.latest?.startedAt}
					/>
					{live ? (
						<button
							type="button"
							className="button danger"
							aria-label={`Stop ${name}`}
							onClick={() => actions.stopSuite(service.id, suite)}
						>
							Stop
						</button>
					) : (
						<button
							type="button"
							className="button"
							disabled={row.command === undefined}
							aria-label={`Run ${name}`}
							title={row.command === undefined ? `${service.label} has no ${suite} command` : undefined}
							onClick={() => actions.runSuite(service.id, suite)}
						>
							Run all{row.latest?.tests ? ` ${row.latest.tests.total}` : ''}
						</button>
					)}
				</>
			}
		>
			{error && <p className="detail-error">{error}</p>}
			{/* The last try left nothing on disk: what is below is an older run. */}
			{notice && (
				<p className={notice.kind === 'error' ? 'detail-error' : 'tests-note'}>
					{notice.message} <span className="tests-note">({formatTime(notice.at)})</span>
				</p>
			)}
			{live && <p className="tests-note">Its output is in the BFAST Tests channel while it runs.</p>}
			{run && (
				<Box
					tools={
						counts && counts.total > 0 ? (
							<>
								{counts.failed > 0 && (
									<div className="tests-chips" role="group" aria-label="Which tests">
										<Chip on={filter === 'failed' && query === ''} onClick={() => change({ filter: 'failed', open: {} })}>
											Failed {counts.failed}
										</Chip>
										<Chip on={filter === 'all' && query === ''} onClick={() => change({ filter: 'all', open: {} })}>
											All {counts.total}
										</Chip>
									</div>
								)}
								<input
									type="search"
									className="settings-input tests-find"
									aria-label={`Find a test in ${name}`}
									placeholder="Find a test"
									value={query}
									onChange={(event) => change({ query: event.target.value, open: {} })}
								/>
							</>
						) : undefined
					}
					list={
						<>
							<ul className="tests-rows">
								<Row
									depth={0}
									picked={!picked}
									strong
									label={all}
									note={run.coverage ? 'output and coverage' : 'output'}
									onPick={() => change({ picked: WHOLE })}
								/>
								{tree.rows.map((line, index) => (
									<TreeLine
										key={index}
										line={line}
										picked={picked?.test}
										onOpen={(path, next) => change({ open: { ...section.open, [path]: next } })}
										onPick={(file, test) => change({ picked: testKey(file, test.name) })}
									/>
								))}
							</ul>
							{tree.more > 0 && (
								<p className="tests-note tests-rows-note">{tree.more} more. Search to narrow them down.</p>
							)}
							{files && files.length > 0 && tree.rows.length === 0 && (
								<p className="tests-note tests-rows-note">No test matches.</p>
							)}
							{!counts && (
								<p className="tests-note tests-rows-note">
									{row.report ? (
										'This run left no test report, so its tests are not listed.'
									) : (
										<>
											These tests run, but BFAST cannot list them one by one: the suite has no <b>Test report</b> in the
											settings.{' '}
											<SettingsLink actions={actions} />
										</>
									)}
								</p>
							)}
						</>
					}
				>
					<DetailHead
						title={picked ? picked.test.name : all}
						under={picked?.file}
						standing={picked ? testStanding(picked.test) : runStanding(run)}
						meta={
							picked
								? [whenText(run.startedAt), picked.test.ms === undefined ? undefined : formatTraceDuration(picked.test.ms)]
								: runMeta(run)
						}
					/>
					<Strip
						runs={runs}
						picked={run.id}
						more={(fetched?.total ?? row.runCount) - runs.length}
						markOf={(one) =>
							!picked
								? runStanding(one).mark
								: one.id === run.id
									? testStanding(picked.test).mark
									: testMarkIn(one, { file: picked.file, name: picked.test.name })
						}
						onPick={(id) => change({ run: id })}
					/>
					{picked ? (
						<TestResult
							test={picked.test}
							file={picked.file}
							all={all}
							onOpen={
								picked.canOpen
									? () => actions.openSuiteSource(service.id, suite, picked.file, picked.test.line)
									: undefined
							}
						/>
					) : (
						<>
							<Warnings run={run} />
							<Coverage run={run} />
							<Output run={run} output={output} />
							<div className="tests-links">
								{run.hasOutput && (
									<Link onClick={() => actions.openSuiteRun(service.id, suite, run.id, 'log')}>
										Open full log
									</Link>
								)}
								<Link onClick={() => actions.openSuiteRun(service.id, suite, run.id, 'folder')}>
									Reveal folder
								</Link>
							</div>
						</>
					)}
				</Box>
			)}
		</Section>
	);
}

function liveLabel(status: 'preparing' | 'waiting' | 'running' | undefined): string {
	switch (status) {
		case 'running':
			return 'Running';
		case 'waiting':
			return 'Waiting for another test run to finish';
		case 'preparing':
			return 'Bringing its compose services up';
		default:
			return 'Starting…';
	}
}

const testStanding = ({ outcome }: SuiteTest): Standing =>
	outcome === 'skipped'
		? { mark: 'none', label: 'Skipped' }
		: { mark: outcome, label: outcome === 'passed' ? 'Passed' : 'Failed' };

function TreeLine({
	line,
	picked,
	onOpen,
	onPick
}: {
	line: SuiteTreeRow;
	picked: SuiteTest | undefined;
	onOpen: (path: string, open: boolean) => void;
	onPick: (file: string, test: SuiteTest) => void;
}) {
	return line.kind === 'test' ? (
		<Row
			depth={line.depth}
			mark={testStanding(line.test).mark}
			picked={line.test === picked}
			label={line.test.name}
			note={line.test.outcome === 'skipped' ? 'skipped' : line.test.ms === undefined ? '' : formatTraceDuration(line.test.ms)}
			onPick={() => onPick(line.file, line.test)}
		/>
	) : (
		<Row
			depth={line.depth}
			mark={line.failed > 0 ? 'failed' : 'passed'}
			open={line.open}
			mono
			label={line.label}
			failed={line.failed}
			note={`${line.total} ${line.total === 1 ? 'test' : 'tests'}`}
			onPick={() => onOpen(line.path, !line.open)}
		/>
	);
}

function TestResult({
	test,
	file,
	all,
	onOpen
}: {
	test: SuiteTest;
	file: string;
	all: string;
	/** Absent when the test's "file" is a package or a class: there is nothing to open. */
	onOpen?: () => void;
}) {
	return test.outcome === 'failed' ? (
		<Failure
			message={test.message || 'The report does not say why.'}
			source={test.line === undefined ? file : `${file}:${test.line}`}
			onOpen={onOpen}
		/>
	) : (
		<>
			<p className="tests-note">What the whole run printed is under {all}.</p>
			{onOpen && (
				<div className="tests-links">
					<Link onClick={onOpen}>Open {file}</Link>
				</div>
			)}
		</>
	);
}

/** What a suite's run covered. */
function Coverage({ run }: { run: TestRunRecord }) {
	const lines = run.coverage && percentText(run.coverage.lines);
	if (!lines) {
		return null;
	}
	const branches = percentText(run.coverage!.branches);
	return (
		<p className="tests-coverage">
			<span className="tests-note">Coverage</span>
			<span>
				<b>{lines}</b> lines
			</span>
			<span className="tests-meter" aria-hidden="true">
				<span style={{ width: lines }} />
			</span>
			{branches && (
				<span>
					<b>{branches}</b> branches
				</span>
			)}
		</p>
	);
}
