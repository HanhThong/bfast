// What a security review found, as types, a forgiving reader and the one line
// that goes into a ticket's history.
//
// Node-free and `vscode`-free, because the review tab bundles it — the
// `scanReport.ts` rule. The shape read here is `result.json`, which upstream's
// `gate.cjs` writes; docs/audit/skill.md lists the fields BFAST relies on.

/** One per row of the outcome table in docs/audit/review.md. */
export type ReviewOutcome =
	| 'passed'
	| 'blocked'
	| 'incomplete'
	| 'nothing'
	| 'not-completed'
	| 'not-configured'
	| 'script-failed'
	| 'agent-failed'
	| 'timeout'
	| 'cancelled';

/** The outcomes that are a verdict, and so the only ones a ticket's history gets. */
export function isVerdict(outcome: ReviewOutcome): boolean {
	return outcome === 'passed' || outcome === 'blocked' || outcome === 'incomplete';
}

/** `waiting` is a review whose agent has no slot yet. */
export type ReviewStep = 'building' | 'waiting' | 'reviewing' | 'checking' | 'deciding';

/** Where the base came from, so the tab can say so. */
export type BaseRule = 'environment' | 'settings' | 'checked-out' | 'remote' | 'uncommitted';

/** What `run.json` says about a finished run. */
export interface ReviewRecord {
	outcome: ReviewOutcome;
	/** Absent for a review of the workspace. */
	ticketId?: string;
	/** ISO 8601. */
	finishedAt: string;
	/** The folder the findings' paths are relative to, on this machine. */
	checkout: string;
	head: string;
	dirty: boolean;
	base: string;
	baseRule: BaseRule;
	/** Changed lines nobody read, BFAST's own files left out. */
	missing: MissingLines[];
	threatModel?: string;
	/** Provider, model, turns and cost, as the history entry has them. */
	details: string;
	/** Commit of the skill whose rules were applied. */
	skill: string;
}

/** What a review would read, for the setup screen. */
export interface ReviewPreview {
	/** The branch of the checkout; empty when none is checked out. */
	branch: string;
	/** Files whose change would be read. None means there is nothing to review. */
	files: number;
	base: string;
	baseRule: BaseRule;
	threatModel?: string;
	/** What would not fit. */
	missing: MissingLines[];
}

export const SEVERITIES = ['critical', 'high', 'medium', 'low'] as const;
export type Severity = (typeof SEVERITIES)[number];

export interface ReviewCheck {
	verdict: string;
	severity?: string;
	reason?: string;
	evidence?: string;
}

export interface ReviewFinding {
	title: string;
	severity: Severity;
	confidence: string;
	/** `introduced`, `reopened` or `exposed`. */
	change: string;
	category: string;
	cwe?: string;
	/** Relative to the checkout, and written by a model: never open it unchecked. */
	file: string;
	line: number;
	attacker: string;
	path: string;
	missingControl: string;
	impact: string;
	fix: string;
	/** `ok`, or why the place does not exist. */
	location: string;
	blocking: boolean;
	notBlockingBecause: string[];
	check?: ReviewCheck;
}

/** Changed lines the packet had no room for, so nobody read them. */
export interface MissingLines {
	path: string;
	lines: number;
}

export interface ReviewReport {
	findings: ReviewFinding[];
	/** Low-severity findings the reviewer was unsure of. */
	hidden: ReviewFinding[];
	threatModelUpdates: string[];
	notes: string;
	/** Why the second check gave no answer, when it ran and did not. */
	secondCheckError?: string;
}

/**
 * Reads `result.json`. Never throws: a field that is missing or not its type
 * falls back, and a finding with no title is dropped, since there would be
 * nothing to show for it.
 */
export function parseReviewReport(text: string): ReviewReport {
	let source: Record<string, unknown> = {};
	try {
		source = record(JSON.parse(text));
	} catch {
		// Left empty: the gate's exit code is the verdict, and this only details it.
	}
	const secondCheck = record(record(source.summary).second_check);
	const error = str(secondCheck.error);
	return {
		findings: findings(source.findings),
		hidden: findings(source.hidden),
		threatModelUpdates: strings(source.threat_model_updates),
		notes: str(source.notes),
		...(error ? { secondCheckError: error } : {})
	};
}

function findings(raw: unknown): ReviewFinding[] {
	if (!Array.isArray(raw)) {
		return [];
	}
	return raw.map(finding).filter((entry): entry is ReviewFinding => entry !== undefined);
}

function finding(raw: unknown): ReviewFinding | undefined {
	const source = record(raw);
	const title = str(source.title).trim();
	if (title.length === 0) {
		return undefined;
	}
	const check = record(source.check);
	const cwe = str(source.cwe);
	return {
		title,
		severity: SEVERITIES.includes(source.severity as Severity)
			? (source.severity as Severity)
			: 'low',
		confidence: str(source.confidence),
		change: str(source.change),
		category: str(source.category),
		...(cwe ? { cwe } : {}),
		file: str(source.file),
		line: typeof source.line === 'number' && source.line > 0 ? Math.floor(source.line) : 1,
		attacker: str(source.attacker),
		path: str(source.path),
		missingControl: str(source.missing_control),
		impact: str(source.impact),
		fix: str(source.fix),
		location: str(source.location),
		blocking: source.blocking === true,
		notBlockingBecause: strings(source.not_blocking_because),
		...(str(check.verdict)
			? {
					check: {
						verdict: str(check.verdict),
						...(str(check.severity) ? { severity: str(check.severity) } : {}),
						...(str(check.reason) ? { reason: str(check.reason) } : {}),
						...(str(check.evidence) ? { evidence: str(check.evidence) } : {})
					}
				}
			: {})
	};
}

/** `meta.json`, for what BFAST needs of it: the lines left out, and the agent's budget. */
export interface PacketMeta {
	missing: MissingLines[];
	/** Tool calls the packet's instructions allow. */
	budget?: number;
	threatModel?: string;
	/** Reviewed files, for the setup and report screens. */
	files: number;
}

export function parsePacketMeta(text: string): PacketMeta {
	let source: Record<string, unknown> = {};
	try {
		source = record(JSON.parse(text));
	} catch {
		// The gate reads the same file and refuses what it cannot parse.
	}
	const files = Array.isArray(source.files) ? source.files.map(record) : [];
	const threatModel = str(record(source.threat_model).path);
	return {
		missing: files.flatMap((file) =>
			typeof file.missing_lines === 'number' && file.missing_lines > 0
				? [{ path: str(file.path), lines: file.missing_lines }]
				: []
		),
		...(typeof source.budget === 'number' && source.budget > 0 ? { budget: source.budget } : {}),
		...(threatModel ? { threatModel } : {}),
		files: files.filter((file) => file.role === 'review').length
	};
}

export interface ReviewedChange {
	/** Full commit id of the checkout's HEAD. */
	head: string;
	/** Whether uncommitted work was part of it. */
	dirty: boolean;
	/** The ref it was compared with, as a person would write it. */
	base: string;
}

/**
 * The comment of a `security-reviewed` entry.
 *
 * **Counts, never findings.** `history.md` is committed, and a title, a category
 * or a file name would publish an unfixed vulnerability for as long as git keeps
 * history. A test holds that.
 */
export function reviewHistoryLine(
	outcome: ReviewOutcome,
	report: ReviewReport,
	change: ReviewedChange,
	missing: readonly MissingLines[],
	details: string
): string {
	const lines = missing.reduce((sum, file) => sum + file.lines, 0);
	const parts = [
		`Security review: **${headline(outcome, report)}**${severityCounts(report)}.`,
		`Reviewed \`${change.head.slice(0, 7)}\`${change.dirty ? ' and uncommitted changes' : ''} against \`${change.base}\`.`,
		...(lines > 0
			? [`${count(lines, 'changed line')} in ${count(missing.length, 'file')} did not fit and ${lines === 1 ? 'was' : 'were'} not reviewed.`]
			: []),
		'Details are kept on the machine that ran it.',
		`(${details})`
	];
	return parts.join(' ');
}

function headline(outcome: ReviewOutcome, report: ReviewReport): string {
	const blocking = report.findings.filter((entry) => entry.blocking).length;
	if (outcome === 'blocked') {
		return count(blocking, 'blocking finding');
	}
	const verdict = report.findings.length > 0 ? 'no blocking findings' : 'no findings';
	return outcome === 'incomplete' ? `incomplete, ${verdict}` : verdict;
}

function severityCounts(report: ReviewReport): string {
	const counts = countBySeverity(report);
	return counts === '' ? '' : ` — ${counts}`;
}

/** `1 high, 2 medium`, or nothing when nothing was found. */
export function countBySeverity(report: ReviewReport): string {
	return SEVERITIES.map((severity) => ({
		severity,
		n: report.findings.filter((entry) => entry.severity === severity).length
	}))
		.filter(({ n }) => n > 0)
		.map(({ severity, n }) => `${n} ${severity}`)
		.join(', ');
}

export function count(n: number, noun: string): string {
	return `${n} ${noun}${n === 1 ? '' : 's'}`;
}

function record(value: unknown): Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};
}

function str(value: unknown): string {
	return typeof value === 'string' ? value : '';
}

function strings(value: unknown): string[] {
	return Array.isArray(value)
		? value.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0)
		: [];
}
