// The words a Security Audit is told in, shared by its tab and its sidebar rows
// so the two cannot disagree. Node-free: the tab bundles it.
//
// Three things are never drawn as a pass, and a test holds each: results that
// could not be checked, an attack that could not be run, and one nobody ran.

import { DEFAULT_AUDIT_MODE, type AuditMode, type AuditProfile } from '../settings/auditSettings';
import {
	checkedFindings,
	coverage,
	lastReplay,
	type AuditFiles,
	type AuditFinding,
	type AuditRecord,
	type AuditSeverity,
	type AuditStatus,
	type ReplayRecord,
	type Verdict
} from './auditRun';
import type { Attack, AttackState } from './sandbox/journal';
import { count } from './reviewReport';
import type { ReviewTone } from './reviewText';

export function profileText(profile: AuditProfile): { label: string; about: string } {
	switch (profile) {
		case 'quick':
			return { label: 'Quick', about: 'One pass, one check for gaps, one verifier for each candidate.' };
		case 'standard':
			return { label: 'Standard', about: 'More passes, until a check finds no gap.' };
		case 'deep':
			return {
				label: 'Deep',
				about: 'Smaller parts, and separate agents to validate and to verify.'
			};
	}
}

/** The two modes, and for each what it protects and what not: a user picks by that. */
export function modeText(mode: AuditMode): { label: string; about: string } {
	switch (mode) {
		case 'local-docker':
			return {
				label: 'Local Docker',
				about: 'The app is attacked in a sealed copy on this machine. The agents run with your permissions.'
			};
		case 'isolated-vm':
			return {
				label: 'Isolated VM',
				about: 'The app and the agents both run in a separate virtual machine. It can reach only Claude.'
			};
	}
}

/**
 * What to be sure of before an audit, on the setup screen: only what an agent
 * with the user's permissions could harm, so nothing for an Isolated VM. What is
 * true of every session with a coding agent is in the user docs' *Check this
 * first* and not here.
 */
export function checkBefore(mode: AuditMode, agent: string, unasked = false): string | undefined {
	if (mode !== 'local-docker') {
		return undefined;
	}
	const check = 'Before you click Prepare, make sure that nothing important depends on this machine';
	return unasked
		? // A notice of its own says that it may not ask.
			`${check} and that your work is committed and pushed.`
		: `${check}, that your work is committed and pushed, and that ${agent} asks you before it runs a command.`;
}

/** `app-service · story/ST-1 · Quick · up to 40 agents`. */
export function setupText(record: AuditRecord): string {
	return [
		record.label,
		...(record.branch ? [record.branch] : []),
		profileText(record.profile).label,
		...(record.mode === DEFAULT_AUDIT_MODE ? [] : [modeText(record.mode).label]),
		`up to ${record.maxAgents} agents`
	].join(' · ');
}

/** What came of cutting an agent off from Claude. */
export type CutOff = { done: true } | { done: false; why: string };

/** What a program said, with something to follow it. */
export const asSentence = (said: string): string => said.trim().replace(/([^.!?…])$/, '$1.');

/** Over the limit in Local Docker only the user can stop it, and in a machine BFAST can. */
export function overLimitText(
	record: AuditRecord,
	agents: number,
	cutOff: CutOff | undefined
): { headline: string; detail: string } {
	return {
		headline: `${count(agents, 'agent')} started, and the limit is ${record.maxAgents}`,
		detail: cutOff
			? cutOff.done
				? 'BFAST has cut it off from Claude, so it uses nothing more. End the audit: what it wrote is kept.'
				: `BFAST could not cut it off from Claude, so it still uses your API key. ${asSentence(cutOff.why)} BFAST keeps trying. End the audit to stop it.`
			: record.mode === 'isolated-vm'
				? 'It is held back from starting more. BFAST cuts it off from Claude if it goes on all the same.'
				: `BFAST cannot stop ${record.agent}. Stop it there if you do not want to pay for more.`
	};
}

/** What **Reproduce** copies. */
export function replayedText(record: AuditRecord): string {
	return record.ref ? `the last commit of ${record.branch}` : 'the code as it is now';
}

/** What the audit looked at, which its results never leave out. */
export function coverageText(record: AuditRecord, files: AuditFiles): string {
	const units = coverage(files.units ?? []);
	const pass = record.profile === 'quick' ? ', one pass' : '';
	const parts = `${units.done} of ${count(units.total, 'unit')}${pass}`;
	return record.scopes.length > 0
		? `Covers ${record.scopes.join(', ')} only: ${parts}. The rest of the repository was not looked at.`
		: `Covers the repository: ${parts}.${units.done < units.total ? ' What it did not reach is under Coverage.' : ''}`;
}

export interface ReplayText {
	tone: ReviewTone;
	label: string;
	detail: string;
}

/** An answer in words. The same answer reads differently on code that has changed since. */
export function replayText(replay: ReplayRecord | undefined): ReplayText {
	if (!replay || replay.answer === 'not-replayed') {
		return {
			tone: 'quiet',
			label: 'Not replayed',
			detail: replay?.message ?? 'BFAST has not run this attack itself.'
		};
	}
	const { answer, sameCode } = replay;
	switch (answer) {
		case 'shown':
			return sameCode
				? { tone: 'attention', label: 'Reproduced', detail: 'BFAST ran the attack itself, and it worked.' }
				: { tone: 'attention', label: 'Still shows', detail: 'The attack still works on the changed code.' };
		case 'not-shown':
			return sameCode
				? {
						tone: 'attention',
						label: 'Did not reproduce',
						detail:
							'It showed itself during the audit, and not when BFAST ran it again, alone, on a fresh copy. It may depend on timing, or be wrong.'
					}
				: {
						tone: 'ok',
						label: 'No longer shows',
						detail:
							'This attack does not work any more. Another way to the same defect may still be open.'
					};
		case 'broke':
			return {
				tone: 'attention',
				label: sameCode ? 'Could not be replayed' : 'Could not be run',
				detail: `${replay.message ?? 'The script stopped before it had an answer.'} This says nothing about the defect.`
			};
		case 'no-attack':
			return {
				tone: 'quiet',
				label: 'No attack was kept',
				detail: 'Only the agent’s own words say how to reproduce it.'
			};
	}
}

export function attackText(state: AttackState): string {
	switch (state) {
		case 'running':
			return 'Running';
		case 'shown':
			return 'Defect shown';
		case 'not-shown':
			return 'Not shown';
		case 'broke':
			return 'Script broke';
		case 'stopped':
			return 'Stopped';
	}
}

export function verdictText(verdict: Verdict): string {
	switch (verdict) {
		case 'confirmed':
			return 'Confirmed';
		case 'needs_validation':
			return 'Needs validation';
		case 'rejected':
			return 'Rejected';
	}
}

export interface SeverityText {
	/** Absent when nobody has said how bad it would be. */
	level?: AuditSeverity;
	/** Whether it is a guess about something nobody has proven. */
	guess: boolean;
	/** For a row. */
	short: string;
	label: string;
}

/** How bad a finding is, or would be. An unproven one never reads like a proven one. */
export function severityText(
	finding: Pick<AuditFinding, 'verdict' | 'severity' | 'ifProven'>
): SeverityText | undefined {
	const { verdict, severity, ifProven } = finding;
	switch (verdict) {
		case 'confirmed':
			return severity && { level: severity, guess: false, short: severity, label: severity };
		case 'needs_validation':
			return ifProven
				? { level: ifProven, guess: true, short: `${ifProven}?`, label: `${ifProven} if proven` }
				: { guess: true, short: 'unproven', label: 'unproven' };
		case 'rejected':
			return undefined;
	}
}

export interface AuditHeadline {
	tone: ReviewTone;
	headline: string;
	detail?: string;
}

/** The first line over the results, or over an ending without any. */
export function auditHeadline(
	record: AuditRecord,
	files: AuditFiles,
	status: AuditStatus,
	replays: readonly ReplayRecord[]
): AuditHeadline {
	const findings = checkedFindings(files);
	const confirmed = findings.filter((finding) => finding.verdict === 'confirmed');
	const open = findings.filter((finding) => finding.verdict === 'needs_validation');
	switch (status) {
		case 'complete':
			if (confirmed.length + open.length === 0) {
				return {
					tone: 'ok',
					headline: 'No findings in what was covered',
					detail: 'This does not prove the code is safe.'
				};
			}
			return {
				tone: 'attention',
				headline: confirmedText(confirmed.map((finding) => finding.fingerprint), replays, open.length)
			};
		case 'incomplete':
			return {
				tone: 'attention',
				headline: 'The audit is incomplete',
				detail: `${files.metadata?.incompleteReason ? `${readable(files.metadata.incompleteReason)}. ` : ''}${
					files.findingsCheck?.ok
						? `${count(confirmed.length, 'finding')} confirmed before it stopped.`
						: 'No findings could be read.'
				}`
			};
		case 'unchecked':
			return {
				tone: 'failed',
				headline: 'The results could not be checked',
				detail: `${uncheckedReason(files)} Nothing is shown as a finding, because the file cannot be trusted.`
			};
		case 'ended':
			return {
				tone: 'quiet',
				headline: 'You ended this audit',
				detail: 'The agent had not finished, so there are no results.'
			};
		case 'quiet':
			return {
				tone: 'quiet',
				headline: 'No activity',
				detail: 'The agent may be waiting for your answer, or working on something long. BFAST cannot tell which.'
			};
		case 'preparing':
			return { tone: 'quiet', headline: 'Not started' };
		case 'waiting':
			return { tone: 'quiet', headline: `Waiting for ${record.agent}` };
		case 'running':
			return { tone: 'quiet', headline: 'Running' };
	}
}

function confirmedText(
	fingerprints: string[],
	replays: readonly ReplayRecord[],
	open: number
): string {
	const reproduced = fingerprints.filter(
		(fingerprint) =>
			replays.some((entry) => entry.fingerprint === fingerprint && entry.sameCode && entry.answer === 'shown')
	).length;
	return [
		`${fingerprints.length} confirmed`,
		...(reproduced > 0 ? [`${reproduced} reproduced`] : []),
		...(open > 0 ? [`${open} to validate`] : [])
	].join(' · ');
}

export function uncheckedReason(files: AuditFiles): string {
	const failed = [files.findingsCheck, files.ledgerCheck].find((check) => check && !check.ok);
	return failed && !failed.ok
		? sentence(failed.message)
		: 'The agent said it was done, and a file it must write is missing.';
}

/** A sidebar row's description. */
export function auditRowText(
	record: AuditRecord,
	files: AuditFiles,
	status: AuditStatus,
	replays: readonly ReplayRecord[],
	attacks: readonly Attack[]
): { text: string; tone: ReviewTone } {
	const { tone, headline } = auditHeadline(record, files, status, replays);
	switch (status) {
		case 'complete':
			return { tone, text: headline.startsWith('No findings') ? 'no findings' : headline };
		case 'incomplete':
			return { tone, text: 'incomplete' };
		case 'unchecked':
			return { tone, text: 'could not be checked' };
		case 'ended':
			return { tone, text: 'ended' };
		case 'quiet':
			return { tone, text: 'no activity' };
		case 'preparing':
			return { tone, text: 'preparing' };
		case 'waiting':
			return { tone, text: `press Enter in ${record.agent}` };
		case 'running': {
			const shown = attacks.filter((attack) => attack.shown).length;
			const units = coverage(files.units ?? []);
			return {
				tone,
				text:
					attacks.length > 0
						? `attacking · ${attacks.length} tried, ${shown} shown`
						: units.total > 0
							? `${units.done} of ${count(units.total, 'unit')}`
							: 'running'
			};
		}
	}
}

/** Confirmed findings, those that did not reproduce last. */
export function byReplay<T extends { fingerprint: string }>(
	findings: readonly T[],
	replays: readonly ReplayRecord[]
): T[] {
	const doubtful = (finding: T): number => {
		const last = lastReplay(replays, finding.fingerprint);
		return last?.sameCode && last.answer === 'not-shown' ? 1 : 0;
	};
	return [...findings].sort((a, b) => doubtful(a) - doubtful(b));
}

/** `validation_budget_exhausted` is upstream's code for a reason, not a sentence. */
function readable(reason: string): string {
	const text = /^[a-z0-9_]+$/.test(reason) ? reason.replace(/_/g, ' ') : reason.replace(/\.$/, '');
	return text.charAt(0).toUpperCase() + text.slice(1);
}

function sentence(text: string): string {
	return /[.!?]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`;
}
