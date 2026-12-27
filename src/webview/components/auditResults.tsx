// The audit tab once the agent is done: the findings, BFAST's own replay of
// them, and one finding's runs over time.

import { useState } from 'react';
import {
	checkedFindings,
	lastReplay,
	type AuditFinding,
	type ReplayRecord,
	type Verdict
} from '../../audit/auditRun';
import {
	auditHeadline,
	byReplay,
	coverageText,
	profileText,
	replayedText,
	replayText,
	severityText,
	verdictText
} from '../../audit/auditText';
import type { Attack } from '../../audit/sandbox/journal';
import { Activity, Button, Header, type ScreenOf, type Send, type Texts } from './auditApp';
import { Chip, Coverage, exitText, Output, PickRow, ScriptLinks, ScriptText, took } from './auditRunning';
import { CheckIcon, InfoIcon, WarningIcon } from './icons';
import { relativeTime } from './labels';
import { Facts, Link, Notice, Prose, Severity, Steps } from './securityParts';

const VERDICTS: Verdict[] = ['confirmed', 'needs_validation', 'rejected'];

interface Props {
	screen: ScreenOf<'results'>;
	activity: readonly string[];
	texts: Texts;
	send: Send;
}

export function AuditResults(props: Props) {
	const { screen, send } = props;
	const { record, files, status, replays, replaying } = screen;
	const [skipped, setSkipped] = useState(false);
	/** The finding whose runs are on screen, in place of the list. */
	const [runsOf, setRunsOf] = useState<string>();
	const [showCoverage, setShowCoverage] = useState(false);
	const findings = checkedFindings(files);
	const reproducing = replaying && !replaying.afterAudit ? replaying.fingerprints : undefined;
	const one = findings.find(
		(finding) => finding.fingerprint === (runsOf ?? (reproducing?.length === 1 ? reproducing[0] : undefined))
	);

	if (replaying?.afterAudit && !skipped) {
		return <Replay {...props} onSkip={() => setSkipped(true)} />;
	}
	if (one) {
		return <Runs {...props} finding={one} onBack={() => setRunsOf(undefined)} />;
	}

	const { tone, headline, detail } = auditHeadline(record, files, status, replays);
	return (
		<>
			<Header
				sub={[
					record.label,
					record.branch,
					profileText(record.profile).label,
					`commit ${record.head.slice(0, 7)}${record.dirty ? ' and uncommitted changes' : ''}`,
					record.endedAt && `finished ${relativeTime(record.endedAt)}`
				]
					.filter(Boolean)
					.join(' · ')}
			>
				{files.hasReport && (
					<Button onClick={() => send({ type: 'auditOpenReport' })}>Open report</Button>
				)}
				<Button onClick={() => send({ type: 'auditNew' })}>New audit</Button>
			</Header>
			<Notice tone={tone}>
				<strong>{headline}.</strong> {detail} {files.ledgerCheck?.ok && coverageText(record, files)}{' '}
				{!record.sandbox && status === 'complete' && 'There was no sandbox, so nothing could be confirmed. '}
				{files.ledgerCheck?.ok && (
					<Link onClick={() => setShowCoverage(!showCoverage)}>
						{showCoverage ? 'Hide coverage' : 'Show coverage'}
					</Link>
				)}
			</Notice>
			{screen.trouble && (
				<Notice tone="attention">
					<strong>{screen.trouble.headline}.</strong> {screen.trouble.detail}{' '}
					<Link onClick={() => send({ type: 'auditEnd' })}>End audit</Link>
				</Notice>
			)}
			{replaying && (
				<Notice tone="quiet">
					BFAST is running {replaying.fingerprints.length} kept{' '}
					{replaying.fingerprints.length === 1 ? 'attack' : 'attacks'} again.{' '}
					<Link onClick={() => send({ type: 'auditSkipReplay' })}>Stop</Link>
				</Notice>
			)}
			{showCoverage && <Coverage units={files.units ?? []} attacks={screen.attacks} />}
			{findings.length > 0 ? (
				<Findings {...props} findings={findings} onRuns={setRunsOf} />
			) : (
				(status === 'unchecked' || status === 'incomplete' || status === 'ended') && (
					<div>
						<Button onClick={() => send({ type: 'auditOpenFolder' })}>Open folder</Button>
					</div>
				)
			)}
		</>
	);
}

function Findings({
	screen,
	texts,
	send,
	findings,
	onRuns
}: Props & { findings: AuditFinding[]; onRuns: (fingerprint: string) => void }) {
	const of = (verdict: Verdict): AuditFinding[] => {
		const found = findings.filter((finding) => finding.verdict === verdict);
		return verdict === 'confirmed' ? byReplay(found, screen.replays) : found;
	};
	const [chosen, setVerdict] = useState<Verdict>();
	const [picked, setPicked] = useState<string>();
	const verdict = chosen ?? VERDICTS.find((entry) => of(entry).length > 0) ?? 'confirmed';
	const shown = of(verdict);
	const finding = shown.find((entry) => entry.fingerprint === picked) ?? shown[0];
	return (
		<div className="tests-box">
			<div className="tests-list">
				<div className="tests-tools tests-chips">
					{VERDICTS.map((entry) => (
						<Chip key={entry} on={entry === verdict} onClick={() => setVerdict(entry)}>
							{verdictText(entry)} {of(entry).length}
						</Chip>
					))}
				</div>
				<ul className="tests-rows tests-scroll">
					{shown.map((entry) => {
						const last = lastReplay(screen.replays, entry.fingerprint);
						return (
							<PickRow
								key={entry.fingerprint}
								picked={entry === finding}
								onPick={() => setPicked(entry.fingerprint)}
								mark={<HowBad finding={entry} short />}
								label={entry.title}
								note={last ? replayText(last).label : ''}
							/>
						);
					})}
				</ul>
				{shown.length === 0 && <p className="tests-note tests-detail">None.</p>}
			</div>
			<div className="tests-detail">
				{finding && (
					<Finding
						key={finding.fingerprint}
						finding={finding}
						screen={screen}
						texts={texts}
						send={send}
						onRuns={() => onRuns(finding.fingerprint)}
					/>
				)}
			</div>
		</div>
	);
}

/** The severity, or what it would be. Drawn apart, so that a guess is never taken for a result. */
function HowBad({ finding, short }: { finding: AuditFinding; short?: boolean }) {
	const text = severityText(finding);
	return text ? (
		<Severity level={text.level} guess={text.guess}>
			{short ? text.short : text.label}
		</Severity>
	) : null;
}

/** What can be done about a finding, the same wherever one is shown. */
function Actions({
	finding,
	agent,
	send,
	primary
}: {
	finding: AuditFinding;
	agent: string;
	send: Send;
	primary?: boolean;
}) {
	const { fingerprint } = finding;
	return (
		<>
			<div className="generate-actions">
				<Button
					kind={primary ? 'primary' : 'secondary'}
					onClick={() => send({ type: 'auditFix', fingerprint })}
				>
					Fix with {agent}
				</Button>
				<Button onClick={() => send({ type: 'auditCreateTicket', fingerprint })}>Create ticket…</Button>
			</div>
			{finding.verdict !== 'confirmed' && (
				<p className="tests-note">
					Not proven yet, so {agent} is asked to settle first whether it is real, and to change nothing if it
					is not.
				</p>
			)}
		</>
	);
}

const PLACE: Record<string, string> = {
	entrypoint: 'Enters at',
	propagation: 'Passes',
	sink: 'Reaches'
};

function Finding({
	finding,
	screen,
	texts,
	send,
	onRuns
}: {
	finding: AuditFinding;
	screen: ScreenOf<'results'>;
	texts: Texts;
	send: Send;
	onRuns: () => void;
}) {
	const [side, setSide] = useState<'output' | 'script'>('output');
	const { fingerprint } = finding;
	const confirmed = finding.verdict === 'confirmed';
	const attack = screen.attacks.find((entry) => entry.fingerprint === fingerprint)?.shown;
	const runs = screen.replays.filter((replay) => replay.fingerprint === fingerprint);
	const last = runs.at(-1);
	return (
		<>
			<p className="review-finding-meta">
				<HowBad finding={finding} />
				<span>
					{[
						verdictText(finding.verdict),
						finding.confidence && `${finding.confidence} confidence`,
						last && `${replayText(last).label} ${relativeTime(last.at)}`
					]
						.filter(Boolean)
						.join(' · ')}
				</span>
			</p>
			<h3 className="review-finding-title">
				<Prose text={finding.title} />
			</h3>
			<Paragraph text={finding.description} />
			{last && last.answer !== 'shown' && (
				<Notice tone={replayText(last).tone}>
					<strong>{replayText(last).label}.</strong> {replayText(last).detail}
				</Notice>
			)}
			{finding.reason && <Block title="Why it was rejected" lines={[finding.reason]} />}
			{finding.cause && <Block title="Cause" lines={[finding.cause]} />}
			{finding.trace.length > 0 && (
				<>
					<h4 className="audit-heading">Path through the code</h4>
					<Facts
						rows={finding.trace.map((place, index) => [
							// Its key too, and a path can pass several places.
							`${PLACE[place.kind] ?? 'At'}${finding.trace.length > 3 ? ` (${index + 1})` : ''}`,
							<Link
								mono
								onClick={() => send({ type: 'auditOpenPlace', file: place.file, line: place.line })}
							>
								{place.file}:{place.line}
							</Link>,
							place.description
						])}
					/>
				</>
			)}
			{finding.blockers.length > 0 && <Block title="What stopped the proof" lines={finding.blockers} />}
			{finding.plan.length > 0 && <Block title="How to settle it" lines={finding.plan} />}
			{finding.verdict !== 'rejected' && (
				<>
					<h4 className="audit-heading">How to reproduce it</h4>
					{!confirmed && (
						<Paragraph
							text={
								attack
									? 'This attack worked in the audit. By itself it does not prove the finding: see what stopped the proof.'
									: 'No attack showed it in the audit, so there is nothing to run again.'
							}
						/>
					)}
					<Paragraph text={finding.attacker} />
					{finding.steps.length > 0 && (
						<ol className="review-list">
							{finding.steps.map((step, index) => (
								<li key={index}>
									<Prose text={step} />
								</li>
							))}
						</ol>
					)}
					<Paragraph text={finding.observed} />
					{attack ? (
						<>
							<div className="tests-detail-head">
								<span className="tests-scope">
									<button type="button" aria-pressed={side === 'output'} onClick={() => setSide('output')}>
										Output
									</button>
									<button type="button" aria-pressed={side === 'script'} onClick={() => setSide('script')}>
										Script
									</button>
								</span>
								<ScriptLinks n={attack.n} send={send} />
							</div>
							{side === 'output' ? (
								<Output of={{ kind: 'command', n: attack.n }} texts={texts} send={send} untitled />
							) : (
								<ScriptText n={attack.n} texts={texts} send={send} />
							)}
							<div className="generate-actions">
								<Button
									disabled={screen.cannotReproduce !== undefined}
									title={screen.cannotReproduce}
									onClick={() => {
										send({ type: 'auditReproduce', fingerprint });
										onRuns();
									}}
								>
									Reproduce
								</Button>
								{runs.length > 0 && <Link onClick={onRuns}>Runs ({runs.length})</Link>}
								<span className="generate-status">
									{screen.cannotReproduce ??
										`Runs the script on ${replayedText(screen.record)}, in a new sealed copy.`}
								</span>
							</div>
						</>
					) : (
						confirmed && <p className="generate-status">{replayText(last).detail}</p>
					)}
				</>
			)}
			{finding.fix && <Block title="Fix" lines={[finding.fix]} />}
			{finding.verdict !== 'rejected' && (
				<Actions finding={finding} agent={screen.agent} send={send} primary />
			)}
		</>
	);
}

function Paragraph({ text }: { text: string }) {
	return text ? (
		<p className="review-text">
			<Prose text={text} />
		</p>
	) : null;
}

function Block({ title, lines }: { title: string; lines: string[] }) {
	return (
		<>
			<h4 className="audit-heading">{title}</h4>
			{lines.map((text, index) => (
				<Paragraph key={index} text={text} />
			))}
		</>
	);
}

/** The replay after an audit: the last proof, before the results. */
function Replay({ screen, activity, texts, send, onSkip }: Props & { onSkip: () => void }) {
	const { replaying, record, replays, files } = screen;
	const findings = checkedFindings(files).filter((entry) =>
		replaying?.fingerprints.includes(entry.fingerprint)
	);
	return (
		<>
			<Header sub={`${record.label} · ${record.agent} is done`}>
				<Button onClick={onSkip}>Show results</Button>
			</Header>
			<Notice tone="quiet">
				<strong>BFAST runs every confirmed attack again, itself.</strong> It costs no tokens.
			</Notice>
			<div className="generate-columns">
				<div className="generate-main">
					<section className="generate-section">
						<Steps steps={replaying?.steps ?? []} />
						<div className="generate-actions">
							<Button kind="danger" onClick={() => send({ type: 'auditSkipReplay' })}>
								Skip the rest
							</Button>
						</div>
					</section>
					<section className="generate-section">
						<ul className="tests-rows">
							{findings.map((finding) => {
								const now = replaying?.running === finding.fingerprint;
								const last = lastReplay(replays, finding.fingerprint);
								return (
									<li key={finding.fingerprint} className="audit-replay">
										{now ? (
											<span className="audit-mark review-ring is-now" />
										) : (
											<ReplayMark replay={last} />
										)}
										<span className="tests-label">{finding.title}</span>
										<span className="tests-row-note">
											{now ? 'running' : last ? replayText(last).label : 'waiting'}
										</span>
									</li>
								);
							})}
						</ul>
					</section>
				</div>
				<div className="generate-side">
					{replaying?.command ? (
						<section className="generate-section">
							<Output of={{ kind: 'live' }} live texts={texts} send={send} />
						</section>
					) : (
						<Activity lines={activity} />
					)}
				</div>
			</div>
		</>
	);
}

function ReplayMark({ replay }: { replay?: ReplayRecord }) {
	const tone = replay ? replayText(replay).tone : 'quiet';
	return (
		<span
			className={`audit-mark ${replay?.answer === 'shown' ? 'is-shown' : tone === 'ok' ? 'is-ok' : tone === 'attention' ? 'is-broke' : ''}`}
		>
			{!replay ? '–' : tone === 'ok' ? <CheckIcon /> : tone === 'attention' ? <WarningIcon /> : <InfoIcon />}
		</span>
	);
}

/** One finding over time: whether its attack still works on today's code. */
function Runs({
	screen,
	activity,
	texts,
	send,
	finding,
	onBack
}: Props & { finding: AuditFinding; onBack: () => void }) {
	const { record, replaying, replays, attacks } = screen;
	const runs = replays.filter((replay) => replay.fingerprint === finding.fingerprint);
	const [picked, setPicked] = useState<string>();
	const run = runs.find((entry) => entry.at === picked) ?? runs.at(-1);
	const attack: Attack['shown'] = attacks.find(
		(entry) => entry.fingerprint === finding.fingerprint
	)?.shown;
	const text = replayText(run);
	const commit = (entry: ReplayRecord): string => (entry.dirty ? 'not committed' : entry.head.slice(0, 7));
	return (
		<>
			<Header sub={`Reproduce a finding from ${record.label}, commit ${record.head.slice(0, 7)}`}>
				<Button disabled={replaying !== undefined} onClick={onBack}>
					Back to results
				</Button>
			</Header>
			<div className="review-finding">
				<div>
					<HowBad finding={finding} />
				</div>
				<h2 className="review-finding-title">
					<Prose text={finding.title} />
				</h2>
			</div>
			{runs.length > 0 && (
				<div className="tests-history">
					<h4 className="audit-heading">Runs</h4>
					<div className="tests-strip">
						{runs.map((entry) => (
							<button
								key={entry.at}
								type="button"
								className="tests-run"
								aria-pressed={!replaying && entry === run}
								onClick={() => setPicked(entry.at)}
							>
								<ReplayMark replay={entry} />
								<span>
									{replayText(entry).label}
									<span className="tests-run-time">
										{relativeTime(entry.at)} · {commit(entry)}
									</span>
								</span>
							</button>
						))}
					</div>
				</div>
			)}
			{replaying ? (
				<div className="generate-columns">
					<div className="generate-main">
						<section className="generate-section">
							<Steps steps={replaying.steps} />
							<div>
								<Button kind="danger" onClick={() => send({ type: 'auditSkipReplay' })}>
									Stop
								</Button>
							</div>
						</section>
					</div>
					<div className="generate-side">
						{replaying.command ? (
							<section className="generate-section">
								<Output of={{ kind: 'live' }} live texts={texts} send={send} />
							</section>
						) : (
							<Activity lines={activity} />
						)}
					</div>
				</div>
			) : (
				<>
					{run && (
						<Notice tone={text.tone}>
							<strong>{text.label}.</strong> {text.detail}
						</Notice>
					)}
					{run?.log && (
						<section className="generate-section">
							<div className="tests-detail-head">
								<h3>What it printed</h3>
								<span className="tests-note">
									{[exitText(run), took(run)].filter(Boolean).join(' · ')}
								</span>
							</div>
							<Output
								of={{ kind: 'replay', fingerprint: finding.fingerprint, at: run.at }}
								texts={texts}
								send={send}
								untitled
							/>
						</section>
					)}
					<div className="generate-actions">
						<Button
							kind="primary"
							disabled={screen.cannotReproduce !== undefined}
							title={screen.cannotReproduce}
							onClick={() => {
								setPicked(undefined);
								send({ type: 'auditReproduce', fingerprint: finding.fingerprint });
							}}
						>
							Run again
						</Button>
						<span className="generate-status">
							Uses {replayedText(record)}, in a new sealed copy. It costs no tokens.
						</span>
					</div>
					<Actions finding={finding} agent={screen.agent} send={send} />
				</>
			)}
			{attack && (
				<section className="generate-section">
					<div className="tests-detail-head">
						<h3>Script</h3>
						<ScriptLinks n={attack.n} send={send} />
					</div>
					<ScriptText n={attack.n} texts={texts} send={send} />
					<p className="generate-status">
						To run it yourself, set <code>TARGET</code> to the app’s address. An agent wrote it, so read it
						first: against your own environment it changes your own data.
					</p>
				</section>
			)}
		</>
	);
}
