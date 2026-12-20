// The pieces every section of a board's Tests tab is made of: its head, the box
// with a tree on the left and a detail on the right, a row, a strip of runs.
// `testsPane.tsx` and `suitePane.tsx` put them together, so a test case and a
// service's suite cannot come to look different.

import type { ReactNode } from 'react';
import type { TestRunRecord } from '../../data/types';
import type { SuiteKind } from '../../settings/testServices';
import type { ServicesPanel } from '../../shared/servicesPanel';
import {
	changeSection,
	shortWhen,
	type Mark,
	type Place,
	type SectionView,
	type Standing,
	type TestsView
} from '../../shared/testsView';
import { formatDuration } from '../../testing/testReport';
import type { TestsState } from '../app';

/** Everything the tab asks for. The ticket is the app's to add. */
export interface TestsActions {
	run: (service: Place, testCase?: string) => void;
	stop: () => void;
	loadRuns: (testCase: string) => void;
	loadOutput: (testCase: string, run: string) => void;
	loadMedia: (testCase: string, run: string, file: string, convert?: boolean) => void;
	loadTrace: (testCase: string, run: string, file: string) => void;
	loadTraceFrame: (testCase: string, run: string, file: string, frame: string) => void;
	openTraceViewer: (testCase: string, run: string, file: string) => void;
	openTraceSource: (file: string, line: number, column?: number) => void;
	openEvidence: (testCase: string, run: string, file?: string) => void;
	runSuite: (service: string, suite: SuiteKind) => void;
	stopSuite: (service: string, suite: SuiteKind) => void;
	loadSuiteRuns: (service: string, suite: SuiteKind) => void;
	loadSuiteOutput: (service: string, suite: SuiteKind, run: string) => void;
	loadSuiteTests: (service: string, suite: SuiteKind, run: string) => void;
	openSuiteRun: (service: string, suite: SuiteKind, run: string, what: 'log' | 'folder') => void;
	openSuiteSource: (service: string, suite: SuiteKind, file: string, line?: number) => void;
	/** Moves the board's test case to a service, or with `null` to the project's command. */
	setService: (service: Place) => void;
	openTicket: (id: string, tab?: 'tests') => void;
	openSettings: () => void;
	change: (update: (view: TestsView) => TestsView) => void;
}

export interface TestsPaneProps {
	state: TestsState;
	services: ServicesPanel;
	view: TestsView;
	actions: TestsActions;
}

/** What every section is handed. */
export interface Shared extends TestsPaneProps {
	report: NonNullable<TestsState['report']>;
	/** A batch of test cases is going, or about to: one at a time on a board. */
	busy: boolean;
}

/** The run a section shows: the one that was clicked, while there is one, else the latest. */
export function pickRun(runs: readonly TestRunRecord[], section: SectionView): TestRunRecord | undefined {
	return runs.find(({ id }) => id === section.run) ?? runs[0];
}

export function useChange(key: string, actions: TestsActions): (patch: SectionView) => void {
	return (patch) => actions.change((view) => changeSection(view, key, patch));
}

export function Section({
	title,
	sub,
	aside,
	children
}: {
	title: string;
	sub?: string;
	aside?: ReactNode;
	children: ReactNode;
}) {
	return (
		<section className="tests-section" aria-label={title}>
			<header className="tests-head">
				<div className="tests-title">
					<h2>{title}</h2>
					{sub && <code>{sub}</code>}
				</div>
				{aside && <div className="tests-aside">{aside}</div>}
			</header>
			{children}
		</section>
	);
}

export function Box({ tools, list, children }: { tools?: ReactNode; list: ReactNode; children: ReactNode }) {
	return (
		<div className="tests-box">
			<div className="tests-list">
				{tools && <div className="tests-tools">{tools}</div>}
				<div className="tests-scroll">{list}</div>
			</div>
			<div className="tests-detail">{children}</div>
		</div>
	);
}

export function Empty({ children }: { children: ReactNode }) {
	return <p className="tests-empty">{children}</p>;
}

export function Link({ onClick, children }: { onClick: () => void; children: ReactNode }) {
	return (
		<button type="button" className="scan-issue-location" onClick={onClick}>
			{children}
		</button>
	);
}

export const SettingsLink = ({ actions }: { actions: TestsActions }) => (
	<Link onClick={actions.openSettings}>Open settings</Link>
);

/** One line of a tree: a branch that opens, or a row that is picked. */
export function Row({
	depth,
	mark,
	prefix,
	label,
	note,
	failed = 0,
	open,
	picked = false,
	mono = false,
	strong = false,
	onPick,
	link
}: {
	depth: number;
	mark?: Mark;
	/** The ticket's key, before its title. */
	prefix?: string;
	label: string;
	note: string;
	failed?: number;
	/** Present for a branch. */
	open?: boolean;
	picked?: boolean;
	mono?: boolean;
	strong?: boolean;
	onPick: () => void;
	link?: { label: string; title: string; onClick: () => void };
}) {
	return (
		<li className="tests-line">
			<button
				type="button"
				className={`tests-row${mono ? ' is-mono' : ''}${strong ? ' is-strong' : ''}`}
				style={{ paddingLeft: `${8 + depth * 18}px` }}
				aria-expanded={open}
				aria-current={picked ? 'true' : undefined}
				onClick={onPick}
			>
				{!strong && (
					<span className="tests-chevron" aria-hidden="true">
						{open === undefined ? '' : open ? <Chevron down /> : <Chevron />}
					</span>
				)}
				{mark && <MarkIcon mark={mark} />}
				<span className="tests-label">
					{prefix && <span className="test-key">{prefix}</span>} {label}
				</span>
				{failed > 0 && <span className="tests-failed">{failed} failed</span>}
				{note && <span className="tests-row-note">{note}</span>}
			</button>
			{link && (
				<button type="button" className="scan-issue-location tests-line-link" title={link.title} onClick={link.onClick}>
					{link.label}
				</button>
			)}
		</li>
	);
}

export function Chip({ on, onClick, children }: { on: boolean; onClick: () => void; children: ReactNode }) {
	return (
		<button type="button" className="tests-chip" aria-pressed={on} onClick={onClick}>
			{children}
		</button>
	);
}

export function State({ standing, at }: { standing: Standing; at?: string }) {
	const when = shortWhen(at);
	return (
		<span className="tests-state" role="status">
			<MarkIcon mark={standing.mark} />
			{standing.label}
			{when && (
				<time className="tests-note" dateTime={at}>
					{when.day}, {when.time}
				</time>
			)}
		</span>
	);
}

export function DetailHead({
	title,
	under,
	standing,
	meta,
	aside
}: {
	title: ReactNode;
	under?: string;
	standing: Standing;
	meta: (string | undefined)[];
	aside?: ReactNode;
}) {
	return (
		<div className="tests-detail-head">
			<div>
				<h3>{title}</h3>
				{under && <code>{under}</code>}
				<span className="tests-state">
					<MarkIcon mark={standing.mark} />
					{standing.label}
					<span className="tests-note">{meta.filter(Boolean).join(' · ')}</span>
				</span>
			</div>
			{aside && <div className="tests-aside">{aside}</div>}
		</div>
	);
}

export function whenText(at: string | undefined): string | undefined {
	const when = shortWhen(at);
	return when && `${when.day}, ${when.time}`;
}

export const runMeta = (run: TestRunRecord | undefined): (string | undefined)[] =>
	run
		? [
				whenText(run.startedAt),
				formatDuration(run.startedAt, run.finishedAt),
				run.exitCode === undefined || run.exitCode === null ? undefined : `exit ${run.exitCode}`,
				run.author
			]
		: [];

/** The runs, newest first. The newest hands the choice back to "the latest", so the next one shows itself. */
export function Strip({
	runs,
	picked,
	more = 0,
	markOf,
	onPick
}: {
	runs: readonly TestRunRecord[];
	picked: string | undefined;
	/** Older runs that were not read. */
	more?: number;
	markOf: (run: TestRunRecord) => Mark;
	onPick: (run: string | undefined) => void;
}) {
	if (runs.length === 0) {
		return null;
	}
	return (
		<div className="tests-history">
			<span className="tests-note">Run history</span>
			<div className="tests-strip" role="group" aria-label="Run history">
				{runs.map((run, index) => {
					const when = shortWhen(run.startedAt);
					const mark = markOf(run);
					return (
						<button
							key={run.id}
							type="button"
							className="tests-run"
							aria-pressed={run.id === picked}
							aria-label={`${when ? `${when.day} ${when.time}` : run.id}, ${mark === 'none' ? 'no verdict' : mark}`}
							onClick={() => onPick(index === 0 ? undefined : run.id)}
						>
							<MarkIcon mark={mark} />
							<span>
								<span>{when?.day ?? run.id}</span>
								<span className="tests-run-time">{when?.time}</span>
							</span>
						</button>
					);
				})}
				{more > 0 && <span className="tests-note">{more} earlier</span>}
			</div>
		</div>
	);
}

export function Failure({
	message,
	source,
	onOpen
}: {
	message: string;
	source?: string;
	onOpen?: () => void;
}) {
	return (
		<div className="tests-failure">
			<pre>{message}</pre>
			{source && onOpen && <Link onClick={onOpen}>{source}</Link>}
		</div>
	);
}

export function Warnings({ run }: { run: TestRunRecord }) {
	return run.warnings && run.warnings.length > 0 ? (
		<ul className="test-run-warnings">
			{run.warnings.map((warning, index) => (
				<li key={index}>⚠ {warning}</li>
			))}
		</ul>
	) : null;
}

export function Output({
	run,
	output
}: {
	run: TestRunRecord;
	output: { text: string; truncated: boolean } | undefined;
}) {
	if (!run.hasOutput) {
		return null;
	}
	return (
		<pre className="tests-output">
			{run.command && <span className="tests-command">$ {run.command}</span>}
			{output === undefined
				? 'Reading the output…'
				: `${output.truncated || run.outputTruncated ? '… ' : ''}${output.text.trim() === '' ? '(no output)' : output.text}`}
		</pre>
	);
}

const MARK_PATH: Record<Mark, string> = {
	passed: 'M14.2 8A6.2 6.2 0 1 1 1.8 8a6.2 6.2 0 0 1 12.4 0M5.2 8.2l2 2 3.6-4.2',
	failed: 'M14.2 8A6.2 6.2 0 1 1 1.8 8a6.2 6.2 0 0 1 12.4 0M5.8 5.8l4.4 4.4M10.2 5.8l-4.4 4.4',
	running: 'M8 1.8a6.2 6.2 0 1 1-6.2 6.2',
	none: 'M14.2 8A6.2 6.2 0 1 1 1.8 8a6.2 6.2 0 0 1 12.4 0M5.2 8h5.6'
};

export function MarkIcon({ mark }: { mark: Mark }) {
	return (
		<svg
			className={`tests-mark is-${mark}`}
			width="14"
			height="14"
			viewBox="0 0 16 16"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.6"
			role="img"
			aria-label={mark === 'none' ? 'no verdict' : mark}
		>
			<path d={MARK_PATH[mark]} />
		</svg>
	);
}

function Chevron({ down = false }: { down?: boolean }) {
	return (
		<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6">
			<path d={down ? 'M3.5 6l4.5 4.5L12.5 6' : 'M6 3.5l4.5 4.5L6 12.5'} />
		</svg>
	);
}
