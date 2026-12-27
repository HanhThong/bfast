// What the security review's tab and the security audit's are both made of.
//
// Every word of a finding was written by a model that read untrusted code. It is
// rendered as text: the only markup read is a pair of backticks.

import { useEffect, useState, type ReactNode } from 'react';
import { AUDIT_SKILLS, skillLink, type AuditSkillId } from '../../audit/auditSkills';
import type { ReviewTone } from '../../audit/reviewText';
import { CheckIcon, CrossIcon, InfoIcon, WarningIcon } from './icons';

/** Seconds since `from`, or since it was first shown. */
export function useSeconds(from?: string): number {
	const [seconds, setSeconds] = useState(0);
	useEffect(() => {
		const start = from ? Date.parse(from) : Date.now();
		const tick = (): void => setSeconds(Math.max(0, Math.round((Date.now() - start) / 1000)));
		tick();
		const timer = setInterval(tick, 1000);
		return () => clearInterval(timer);
	}, [from]);
	return seconds;
}

export function Elapsed({ from }: { from?: string }) {
	const seconds = useSeconds(from);
	const minutes = Math.floor(seconds / 60);
	return (
		<span className="generate-status">
			{minutes > 0 ? `${minutes} min ` : ''}
			{seconds % 60} s
		</span>
	);
}

export type Fact = [label: string, value: ReactNode, sub?: string];

export function Facts({ rows }: { rows: Fact[] }) {
	return (
		<dl className="review-facts">
			{rows.map(([label, value, sub]) => (
				<div className="review-fact" key={label}>
					<dt>{label}</dt>
					<dd>
						{value}
						{sub && <span className="review-sub">{sub}</span>}
					</dd>
				</div>
			))}
		</dl>
	);
}

export function Notice({ tone, children }: { tone: ReviewTone; children: ReactNode }) {
	const Icon = { ok: CheckIcon, attention: WarningIcon, failed: CrossIcon, quiet: InfoIcon }[tone];
	return (
		<div className={`review-notice tone-${tone}`}>
			<Icon />
			<div>{children}</div>
		</div>
	);
}

/** Beside the name of a review and of an audit, on every screen of theirs. */
export function ExperimentalTitle({ children }: { children: ReactNode }) {
	return (
		<span className="experimental-title">
			<span>{children}</span>
			<span
				className="experimental"
				title="New and still being tested. Check each finding yourself before you act on it."
			>
				Experimental
			</span>
		</span>
	);
}

export interface UsedSkill {
	id: AuditSkillId;
	commit: string;
}

/** Whose method was followed, under the title of every screen but the one where it is chosen. */
export function SkillCredit({ id, commit }: UsedSkill) {
	const { url, version } = skillLink(id, commit);
	return (
		<p className="generate-subtitle">
			Uses <a href={url}>{AUDIT_SKILLS[id].name}</a> by {AUDIT_SKILLS[id].author}
			{version && `, version ${version}`}
		</p>
	);
}

/** What to know before one is started. Red, so that nobody passes over it. */
export function ExperimentalNotice({ children }: { children: ReactNode }) {
	return (
		<div className="review-notice is-experimental">
			<WarningIcon />
			<div>{children}</div>
		</div>
	);
}

/** `guess` draws it apart: how bad it would be, of something nobody has proven. */
export function Severity({
	level,
	guess,
	children
}: {
	level?: string;
	guess?: boolean;
	children?: ReactNode;
}) {
	return (
		<span
			className={`review-severity${level ? ` severity-${level}` : ''}${guess ? ' is-guess' : ''}`}
		>
			{children ?? level}
		</span>
	);
}

export function Link({
	onClick,
	mono,
	children
}: {
	onClick: () => void;
	mono?: boolean;
	children: ReactNode;
}) {
	return (
		<button type="button" className={`review-link${mono ? ' is-mono' : ''}`} onClick={onClick}>
			{children}
		</button>
	);
}

/** Text whose only markup is `code`. */
export function Prose({ text }: { text: string }) {
	return (
		<>
			{text
				.split(/`([^`\n]+)`/)
				.map((part, index) => (index % 2 === 1 ? <code key={index}>{part}</code> : part))}
		</>
	);
}

export function capital(text: string): string {
	return text.charAt(0).toUpperCase() + text.slice(1);
}

export interface StepView {
	title: string;
	about: string;
	state: 'done' | 'now' | 'todo';
}

export function Steps({ steps }: { steps: readonly StepView[] }) {
	return (
		<ol className="review-steps">
			{steps.map(({ title, about, state }) => (
				<li
					key={title}
					className={`review-step ${state === 'todo' ? '' : `is-${state}`}`}
					aria-current={state === 'now' ? 'step' : undefined}
				>
					<span className="review-step-mark">
						{state === 'done' ? <CheckIcon /> : <span className="review-ring" />}
					</span>
					<span>
						<span className="review-step-title">{title}</span>
						{about && <span className="review-sub">{about}</span>}
					</span>
				</li>
			))}
		</ol>
	);
}
