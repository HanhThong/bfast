// The audit tab while the coding agent works: the phase it seems to be in, the
// attacks, what was looked at, and every command.

import { useEffect, useState, type ReactNode } from 'react';
import { AUDIT_PHASES, auditPhase, coverage, type AuditUnit } from '../../audit/auditRun';
import { attackText, auditHeadline, profileText } from '../../audit/auditText';
import type { AgentActivity, AgentLine, AuditOutputOf } from '../../audit/auditView';
import {
	attackResult,
	type Attack,
	type AttackState,
	type JournalCommand
} from '../../audit/sandbox/journal';
import { Button, Header, type ScreenOf, type Send, type Texts } from './auditApp';
import { CheckIcon, CrossIcon, InfoIcon, WarningIcon } from './icons';
import { relativeTime } from './labels';
import { Elapsed, Link, Notice, useSeconds } from './securityParts';

type Tab = 'activity' | 'attacks' | 'coverage' | 'log';

export function AuditRunning({
	screen,
	texts,
	send
}: {
	screen: ScreenOf<'running'>;
	texts: Texts;
	send: Send;
}) {
	const { record, files, attacks, commands, status, activity } = screen;
	const [picked, setTab] = useState<Tab>();
	const tab = picked ?? (activity ? 'activity' : record.sandbox ? 'attacks' : 'coverage');
	const units = coverage(files.units ?? []);
	const running = attacks.filter((attack) => attack.state === 'running').length;
	const headline = auditHeadline(record, files, status, []);
	const tabs: [Tab, string, string][] = [
		...((activity ? [['activity', 'Activity', activity.working > 0 ? `${activity.working} at work` : '']] : []) as [
			Tab,
			string,
			string
		][]),
		...((record.sandbox
			? [['attacks', 'Attacks', running > 0 ? `${running} running` : String(attacks.length)]]
			: []) as [Tab, string, string][]),
		['coverage', 'Coverage', units.total > 0 ? `${units.done} of ${units.total}` : ''],
		...((record.sandbox ? [['log', 'Sandbox log', String(commands.at(-1)?.n ?? 0)]] : []) as [
			Tab,
			string,
			string
		][])
	];
	return (
		<>
			<Header
				sub={`${record.label} · ${profileText(record.profile).label} · started ${relativeTime(record.createdAt)} by ${record.agent}`}
			>
				{record.mode === 'isolated-vm' && (
					<Button onClick={() => send({ type: 'auditOpenAgent' })}>Open {record.agent}</Button>
				)}
				<Button kind="danger" onClick={() => send({ type: 'auditEnd' })}>
					End audit
				</Button>
			</Header>
			{(status === 'quiet' || status === 'unchecked') && (
				<Notice tone={headline.tone}>
					<strong>
						{status === 'quiet' && files.lastWrite
							? `No activity since ${relativeTime(new Date(files.lastWrite).toISOString())}`
							: headline.headline}
						.
					</strong>{' '}
					{status === 'unchecked'
						? `${record.agent} says it is done. ${headline.detail} Tell it to fix the file, or end the audit.`
						: headline.detail}
				</Notice>
			)}
			{screen.overLimit && (
				<Notice tone="failed">
					<strong>{screen.overLimit.headline}.</strong> {screen.overLimit.detail}
				</Notice>
			)}
			{screen.trouble && (
				<Notice tone="attention">
					<strong>{screen.trouble.headline}.</strong> {screen.trouble.detail}
				</Notice>
			)}
			{screen.broke >= 3 && (
				<Notice tone="attention">
					<strong>The last {screen.broke} attacks broke.</strong> The app in the sandbox may have gone
					down. Ask {record.agent} to restart it.
				</Notice>
			)}
			<Progress screen={screen} />
			{activity && <Now activity={activity} agent={record.agent} />}
			<div className="tests-places" role="tablist">
				{tabs.map(([key, label, note]) => (
					<button
						key={key}
						type="button"
						role="tab"
						className="tests-place"
						aria-selected={tab === key}
						onClick={() => setTab(key)}
					>
						{label} <span className="tests-row-note">{note}</span>
					</button>
				))}
			</div>
			{tab === 'activity' && activity && <ActivityLog activity={activity} agent={record.agent} />}
			{tab === 'attacks' && <Attacks attacks={attacks} texts={texts} send={send} />}
			{tab === 'coverage' && <Coverage units={files.units ?? []} attacks={attacks} />}
			{tab === 'log' && <Log commands={commands} texts={texts} send={send} />}
			{tab === 'attacks' && (
				<p className="generate-status">
					An attack that shows a defect is not a finding yet. A second agent checks it, then BFAST runs it
					again itself.
				</p>
			)}
		</>
	);
}

function Progress({ screen }: { screen: ScreenOf<'running'> }) {
	const { record, files, attacks } = screen;
	const phase = auditPhase(files);
	const units = coverage(files.units ?? []);
	const about = (index: number): string =>
		index + 1 < phase
			? 'Done'
			: index + 1 === phase && phase === 2
				? `${units.done} of ${units.total} looked at`
				: '';
	const counters: [ReactNode, string][] = [
		...((record.sandbox
			? [
					[attacks.length, 'attacks tried'],
					[attacks.filter((attack) => attack.shown).length, 'showed a defect']
				]
			: []) as [ReactNode, string][]),
		[`${files.agents} / ${record.maxAgents}`, 'agents started'],
		[<Elapsed key="time" from={record.handedOverAt ?? record.createdAt} />, 'so far']
	];
	return (
		<section className="generate-section">
			<ol className="audit-phases">
				{AUDIT_PHASES.map((title, index) => (
					<li
						key={title}
						className={index + 1 < phase ? 'is-done' : index + 1 === phase ? 'is-now' : ''}
						aria-current={index + 1 === phase ? 'step' : undefined}
					>
						{index + 1} · {title}
						<span className="review-sub">{about(index)}</span>
					</li>
				))}
			</ol>
			{!files.metadata && (
				<p className="generate-status">
					Getting ready: {record.agent} reads the method and counts the work, then asks you how many agents it
					may start. The six phases begin after your answer.
				</p>
			)}
			<div className="audit-counters">
				{counters.map(([value, label]) => (
					<div key={label}>
						<span className="audit-counter">{value}</span>
						<span className="review-sub">{label}</span>
					</div>
				))}
				<span className="audit-sealed">
					{record.sandbox ? (
						<>
							<CheckIcon /> {record.mode === 'isolated-vm' ? 'Isolated VM' : 'Sandbox sealed'}
						</>
					) : (
						'No sandbox: the agents only read'
					)}
				</span>
			</div>
		</section>
	);
}

/** Longer than this without an answer, a step may be waiting for the user's permission. */
const LONG_SECONDS = 45;

/** The one line that says it has not hung, and what to do when it has stopped. */
function Now({ activity, agent }: { activity: AgentActivity; agent: string }) {
	const { now, asks, lastAt } = activity;
	const seconds = useSeconds(now?.at ?? lastAt);
	if (asks) {
		return (
			<Notice tone="attention">
				<strong>{agent} has stopped and may be waiting for you.</strong> Answer there, not here. It last said:
				<span className="audit-asks">{asks}</span>
			</Notice>
		);
	}
	return (
		<div className="audit-now" role="status">
			<span className="audit-mark review-ring" />
			<span className="audit-now-text">
				{now ? [now.agent || agent, now.text].join(' · ') : 'Thinking'}
				{now && seconds > LONG_SECONDS && (
					<span className="review-sub">
						This takes a while. If {agent} is asking for permission, answer there.
					</span>
				)}
			</span>
			<Elapsed from={now?.at ?? lastAt} />
		</div>
	);
}

/** The choice that is no agent's name: the coding agent's own is empty. */
const ALL = '*';

/** Every step, as it happens. It follows the newest until the user scrolls up. */
function ActivityLog({ activity, agent }: { activity: AgentActivity; agent: string }) {
	const [only, setOnly] = useState<string>();
	const [box, setBox] = useState<HTMLDivElement | null>(null);
	const [follow, setFollow] = useState(true);
	const names = [...new Set(activity.lines.map((line) => line.agent))];
	const lines = activity.lines.filter((line) => only === undefined || line.agent === only);
	useEffect(() => {
		if (follow) {
			box?.scrollTo({ top: box.scrollHeight });
		}
	}, [box, follow, lines.length, lines.at(-1)?.at, only]);
	return (
		<section className="generate-section">
			{names.length > 1 && (
				<select
					className="settings-input"
					aria-label="Whose steps to show"
					value={only ?? ALL}
					onChange={(event) => setOnly(event.target.value === ALL ? undefined : event.target.value)}
				>
					<option value={ALL}>Everyone</option>
					{names.map((name) => (
						<option key={name} value={name}>
							{name || agent}
						</option>
					))}
				</select>
			)}
			<div
				className="generate-log audit-activity"
				ref={setBox}
				onScroll={({ currentTarget: { scrollHeight, scrollTop, clientHeight } }) =>
					setFollow(scrollHeight - scrollTop - clientHeight < 24)
				}
			>
				{lines.length === 0 ? (
					<p className="generate-idle">Its first step shows here.</p>
				) : (
					lines.map((line, index) => <Step key={`${line.at} ${index}`} line={line} agent={agent} />)
				)}
			</div>
		</section>
	);
}

function Step({ line, agent }: { line: AgentLine; agent: string }) {
	const at = new Date(line.at);
	return (
		<div className={`audit-step is-${line.kind}`}>
			<time dateTime={line.at}>
				{Number.isNaN(at.getTime()) ? '' : at.toLocaleTimeString([], { hourCycle: 'h23' })}
			</time>
			<span className="audit-step-agent" title={line.agent || agent}>
				{line.agent || agent}
			</span>
			<span>
				{line.kind === 'starts' && 'Starts '}
				{line.text}
			</span>
		</div>
	);
}

const STATES: AttackState[] = ['running', 'shown', 'not-shown', 'broke', 'stopped'];

export function AttackMark({ state }: { state: AttackState }) {
	switch (state) {
		case 'running':
			return <span className="audit-mark review-ring is-now" />;
		case 'shown':
			return (
				<span className="audit-mark is-shown">
					<WarningIcon />
				</span>
			);
		case 'broke':
			return (
				<span className="audit-mark is-broke">
					<InfoIcon />
				</span>
			);
		case 'not-shown':
			return <span className="audit-mark">–</span>;
		case 'stopped':
			return (
				<span className="audit-mark">
					<CrossIcon />
				</span>
			);
	}
}

function Attacks({ attacks, texts, send }: { attacks: Attack[]; texts: Texts; send: Send }) {
	const [filter, setFilter] = useState<AttackState>();
	const [picked, setPicked] = useState<string>();
	const of = (state: AttackState): number => attacks.filter((entry) => entry.state === state).length;
	const shown = attacks.filter((attack) => !filter || attack.state === filter);
	const attack = shown.find((entry) => entry.fingerprint === picked) ?? shown[0];
	if (attacks.length === 0) {
		return <p className="tests-empty">No attack yet. The agents read the code first.</p>;
	}
	return (
		<div className="tests-box">
			<div className="tests-list">
				<div className="tests-tools tests-chips">
					<Chip on={!filter} onClick={() => setFilter(undefined)}>
						All {attacks.length}
					</Chip>
					{STATES.filter((state) => of(state) > 0).map((state) => (
						<Chip key={state} on={filter === state} onClick={() => setFilter(state)}>
							{attackText(state)} {of(state)}
						</Chip>
					))}
				</div>
				<ul className="tests-rows tests-scroll">
					{shown.map((entry) => (
						<PickRow
							key={entry.fingerprint}
							picked={entry === attack}
							onPick={() => setPicked(entry.fingerprint)}
							mark={<AttackMark state={entry.state} />}
							label={entry.title}
							note={entry.state === 'running' ? 'now' : took(entry.last)}
						/>
					))}
				</ul>
			</div>
			<div className="tests-detail">
				{attack && (
					<>
						<h3 className="review-finding-title">{attack.title}</h3>
						<p className="tests-note">
							{[
								attackText(attack.state),
								attack.agent,
								took(attack.last),
								attack.tries > 1 && `${attack.tries} tries`
							]
								.filter(Boolean)
								.join(' · ')}
						</p>
						<Output
							of={{ kind: 'command', n: attack.last.n }}
							live={attack.state === 'running'}
							note={exitText(attack.last)}
							texts={texts}
							send={send}
						/>
						<Script command={attack.last} texts={texts} send={send} />
					</>
				)}
			</div>
		</div>
	);
}

export function Chip({ on, onClick, children }: { on: boolean; onClick: () => void; children: ReactNode }) {
	return (
		<button type="button" className="tests-chip" aria-pressed={on} onClick={onClick}>
			{children}
		</button>
	);
}

export function PickRow({
	picked,
	onPick,
	mark,
	label,
	note,
	mono
}: {
	picked: boolean;
	onPick: () => void;
	mark: ReactNode;
	label: ReactNode;
	note?: ReactNode;
	mono?: boolean;
}) {
	return (
		<li className="tests-line">
			<button
				type="button"
				className={`tests-row${mono ? ' is-mono' : ''}`}
				aria-current={picked}
				onClick={onPick}
			>
				{mark}
				<span className="tests-label">{label}</span>
				<span className="tests-row-note">{note}</span>
			</button>
		</li>
	);
}

/** What a command printed, asked for when it is looked at, and again each second while it runs. */
export function Output({
	of,
	live,
	note,
	texts,
	send,
	untitled
}: {
	of: AuditOutputOf;
	live?: boolean;
	note?: string;
	texts: Texts;
	send: Send;
	untitled?: boolean;
}) {
	const key = JSON.stringify(of);
	useEffect(() => {
		const ask = (): void => send({ type: 'auditOutput', of });
		ask();
		if (!live) {
			return undefined;
		}
		const timer = setInterval(ask, 1000);
		return () => clearInterval(timer);
	}, [key, live]);
	const text = texts[key];
	return (
		<>
			{!untitled && (
				<div className="tests-detail-head">
					<h3>Output</h3>
					<span className="tests-note">{note}</span>
				</div>
			)}
			<pre className="tests-output">
				{text === undefined ? 'Reading…' : text.trim() || (live ? 'Nothing yet.' : 'It printed nothing.')}
			</pre>
		</>
	);
}

export function ScriptLinks({ n, send }: { n: number; send: Send }) {
	return (
		<span className="tests-links">
			<Link onClick={() => send({ type: 'auditScript', n, as: 'copy' })}>Copy script</Link>
			<Link onClick={() => send({ type: 'auditScript', n, as: 'open' })}>Open script</Link>
		</span>
	);
}

export function ScriptText({ n, texts, send }: { n: number; texts: Texts; send: Send }) {
	useEffect(() => {
		send({ type: 'auditScript', n, as: 'text' });
	}, [n, send]);
	return <pre className="tests-output">{texts[`script ${n}`] ?? 'Reading…'}</pre>;
}

function Script({ command, texts, send }: { command: JournalCommand; texts: Texts; send: Send }) {
	if (!command.script) {
		return null;
	}
	return (
		<>
			<div className="tests-detail-head">
				<h3>Script</h3>
				<ScriptLinks n={command.n} send={send} />
			</div>
			<ScriptText n={command.n} texts={texts} send={send} />
		</>
	);
}

const UNIT_STATUS: Record<string, [label: string, tone: string]> = {
	planned: ['Not started', ''],
	in_progress: ['In progress', 'is-now'],
	covered: ['Looked at', 'is-done'],
	candidate: ['Looked at', 'is-done'],
	blocked: ['Could not be looked at', 'is-missed'],
	deferred: ['Left for want of agents', 'is-missed'],
	out_of_scope: ['Out of scope', '']
};

/** Rows shown before **Show all**. */
const FIRST_UNITS = 12;

export function Coverage({ units, attacks }: { units: readonly AuditUnit[]; attacks: readonly Attack[] }) {
	const [all, setAll] = useState(false);
	const sums = coverage(units);
	const inScope = units.filter((unit) => unit.status !== 'out_of_scope');
	if (inScope.length === 0) {
		return <p className="tests-empty">No list yet. The agent writes one after it has surveyed the code.</p>;
	}
	const order = ['in_progress', 'blocked', 'deferred', 'candidate', 'covered', 'planned'];
	const sorted = [...inScope].sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status));
	const parts: [number, string, string][] = [
		[sums.done, 'looked at', 'is-done'],
		[sums.open, 'in progress', 'is-now'],
		[sums.missed, 'not reached', 'is-missed'],
		[sums.planned, 'not started', '']
	];
	const attacksOn = (unit: AuditUnit): string => {
		const on = attacks.filter((attack) => unit.fingerprints.includes(attack.fingerprint));
		const shown = on.filter((attack) => attack.shown).length;
		return on.length === 0 ? '' : `${on.length}${shown > 0 ? `, ${shown} shown` : ''}`;
	};
	return (
		<section className="generate-section">
			<div className="audit-bar" aria-hidden="true">
				{parts
					.filter(([n]) => n > 0)
					.map(([n, label, tone]) => (
						<span key={label} className={tone} style={{ flexGrow: n }} />
					))}
			</div>
			<ul className="audit-legend">
				{parts
					.filter(([n]) => n > 0)
					.map(([n, label, tone]) => (
						<li key={label}>
							<span className={`audit-swatch ${tone}`} /> {n} {label}
						</li>
					))}
			</ul>
			<div className="audit-table">
				<table>
					<thead>
						<tr>
							{['Part of the app', 'Looking for', 'Attacks', 'Status'].map((title) => (
								<th key={title} scope="col">
									{title}
								</th>
							))}
						</tr>
					</thead>
					<tbody>
						{(all ? sorted : sorted.slice(0, FIRST_UNITS)).map((unit) => {
							const [label, tone] = UNIT_STATUS[unit.status] ?? [unit.status, ''];
							return (
								<tr key={unit.id}>
									<td>{unit.surface}</td>
									<td>{unit.attackClass}</td>
									<td>{attacksOn(unit)}</td>
									<td className={tone}>{label}</td>
								</tr>
							);
						})}
					</tbody>
				</table>
			</div>
			{!all && sorted.length > FIRST_UNITS && (
				<div>
					<Link onClick={() => setAll(true)}>Show all {sorted.length}</Link>
				</div>
			)}
		</section>
	);
}

function Log({ commands, texts, send }: { commands: JournalCommand[]; texts: Texts; send: Send }) {
	const [find, setFind] = useState('');
	const [picked, setPicked] = useState<number>();
	const wanted = find.trim().toLowerCase();
	const shown = [...commands]
		.reverse()
		.filter((command) => !wanted || `${line(command)} ${command.agent}`.toLowerCase().includes(wanted));
	const command = shown.find((entry) => entry.n === picked) ?? shown[0];
	return (
		<div className="tests-box">
			<div className="tests-list">
				<div className="tests-tools">
					<input
						className="settings-input tests-find"
						aria-label="Find a command or an agent"
						placeholder="Find a command or an agent"
						value={find}
						onChange={(event) => setFind(event.target.value)}
					/>
					<Link onClick={() => send({ type: 'auditOpenFolder' })}>Open folder</Link>
				</div>
				<ul className="tests-rows tests-scroll">
					{shown.map((entry) => (
						<PickRow
							key={entry.n}
							mono
							picked={entry === command}
							onPick={() => setPicked(entry.n)}
							mark={<span className="tests-row-note">{clock(entry.at)}</span>}
							label={line(entry)}
							note={entry.ended ? `${entry.code ?? '?'} · ${took(entry)}` : 'running'}
						/>
					))}
				</ul>
			</div>
			<div className="tests-detail">
				{command ? (
					<>
						<h3 className="review-finding-title">Command {command.n}</h3>
						<p className="tests-note">
							{[
								command.agent,
								command.about,
								clock(command.at),
								command.ended ? `exit ${command.code ?? '?'}` : 'running'
							]
								.filter(Boolean)
								.join(' · ')}
						</p>
						<pre className="tests-output">{line(command)}</pre>
						<Output
							of={{ kind: 'command', n: command.n }}
							live={!command.ended}
							texts={texts}
							send={send}
							untitled
						/>
					</>
				) : (
					<p className="tests-note">
						{commands.length === 0 ? 'Nothing has run in the sandbox yet.' : 'Nothing matches.'}
					</p>
				)}
			</div>
		</div>
	);
}

function line(command: JournalCommand): string {
	return command.kind === 'attack'
		? `attack ${command.fingerprint ?? ''}`
		: `${command.kind} ${command.command ?? ''}`;
}

export function took({ ms }: { ms?: number }): string {
	return ms === undefined ? '' : `${(ms / 1000).toFixed(1)} s`;
}

export function exitText({ ended = true, code }: { ended?: boolean; code?: number }): string {
	if (!ended || code === undefined) {
		return '';
	}
	const result = attackResult(code);
	return `${
		result === 'shown'
			? 'The defect showed itself'
			: result === 'not-shown'
				? 'The app held'
				: 'The script stopped before it had an answer'
	} · exit ${code}`;
}

function clock(iso: string): string {
	const at = new Date(iso);
	return Number.isNaN(at.getTime()) ? '' : at.toLocaleTimeString(undefined, { hour12: false });
}
