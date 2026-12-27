// The security review tab. docs/audit/review.md §The tab is the spec.
//
// Which screen is up follows from the last thing the host said — a step, a
// report, an ending — because it is the run and not the view that knows whether
// one is still going. The shell is the generate tab's, as the scan tab's is.
//
// Every word of a finding was written by a model that read untrusted code. It is
// rendered as text: the only markup read is a pair of backticks.

import { useEffect, useRef, useState } from 'react';
import type {
	ReviewFinding,
	ReviewOutcome,
	ReviewPreview,
	ReviewReport,
	ReviewStep
} from '../../audit/reviewReport';
import { count } from '../../audit/reviewReport';
import {
	baseRuleText,
	failOnText,
	isNowhere,
	missingText,
	outcomeText
} from '../../audit/reviewText';
import type { HostToReview, ReviewToHost } from '../../shared/protocol';
import { channel, getState, setState } from '../vscodeApi';
import { relativeTime } from './labels';
import {
	capital,
	Elapsed,
	ExperimentalTitle,
	ExperimentalNotice,
	Facts,
	Link,
	Notice,
	Prose,
	Severity,
	SkillCredit,
	Steps,
	type Fact
} from './securityParts';

const { onMessage, postMessage } = channel<ReviewToHost, HostToReview>();

type Message<T extends HostToReview['type']> = Extract<HostToReview, { type: T }>;

type Screen =
	| { kind: 'setup'; preview?: ReviewPreview; error?: string }
	| { kind: 'running'; step: ReviewStep; secondCheck: boolean }
	| ({ kind: 'report' } & Omit<Message<'reviewReport'>, 'type'>)
	| { kind: 'ended'; outcome: ReviewOutcome; message?: string };

/** The most the log holds; the output channel has the rest. */
const MAX_LOG_LINES = 500;

export function ReviewApp() {
	const [context, setContext] = useState<Message<'reviewContext'>>();
	const [screen, setScreen] = useState<Screen>({ kind: 'setup' });
	const [log, setLog] = useState<string[]>([]);
	const [note, setNote] = useState('');

	useEffect(() => {
		const unsubscribe = onMessage((message) => {
			switch (message.type) {
				case 'reviewContext':
					setContext(message);
					setState({ ...getState(), reviewTarget: message.ticketId ?? 'workspace' });
					break;
				case 'reviewPreview':
					setScreen({
						kind: 'setup',
						...(message.preview ? { preview: message.preview } : {}),
						...(message.error ? { error: message.error } : {})
					});
					break;
				case 'reviewStep':
					setNote('');
					setScreen({ kind: 'running', step: message.step, secondCheck: message.secondCheck });
					break;
				case 'reviewLog':
					setLog((lines) => [...lines, message.line].slice(-MAX_LOG_LINES));
					break;
				case 'reviewNote':
					setNote(message.note);
					break;
				case 'reviewReport': {
					const { type: _type, ...result } = message;
					setScreen({ kind: 'report', ...result });
					break;
				}
				case 'reviewEnded':
					setScreen({
						kind: 'ended',
						outcome: message.outcome,
						...(message.message ? { message: message.message } : {})
					});
					break;
			}
		});
		postMessage({ type: 'reviewReady' });
		return unsubscribe;
	}, []);

	if (!context) {
		return <div className="generate empty">Loading…</div>;
	}

	const start = () => {
		// Up before the host has spoken, so Stop is there from the click.
		setLog([]);
		setNote('');
		setScreen({ kind: 'running', step: 'building', secondCheck: false });
		postMessage({ type: 'reviewStart' });
	};
	const verdict = screen.kind === 'report' && screen.record.outcome !== 'not-completed';

	return (
		<div className="generate review">
			<header className="review-header">
				<div className="generate-header">
					<h1 className="generate-title">
						<ExperimentalTitle>Security Review</ExperimentalTitle>
					</h1>
					<p className="generate-subtitle">
						{context.ticketId
							? `${context.ticketId}${context.title ? ` ${context.title}` : ''}`
							: 'Workspace changes'}
						{screen.kind === 'report' && (
							<>
								{' · commit '}
								{screen.record.head.slice(0, 7)}
								{screen.record.dirty ? ' and uncommitted changes' : ''}, against{' '}
								<code>{screen.record.base}</code>
								{' · '}
								{relativeTime(screen.record.finishedAt)}
							</>
						)}
					</p>
					<SkillCredit
						id="cloudflare"
						commit={screen.kind === 'report' ? screen.record.skill : context.skill}
					/>
				</div>
				{verdict && (
					<button
						type="button"
						className="button secondary"
						disabled={!context.available}
						title={context.available ? undefined : context.unavailable}
						onClick={start}
					>
						Review again
					</button>
				)}
			</header>

			{screen.kind === 'setup' && <Setup context={context} screen={screen} onStart={start} />}
			{screen.kind === 'running' && <Running screen={screen} log={log} note={note} />}
			{screen.kind === 'report' &&
				(verdict ? (
					<Report result={screen} />
				) : (
					<Ended
						outcome={screen.record.outcome}
						message={screen.message}
						context={context}
						onStart={start}
					/>
				))}
			{screen.kind === 'ended' && (
				<Ended
					outcome={screen.outcome}
					message={screen.message}
					context={context}
					onStart={start}
				/>
			)}
		</div>
	);
}

function Setup({
	context,
	screen,
	onStart
}: {
	context: Message<'reviewContext'>;
	screen: Extract<Screen, { kind: 'setup' }>;
	onStart: () => void;
}) {
	const { preview, error } = screen;
	const nothing = preview?.files === 0;
	return (
		<div className="generate-columns">
			<div className="generate-main">
				<ExperimentalNotice>
					<strong>Security reviews are experimental.</strong> A finding can be wrong, and a real hole can be
					missed.
				</ExperimentalNotice>
				<section className="generate-section">
					<h2 className="generate-heading">What will be reviewed</h2>
					{error ? (
						<Notice tone="failed">{error}</Notice>
					) : !preview ? (
						<p className="generate-idle">Reading the change…</p>
					) : (
						<Facts
							rows={[
								[
									'Change',
									<>
										{nothing ? 'No application code' : count(preview.files, 'file')}
										{preview.branch && (
											<>
												{' on '}
												<code>{preview.branch}</code>
											</>
										)}
									</>,
									nothing
										? 'Nothing to review: at most documentation, tests, lockfiles or generated files changed.'
										: 'Work you have not committed yet is included.'
								],
								['Compared with', <code>{preview.base}</code>, baseRuleText(preview.baseRule)],
								...(preview.missing.length > 0
									? ([['Too large', missingText(preview.missing)]] as Fact[])
									: []),
								[
									'Needs attention at',
									<>
										{failOnText(context.failOn)}{' '}
										<Link onClick={() => postMessage({ type: 'openReviewSettings' })}>
											Change in settings
										</Link>
									</>
								]
							]}
						/>
					)}
				</section>
				{!context.available && (
					<Notice tone="failed">{context.unavailable ?? 'The AI assistant is not available.'}</Notice>
				)}
				<div className="generate-actions">
					<button
						type="button"
						className="button"
						disabled={!context.available || error !== undefined || nothing}
						onClick={onStart}
					>
						Review
					</button>
					<span className="generate-status">Takes a few minutes.</span>
				</div>
			</div>
			<div className="generate-side">
				{preview && (
					<section className="generate-section">
						<h2 className="generate-heading">Threat model</h2>
						{preview.threatModel ? (
							<p className="review-text">
								<code>{preview.threatModel}</code>, as it is on the base.
							</p>
						) : (
							<Notice tone="quiet">
								None found. The reviewer has to guess who might attack the app, so expect more
								findings that do not matter to you. Add a <code>THREAT-MODEL.md</code> that says who
								can attack it and what must always hold.
							</Notice>
						)}
					</section>
				)}
				{context.last && (
					<section className="generate-section">
						<h2 className="generate-heading">Last review</h2>
						<p className="review-text">
							{context.last.text}
							<span className="review-sub">{relativeTime(context.last.finishedAt)}</span>
						</p>
						<div>
							<Link onClick={() => postMessage({ type: 'openLastReview' })}>Open it</Link>
						</div>
					</section>
				)}
			</div>
		</div>
	);
}

function Running({
	screen,
	log,
	note
}: {
	screen: Extract<Screen, { kind: 'running' }>;
	log: string[];
	note: string;
}) {
	const logRef = useRef<HTMLDivElement>(null);
	useEffect(() => {
		logRef.current?.scrollTo({ top: logRef.current.scrollHeight });
	}, [log]);
	// Kept across steps: a second check also waits for an agent, and is not the first one again.
	const furthest = useRef(0);

	const steps = [
		{ title: 'Collect the change', about: 'What differs from the base, and the rules to read it by.' },
		{ title: 'Read it as an attacker would', about: 'One agent. It can read files and nothing else.' },
		...(screen.secondCheck
			? [{ title: 'Check what needs attention', about: 'A second agent that did not write the findings.' }]
			: []),
		{ title: 'Check the answer', about: 'A script decides what needs attention, never the agent.' }
	];
	const last = steps.length - 1;
	const at =
		screen.step === 'building'
			? 0
			: screen.step === 'reviewing'
				? 1
				: screen.step === 'checking'
					? 2
					: screen.step === 'waiting'
						? Math.max(1, furthest.current)
						: // `deciding` runs before a second check as well as after it.
							screen.secondCheck && furthest.current < 2
							? 2
							: last;
	useEffect(() => {
		furthest.current = Math.max(furthest.current, at);
	}, [at]);

	return (
		<div className="generate-columns">
			<div className="generate-main">
				<section className="generate-section">
					<h2 className="generate-heading">Reviewing</h2>
					<Steps
						steps={steps.map(({ title, about }, index) => ({
							title,
							about:
								index !== at
									? ''
									: screen.step === 'waiting'
										? 'Waiting for a free agent: other AI runs are using them all.'
										: note || about,
							state: index < at ? 'done' : index === at ? 'now' : 'todo'
						}))}
					/>
				</section>
				<div className="generate-actions">
					<button
						type="button"
						className="button danger"
						onClick={() => postMessage({ type: 'reviewCancel' })}
					>
						Stop
					</button>
					<Elapsed />
				</div>
			</div>
			<div className="generate-side">
				<section className="generate-section">
					<h2 className="generate-heading">Activity</h2>
					<div className="generate-log" ref={logRef}>
						{log.length === 0 ? (
							<p className="generate-idle">Every file the agent reads shows here.</p>
						) : (
							log.map((line, index) => (
								<div className="generate-log-line" key={index}>
									{line}
								</div>
							))
						)}
					</div>
				</section>
			</div>
		</div>
	);
}

function Report({ result }: { result: Extract<Screen, { kind: 'report' }> }) {
	const { record, report } = result;
	const text = outcomeText(record.outcome, report);
	const blocking = report.findings.filter((finding) => finding.blocking);
	const others = report.findings.filter((finding) => !finding.blocking);
	return (
		<>
			<Notice tone={text.tone}>
				<strong>{text.headline}.</strong> {text.detail}{' '}
				{!record.threatModel && 'No threat model was found, so the attacker is a guess.'}
			</Notice>
			{record.missing.length > 0 && (
				<Notice tone="attention">
					{missingText(record.missing)}
					<ul className="review-missing">
						{record.missing.map((file) => (
							<li key={file.path}>
								<code>{file.path}</code> {count(file.lines, 'line')}
							</li>
						))}
					</ul>
				</Notice>
			)}
			{report.secondCheckError && (
				<Notice tone="attention">
					The second check did not complete, so every finding stands as first reported:{' '}
					{report.secondCheckError}
				</Notice>
			)}
			{result.recordError && (
				<Notice tone="failed">
					The verdict could not be written onto the ticket: {result.recordError}
				</Notice>
			)}

			{blocking.map((finding, index) => (
				<section className="generate-section" key={index}>
					<Finding finding={finding} />
				</section>
			))}
			<Others title={blocking.length > 0 ? 'Other findings' : 'Findings'} findings={others} />
			<Others title="Low severity, and the reviewer was unsure" findings={report.hidden} />

			{report.threatModelUpdates.length > 0 && (
				<section className="generate-section">
					<h2 className="generate-heading">Suggested for the threat model</h2>
					<ul className="review-list">
						{report.threatModelUpdates.map((update, index) => (
							<li key={index}>
								<Prose text={update} />
							</li>
						))}
					</ul>
				</section>
			)}
			{report.notes && (
				<section className="generate-section">
					<h2 className="generate-heading">Notes from the reviewer</h2>
					<p className="review-text">
						<Prose text={report.notes} />
					</p>
				</section>
			)}
			<p className="generate-status">
				These are claims from reading the code; nothing was run. {record.details && `${record.details}.`}
			</p>
		</>
	);
}

function Others({ title, findings }: { title: string; findings: ReviewFinding[] }) {
	if (findings.length === 0) {
		return null;
	}
	return (
		<section className="generate-section">
			<h2 className="generate-heading">{title}</h2>
			<div>
				{findings.map((finding, index) => (
					<details className="review-other" key={index}>
						<summary>
							<Severity level={finding.severity} />
							<span className="review-other-title">
								<Prose text={finding.title} />
							</span>
							<span className="review-sub">{finding.notBlockingBecause.join('; ')}</span>
						</summary>
						<Finding finding={finding} untitled />
					</details>
				))}
			</div>
		</section>
	);
}

function Finding({ finding, untitled }: { finding: ReviewFinding; untitled?: boolean }) {
	const place = `${finding.file}:${finding.line}`;
	const about = [
		finding.confidence && `${capital(finding.confidence)} confidence`,
		finding.category && capital(finding.category.replace(/[-_]/g, ' ')),
		finding.cwe
	]
		.filter(Boolean)
		.join(' · ');
	const facts: [string, string][] = [
		['Attacker', finding.attacker],
		['Path', finding.path],
		['Missing control', finding.missingControl],
		['Impact', finding.impact],
		['Fix', finding.fix]
	];
	return (
		<div className="review-finding">
			<div className="review-finding-meta">
				{!untitled && <Severity level={finding.severity} />}
				<span>{about}</span>
			</div>
			{!untitled && (
				<h3 className="review-finding-title">
					<Prose text={finding.title} />
				</h3>
			)}
			{isNowhere(finding) ? (
				<p className="review-text">
					{finding.file && <code>{place}</code>}{' '}
					<span className="review-nowhere">
						This place does not exist. The reviewer may have seen something and named the wrong one.
					</span>
				</p>
			) : (
				<div>
					<Link
						mono
						onClick={() =>
							postMessage({ type: 'openFinding', file: finding.file, line: finding.line })
						}
					>
						{place}
					</Link>
				</div>
			)}
			<Facts
				rows={facts
					.filter(([, value]) => value)
					.map(([label, value]) => [label, <Prose text={value} />])}
			/>
			{finding.check && (
				<p className="review-text">
					<strong>Second check: {finding.check.verdict}.</strong>{' '}
					<Prose text={finding.check.reason ?? ''} />
				</p>
			)}
		</div>
	);
}

function Ended({
	outcome,
	message,
	context,
	onStart
}: {
	outcome: ReviewOutcome;
	message?: string;
	context: Message<'reviewContext'>;
	onStart: () => void;
}) {
	const { headline, detail, tone } = outcomeText(outcome);
	return (
		<section className="generate-section">
			<h2 className="generate-heading">{headline}</h2>
			{(message || detail) && (
				<Notice tone={tone}>
					{/* What the script said is the reason, and what it means is ours. */}
					{outcome === 'not-completed' && message ? `${detail} (${message})` : (message ?? detail)}
				</Notice>
			)}
			<div className="generate-actions">
				<button
					type="button"
					className="button"
					disabled={!context.available}
					title={context.available ? undefined : context.unavailable}
					onClick={onStart}
				>
					Review again
				</button>
				{tone === 'failed' && (
					<button
						type="button"
						className="button secondary"
						onClick={() => postMessage({ type: 'showReviewLog' })}
					>
						Show Log
					</button>
				)}
			</div>
		</section>
	);
}
