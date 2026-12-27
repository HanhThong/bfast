// The words a review's result is told in: the tab's headline for each outcome,
// the sidebar row's, and the log's line for what the agent is doing.
//
// Node-free, because the review tab bundles it. In one module so that the tab
// and the sidebar cannot disagree about one result, and so a test can hold a
// sentence to every row of the outcome table in docs/audit/review.md.

import type { FailOn } from '../settings/auditSettings';
import {
	count,
	countBySeverity,
	type BaseRule,
	type MissingLines,
	type ReviewFinding,
	type ReviewOutcome,
	type ReviewReport
} from './reviewReport';

/** `ok` found nothing to act on, `attention` did, `failed` has no verdict, `quiet` needs nobody. */
export type ReviewTone = 'ok' | 'attention' | 'failed' | 'quiet';

export interface OutcomeText {
	tone: ReviewTone;
	headline: string;
	/** What else to say when the run gave no message of its own. */
	detail?: string;
}

const blockingCount = (report: ReviewReport): number =>
	report.findings.filter((finding) => finding.blocking).length;

/** *Needs attention* rather than the gate's "blocked": nothing is stopped. */
export function outcomeText(outcome: ReviewOutcome, report?: ReviewReport): OutcomeText {
	const all = report?.findings.length ?? 0;
	const blocking = report ? blockingCount(report) : 0;
	switch (outcome) {
		case 'blocked':
			return {
				tone: 'attention',
				headline: `${count(blocking, 'finding')} ${blocking === 1 ? 'needs' : 'need'} attention`,
				...(all > blocking ? { detail: `${all - blocking} more listed below.` } : {})
			};
		case 'passed':
			return all > 0
				? { tone: 'ok', headline: 'No blocking findings', detail: `${all} listed below.` }
				: { tone: 'ok', headline: 'No findings', detail: 'One review does not find everything.' };
		case 'incomplete':
			return {
				tone: 'attention',
				headline: 'Incomplete',
				detail: 'Part of the change did not fit, so this is not a pass.'
			};
		case 'nothing':
			return {
				tone: 'quiet',
				headline: 'Nothing to review',
				detail: 'Only documentation, tests, lockfiles or generated files changed.'
			};
		case 'not-completed':
			return {
				tone: 'failed',
				headline: 'The review did not complete',
				detail: 'The answer could not be read, so there is no result. This is not a pass.'
			};
		case 'not-configured':
			return { tone: 'failed', headline: 'There is nothing to review here yet' };
		case 'script-failed':
			return { tone: 'failed', headline: 'A review script failed' };
		case 'agent-failed':
			return { tone: 'failed', headline: 'The AI assistant failed' };
		case 'timeout':
			return { tone: 'failed', headline: 'The AI assistant went silent' };
		case 'cancelled':
			return { tone: 'quiet', headline: 'Stopped' };
	}
}

/** The description of a review's row in the sidebar. */
export function rowText(outcome: ReviewOutcome, report: ReviewReport): string {
	switch (outcome) {
		case 'blocked': {
			const blocking = blockingCount(report);
			return `${blocking} ${blocking === 1 ? 'needs' : 'need'} attention`;
		}
		case 'passed':
			return 'passed';
		case 'incomplete':
			return 'incomplete';
		default:
			return 'did not complete';
	}
}

/** `Passed · 1 medium`, for the setup screen's last review. */
export function lastReviewText(outcome: ReviewOutcome, report: ReviewReport): string {
	const counts = countBySeverity(report);
	return `${outcomeText(outcome, report).headline}${counts ? ` · ${counts}` : ''}`;
}

export function baseRuleText(rule: BaseRule): string {
	switch (rule) {
		case 'environment':
			return 'The branch this environment was created from.';
		case 'settings':
			return 'The branch the BFAST settings name.';
		case 'checked-out':
			return 'The branch checked out in the workspace. The environment does not say which one it was created from.';
		case 'remote':
			return 'The main branch of the remote, as last fetched.';
		case 'uncommitted':
			return 'Your last commit: only uncommitted changes are reviewed.';
		default:
			return '';
	}
}

export function failOnText(failOn: FailOn): string {
	switch (failOn) {
		case 'critical':
			return 'Critical severity only';
		case 'never':
			return 'Never: everything is only listed';
		case 'low':
			return 'Any severity';
		default:
			return `${failOn === 'high' ? 'High' : 'Medium'} severity and above`;
	}
}

export function missingText(missing: readonly MissingLines[]): string {
	const lines = missing.reduce((sum, file) => sum + file.lines, 0);
	return `${count(lines, 'changed line')} in ${count(missing.length, 'file')} did not fit and ${
		lines === 1 ? 'was' : 'were'
	} not reviewed.`;
}

/** Whether the place a finding names was looked up and is not there. */
export function isNowhere(finding: Pick<ReviewFinding, 'file' | 'location'>): boolean {
	return (
		finding.file === '' ||
		finding.location === 'no-such-file' ||
		finding.location === 'line-out-of-range'
	);
}
