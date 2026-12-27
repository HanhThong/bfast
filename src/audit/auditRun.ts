// A Security Audit as BFAST knows it: the files the coding agent writes, read
// forgivingly, and what they say about where the audit is.
// docs/audit/full-audit.md §What BFAST reads is the spec.
//
// Node-free, because the audit tab bundles it. Whether a file is *valid* is not
// decided here but by the skill's own validators, which `auditStore.ts` runs.

import {
	DEFAULT_AUDIT_AGENTS,
	DEFAULT_AUDIT_MODE,
	DEFAULT_AUDIT_PROFILE,
	isAgentCount,
	isAuditMode,
	isAuditProfile,
	type AuditMode,
	type AuditProfile
} from '../settings/auditSettings';
import { DEFAULT_AUDIT_SKILL, isAuditSkill, type AuditSkillId } from './auditSkills';

/** What the setup screen asks for. */
export interface AuditSetup {
	/** Whose method the agents follow. */
	skillId: AuditSkillId;
	/** Where it runs: the copy it attacks, and in an Isolated VM the agents too. */
	mode: AuditMode;
	/** The branch to audit, by its full name, when it is not the one that is open here. */
	ref?: string;
	/** Repository-relative folders. None means the whole repository. */
	scopes: string[];
	profile: AuditProfile;
	maxAgents: number;
	sandbox: boolean;
	/** What to do with the symbolic links git tracks. */
	followLinks: boolean;
}

/** BFAST's own note about a run, `audit.json`. The rest of the folder is the agent's. */
export interface AuditRecord extends AuditSetup {
	/** `app-service`, or the repository's name. */
	label: string;
	createdAt: string;
	head: string;
	dirty: boolean;
	/** The name of the branch that was audited. Older audits have none. */
	branch?: string;
	/** The coding agent it was handed to. */
	agent: string;
	/** Commit of the skill it follows. */
	skill: string;
	/** Digest of the code that was copied into the sandbox. */
	source?: string;
	/** The app's address inside the sandbox. */
	entry?: string;
	/** When the request was ready for the agent, which is before the agent was opened. */
	handedOverAt?: string;
	/** Why there is no sandbox, while the user has yet to say whether to go on without. */
	refused?: string;
	/** The VS Code window that looks after it. After a lost connection there are two. */
	window?: string;
	/** Set once BFAST has stopped watching. */
	endedAt?: string;
	/** Whether the user ended it, rather than the agent finishing. */
	endedByUser?: boolean;
	/**
	 * What the skill's validators said of its files when it ended. They compare a
	 * file with the audited code, and later that code has changed or is gone.
	 */
	checks?: KeptChecks;
}

/** By file name. A check counts for the very text it was made of. */
export type KeptChecks = Readonly<Record<string, { sha256: string; message?: string }>>;

export interface AuditMetadata {
	status: string;
	incompleteReason?: string;
}

export interface AuditUnit {
	id: string;
	surface: string;
	attackClass: string;
	status: string;
	fingerprints: string[];
}

export type Verdict = 'confirmed' | 'needs_validation' | 'rejected';

export const AUDIT_SEVERITIES = ['critical', 'high', 'medium', 'low', 'informational'] as const;
export type AuditSeverity = (typeof AUDIT_SEVERITIES)[number];

export interface AuditPlace {
	/** `entrypoint`, `propagation` or `sink`; empty for plain evidence. */
	kind: string;
	/** Written by a model: never open it unchecked. */
	file: string;
	line: number;
	description: string;
}

export interface AuditFinding {
	verdict: Verdict;
	fingerprint: string;
	title: string;
	description: string;
	cause: string;
	trace: AuditPlace[];
	evidence: AuditPlace[];
	/** Confirmed only. */
	severity?: AuditSeverity;
	/** Needs validation only: the agent's guess at the severity it would have. */
	ifProven?: AuditSeverity;
	confidence?: string;
	conditions: string[];
	attacker: string;
	payloads: string[];
	steps: string[];
	observed: string;
	fix: string;
	/** Needs validation only: what stopped the proof, and how to settle it. */
	blockers: string[];
	plan: string[];
	/** Rejected only. */
	reason: string;
}

export type FileCheck = { ok: true } | { ok: false; message: string };

/** What the run's folder holds right now. */
export interface AuditFiles {
	metadata?: AuditMetadata;
	units?: AuditUnit[];
	ledgerCheck?: FileCheck;
	findings?: AuditFinding[];
	findingsCheck?: FileCheck;
	hasReport: boolean;
	/** Whether the agent has the request, when that is known before it writes anything. */
	started?: boolean;
	/** Agents started so far. */
	agents: number;
	/** When anything was last written, epoch milliseconds. */
	lastWrite?: number;
}

/** Quiet for this long is worth saying. Not an error: only the agent knows. */
export const QUIET_MS = 30 * 60_000;

export type AuditStatus =
	/** Not handed over yet. */
	| 'preparing'
	/** Handed over, and nothing written. */
	| 'waiting'
	| 'running'
	| 'quiet'
	| 'complete'
	/** Said to be complete, and its files do not pass their checks. */
	| 'unchecked'
	| 'incomplete'
	/** The user ended it before the agent was done. */
	| 'ended';

export function auditStatus(record: AuditRecord, files: AuditFiles, now: number): AuditStatus {
	switch (files.metadata?.status) {
		case 'complete':
			return files.findingsCheck?.ok && files.ledgerCheck?.ok ? 'complete' : 'unchecked';
		case 'incomplete':
			return 'incomplete';
	}
	if (record.endedAt) {
		return 'ended';
	}
	if (!record.handedOverAt) {
		return 'preparing';
	}
	if (!files.metadata && !files.started) {
		return 'waiting';
	}
	return files.lastWrite !== undefined && now - files.lastWrite > QUIET_MS ? 'quiet' : 'running';
}

/** Whether the agent has said it is done, one way or the other. */
export function isFinished(status: AuditStatus): boolean {
	return status === 'complete' || status === 'incomplete';
}

export const AUDIT_PHASES = [
	'Survey',
	'Hunt',
	'Validate',
	'Write results',
	'Verify',
	'Report'
] as const;

const OPEN_UNIT = new Set(['planned', 'in_progress']);

/** The phase as a number from 1, or 0 before the agent has written anything. An estimate. */
export function auditPhase(files: AuditFiles): number {
	if (!files.metadata) {
		return 0;
	}
	if (files.hasReport) {
		return 6;
	}
	if (files.findings || files.findingsCheck) {
		return files.findingsCheck?.ok ? 5 : 4;
	}
	if (!files.units) {
		return 1;
	}
	return files.units.some((unit) => OPEN_UNIT.has(unit.status)) ? 2 : 3;
}

/** The findings that may be drawn as findings: only from a file that passed its check. */
export function checkedFindings(files: AuditFiles): AuditFinding[] {
	return files.findingsCheck?.ok ? (files.findings ?? []) : [];
}

export interface Coverage {
	/** Units inside the scope. */
	total: number;
	done: number;
	open: number;
	planned: number;
	/** Given up on: blocked, or put off for want of agents. */
	missed: number;
}

export function coverage(units: readonly AuditUnit[]): Coverage {
	const of = (...statuses: string[]): number =>
		units.filter((unit) => statuses.includes(unit.status)).length;
	const done = of('covered', 'candidate');
	const open = of('in_progress');
	const planned = of('planned');
	const missed = of('blocked', 'deferred');
	return { total: done + open + planned + missed, done, open, planned, missed };
}

/** What `replays.jsonl` says about one run of a kept attack by BFAST itself. */
export type ReplayAnswer = 'shown' | 'not-shown' | 'broke' | 'no-attack' | 'not-replayed';

export interface ReplayRecord {
	at: string;
	fingerprint: string;
	answer: ReplayAnswer;
	/** Whether the code was the audited code, byte for byte. */
	sameCode: boolean;
	head: string;
	dirty: boolean;
	/** The output's file, relative to the run's folder. */
	log?: string;
	code?: number;
	ms?: number;
	/** Why there is no answer, when there is none. */
	message?: string;
}

const REPLAY_ANSWERS: readonly ReplayAnswer[] = [
	'shown',
	'not-shown',
	'broke',
	'no-attack',
	'not-replayed'
];

export function parseReplays(text: string): ReplayRecord[] {
	return text.split('\n').flatMap((line) => {
		const raw = parse(line);
		const answer = REPLAY_ANSWERS.find((known) => known === raw.answer);
		const fingerprint = str(raw.fingerprint);
		if (!answer || !fingerprint) {
			return [];
		}
		return [
			{
				at: str(raw.at),
				fingerprint,
				answer,
				sameCode: raw.sameCode === true,
				head: str(raw.head),
				dirty: raw.dirty === true,
				...(str(raw.log) ? { log: str(raw.log) } : {}),
				...(typeof raw.code === 'number' ? { code: raw.code } : {}),
				...(typeof raw.ms === 'number' ? { ms: raw.ms } : {}),
				...(str(raw.message) ? { message: str(raw.message) } : {})
			}
		];
	});
}

export function lastReplay(
	replays: readonly ReplayRecord[],
	fingerprint: string
): ReplayRecord | undefined {
	return replays.filter((replay) => replay.fingerprint === fingerprint).at(-1);
}

/** Strict only about what a run cannot be shown without. */
export function parseAuditRecord(text: string): AuditRecord | undefined {
	const raw = parse(text);
	const label = str(raw.label);
	const createdAt = str(raw.createdAt);
	if (!label || !createdAt) {
		return undefined;
	}
	const optional = (
		key: 'ref' | 'branch' | 'source' | 'entry' | 'handedOverAt' | 'refused' | 'window' | 'endedAt'
	): object =>
		str(raw[key]) ? { [key]: str(raw[key]) } : {};
	const checks = Object.entries(object(raw.checks)).flatMap(([file, entry]) => {
		const { sha256, message } = object(entry);
		return str(sha256) ? [[file, { sha256: str(sha256), ...(str(message) ? { message: str(message) } : {}) }]] : [];
	});
	return {
		label,
		createdAt,
		// Older audits say neither, and there was one skill and one mode then.
		skillId: isAuditSkill(raw.skillId) ? raw.skillId : DEFAULT_AUDIT_SKILL,
		mode: isAuditMode(raw.mode) ? raw.mode : DEFAULT_AUDIT_MODE,
		scopes: strings(raw.scopes),
		profile: isAuditProfile(raw.profile) ? raw.profile : DEFAULT_AUDIT_PROFILE,
		maxAgents: isAgentCount(raw.maxAgents) ? raw.maxAgents : DEFAULT_AUDIT_AGENTS,
		sandbox: raw.sandbox === true,
		followLinks: raw.followLinks === true,
		head: str(raw.head),
		dirty: raw.dirty === true,
		agent: str(raw.agent),
		skill: str(raw.skill),
		...optional('ref'),
		...optional('branch'),
		...optional('source'),
		...optional('entry'),
		...optional('handedOverAt'),
		...optional('refused'),
		...optional('window'),
		...optional('endedAt'),
		...(raw.endedByUser === true ? { endedByUser: true } : {}),
		...(checks.length > 0 ? { checks: Object.fromEntries(checks) as KeptChecks } : {})
	};
}

export function parseMetadata(text: string): AuditMetadata | undefined {
	const raw = parse(text);
	if (Object.keys(raw).length === 0) {
		return undefined;
	}
	const reason = raw.incomplete_reason;
	return {
		status: str(raw.run_status) || 'in_progress',
		...(reason
			? { incompleteReason: typeof reason === 'string' ? reason : JSON.stringify(reason) }
			: {})
	};
}

/** `undefined` for a file that is not a list yet, which includes one still being written. */
export function parseLedger(text: string): AuditUnit[] | undefined {
	return list(text)?.map((entry) => {
		const raw = object(entry);
		return {
			id: str(raw.coverage_id),
			surface: str(raw.surface),
			attackClass: str(raw.attack_class),
			status: str(raw.status),
			fingerprints: strings(raw.result_fingerprints)
		};
	});
}

/**
 * Worst first; `undefined` for a file that is not a list yet. `guesses` is
 * `if-proven.json`, a severity by fingerprint. It is a file of its own because the
 * skill gives an unproven record no severity, and its validator refuses one.
 */
export function parseFindings(text: string, guesses = ''): AuditFinding[] | undefined {
	const guessed = parse(guesses);
	return list(text)
		?.map(finding)
		.filter((entry): entry is AuditFinding => entry !== undefined)
		.map((entry) => {
			const ifProven =
				entry.verdict === 'needs_validation' && Object.hasOwn(guessed, entry.fingerprint)
					? AUDIT_SEVERITIES.find((known) => known === guessed[entry.fingerprint])
					: undefined;
			return ifProven ? { ...entry, ifProven } : entry;
		})
		.sort((a, b) => severityRank(a) - severityRank(b));
}

export function severityRank(finding: Pick<AuditFinding, 'severity' | 'ifProven'>): number {
	const level = finding.severity ?? finding.ifProven;
	return level ? AUDIT_SEVERITIES.indexOf(level) : AUDIT_SEVERITIES.length;
}

function finding(entry: unknown): AuditFinding | undefined {
	const raw = object(entry);
	const verdict = raw.verdict;
	const title = str(raw.title).trim();
	if (
		title.length === 0 ||
		(verdict !== 'confirmed' && verdict !== 'needs_validation' && verdict !== 'rejected')
	) {
		return undefined;
	}
	const severity = AUDIT_SEVERITIES.find((known) => known === object(raw.severity).overall_severity);
	const confidence = str(object(raw.confidence).score);
	const execution = object(raw.execution);
	const plan = object(raw.validation_plan);
	return {
		verdict,
		fingerprint: str(raw.fingerprint),
		title,
		description: str(raw.description),
		cause: str(raw.root_cause) || str(raw.claimed_root_cause),
		trace: places(raw.trace),
		evidence: places(raw.evidence),
		...(severity ? { severity } : {}),
		...(confidence ? { confidence } : {}),
		conditions: array(raw.conditions).map((entry) => str(object(entry).description)).filter(Boolean),
		attacker: str(execution.attacker_perspective),
		payloads: strings(execution.payloads),
		steps: strings(execution.instructions),
		observed: str(execution.observed_result),
		fix: str(object(raw.remediation).strategy),
		blockers: strings(raw.blockers),
		plan: [str(plan.local), str(plan.deployment)].filter(Boolean),
		reason: str(raw.reason)
	};
}

function places(raw: unknown): AuditPlace[] {
	return array(raw).map((entry) => {
		const place = object(entry);
		return {
			kind: str(place.kind),
			file: str(place.file),
			line: typeof place.line === 'number' && place.line > 0 ? Math.floor(place.line) : 1,
			description: str(place.description)
		};
	});
}

function parse(text: string): Record<string, unknown> {
	try {
		return object(JSON.parse(text));
	} catch {
		return {};
	}
}

function list(text: string): unknown[] | undefined {
	try {
		const raw: unknown = JSON.parse(text);
		return Array.isArray(raw) ? raw : undefined;
	} catch {
		return undefined;
	}
}

function object(value: unknown): Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};
}

function array(value: unknown): unknown[] {
	return Array.isArray(value) ? value : [];
}

function strings(value: unknown): string[] {
	return array(value).filter((entry): entry is string => typeof entry === 'string');
}

function str(value: unknown): string {
	return typeof value === 'string' ? value : '';
}
