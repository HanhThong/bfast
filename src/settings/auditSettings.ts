// The security tools' slice of `.vscode/bfast.json`: `audit.cloudflare`.
//
// Shaped like `scanSettings.ts`: no `vscode` or Node import, reading is
// forgiving while writing is strict, and `parseAuditSettings` answers
// `undefined` when nothing survived, so a workspace that never reviews keeps
// `bfast.json` byte-identical. docs/audit/configuration.md is the spec.
//
// `audit` says what the settings are for and `cloudflare` whose tool they belong
// to: a top-level `cloudflare` would read as settings for a Cloudflare account.

import {
	isEffortLevel,
	isModelId,
	MAX_MODEL_ID_LENGTH,
	sanitizeModelId,
	type EffortLevel
} from './models';
import { normalizePath, pathError } from './testServices';

export const FAIL_ON_LEVELS = ['critical', 'high', 'medium', 'low', 'never'] as const;
export type FailOn = (typeof FAIL_ON_LEVELS)[number];
export const DEFAULT_FAIL_ON: FailOn = 'high';

export const CONFIDENCE_LEVELS = ['high', 'medium', 'low'] as const;
export type Confidence = (typeof CONFIDENCE_LEVELS)[number];
export const DEFAULT_MIN_CONFIDENCE: Confidence = 'medium';

export const MIN_DIFF_BYTES = 20_000;
export const MAX_DIFF_BYTES = 1_000_000;
export const DEFAULT_DIFF_BYTES = 160_000;

/** How much of the code an audit looks at; never how much proof a finding needs. */
export const AUDIT_PROFILES = ['quick', 'standard', 'deep'] as const;
export type AuditProfile = (typeof AUDIT_PROFILES)[number];
export const DEFAULT_AUDIT_PROFILE: AuditProfile = 'quick';

/** The skill reserves this many agents before it hunts at all. */
export const MIN_AUDIT_AGENTS = 7;
export const MAX_AUDIT_AGENTS = 300;
export const DEFAULT_AUDIT_AGENTS = 40;

/**
 * Where an audit runs. Local Docker attacks a sealed copy on this machine, with
 * the agents beside it as the user; an Isolated VM holds both.
 * docs/audit/README.md §Two modes.
 */
export const AUDIT_MODES = ['local-docker', 'isolated-vm'] as const;
export type AuditMode = (typeof AUDIT_MODES)[number];
export const DEFAULT_AUDIT_MODE: AuditMode = 'local-docker';

/** What an Isolated VM gets. The memory is taken only as far as it is used. */
export const MIN_VM_CPUS = 1;
export const MAX_VM_CPUS = 64;
export const DEFAULT_VM_CPUS = 4;
export const MIN_VM_MEMORY = 4;
export const MAX_VM_MEMORY = 256;
export const DEFAULT_VM_MEMORY = 8;

export interface CloudflareAuditSettings {
	/** What a review compares with when the environment does not say. */
	baseRef?: string;
	/** The lowest severity that blocks. Absent means `high`. */
	failOn?: FailOn;
	/** The lowest confidence that can block. Absent means `medium`. */
	minConfidence?: Confidence;
	/** Whether a second agent re-reads the blocking findings; see `runsSecondCheck`. */
	secondCheck?: boolean;
	/** Absent means `ai.model`. */
	model?: string;
	/** Absent means `ai.effort`. */
	effort?: EffortLevel;
	/** How much diff the packet may hold. */
	maxDiffBytes?: number;
	/** The depth an audit's setup screen starts on. Absent means `quick`. */
	profile?: AuditProfile;
	/** The most agents one audit may start. */
	maxAgents?: number;
	/** The mode an audit's setup screen starts on. Absent means `local-docker`. */
	mode?: AuditMode;
	/** Processors and memory, in GB, of an Isolated VM. */
	vmCpus?: number;
	vmMemory?: number;
	/** `none` when no sealed copy of the stack is offered. Absent means `docker`. */
	sandbox?: 'docker' | 'none';
	/** Workspace-relative file of made-up values, for a stack that needs a `.env`. */
	sandboxEnvFile?: string;
}

export interface AuditSettings {
	cloudflare?: CloudflareAuditSettings;
}

/**
 * A git ref name, as strictly as BFAST needs it: it becomes an argv element, so
 * it may never start with `-`, and the rest are characters git itself refuses.
 */
export function isRefName(value: unknown): value is string {
	return (
		typeof value === 'string' &&
		value.length > 0 &&
		value.length <= 200 &&
		!value.startsWith('-') &&
		!value.includes('..') &&
		!/[\s\x00-\x1f\x7f~^:?*[\\]/.test(value)
	);
}

/** Never throws: a value that is not usable is dropped, so the default applies. */
export function parseAuditSettings(raw: unknown): AuditSettings | undefined {
	if (typeof raw !== 'object' || raw === null) {
		return undefined;
	}
	const cloudflare = parseCloudflare((raw as Record<string, unknown>).cloudflare);
	return cloudflare ? { cloudflare } : undefined;
}

function parseCloudflare(raw: unknown): CloudflareAuditSettings | undefined {
	if (typeof raw !== 'object' || raw === null) {
		return undefined;
	}
	const source = raw as Partial<Record<keyof CloudflareAuditSettings, unknown>>;
	const baseRef = typeof source.baseRef === 'string' ? source.baseRef.trim() : undefined;
	const model = sanitizeModelId(source.model);
	const envFile =
		typeof source.sandboxEnvFile === 'string' ? normalizePath(source.sandboxEnvFile) : '';

	// Every field is named here, or it is silently dropped on every write. A
	// default is dropped too: only what differs from it is worth a line.
	const settings: CloudflareAuditSettings = {
		...(isRefName(baseRef) ? { baseRef } : {}),
		...(isFailOn(source.failOn) && source.failOn !== DEFAULT_FAIL_ON
			? { failOn: source.failOn }
			: {}),
		...(isConfidence(source.minConfidence) && source.minConfidence !== DEFAULT_MIN_CONFIDENCE
			? { minConfidence: source.minConfidence }
			: {}),
		...(source.secondCheck === true ? { secondCheck: true } : {}),
		...(model ? { model } : {}),
		...(isEffortLevel(source.effort) ? { effort: source.effort } : {}),
		...(isDiffBytes(source.maxDiffBytes) && source.maxDiffBytes !== DEFAULT_DIFF_BYTES
			? { maxDiffBytes: source.maxDiffBytes }
			: {}),
		...(isAuditProfile(source.profile) && source.profile !== DEFAULT_AUDIT_PROFILE
			? { profile: source.profile }
			: {}),
		...(isAgentCount(source.maxAgents) && source.maxAgents !== DEFAULT_AUDIT_AGENTS
			? { maxAgents: source.maxAgents }
			: {}),
		...(isAuditMode(source.mode) && source.mode !== DEFAULT_AUDIT_MODE ? { mode: source.mode } : {}),
		...(isVmCpus(source.vmCpus) && source.vmCpus !== DEFAULT_VM_CPUS ? { vmCpus: source.vmCpus } : {}),
		...(isVmMemory(source.vmMemory) && source.vmMemory !== DEFAULT_VM_MEMORY
			? { vmMemory: source.vmMemory }
			: {}),
		...(source.sandbox === 'none' ? { sandbox: 'none' as const } : {}),
		...(envFile && !pathError(envFile) ? { sandboxEnvFile: envFile } : {})
	};
	return Object.keys(settings).length > 0 ? settings : undefined;
}

export function normalizeAuditSettings(audit: AuditSettings | undefined): AuditSettings | undefined {
	return audit === undefined ? undefined : parseAuditSettings(audit);
}

/** An error message, or `undefined` when the block is usable. */
export function validateAuditSettings(audit: AuditSettings | undefined): string | undefined {
	const settings = audit?.cloudflare;
	if (settings === undefined) {
		return undefined;
	}
	// Blank is "not set", the way an emptied field in the form reads.
	if (settings.baseRef !== undefined && settings.baseRef.trim() !== '' && !isRefName(settings.baseRef.trim())) {
		return 'The base branch must be a git ref name, such as main or origin/develop.';
	}
	if (settings.failOn !== undefined && !isFailOn(settings.failOn)) {
		return 'Pick from the list which severity needs attention.';
	}
	if (settings.minConfidence !== undefined && !isConfidence(settings.minConfidence)) {
		return 'Pick a confidence from the list.';
	}
	if (settings.model !== undefined && settings.model.trim() !== '' && !isModelId(settings.model.trim())) {
		return `The review model must be one name with no spaces, at most ${MAX_MODEL_ID_LENGTH} characters.`;
	}
	if (settings.effort !== undefined && !isEffortLevel(settings.effort)) {
		return 'Pick an effort level from the list.';
	}
	if (settings.maxDiffBytes !== undefined && !isDiffBytes(settings.maxDiffBytes)) {
		return `The review's diff budget must be a whole number between ${MIN_DIFF_BYTES} and ${MAX_DIFF_BYTES}.`;
	}
	if (settings.profile !== undefined && !isAuditProfile(settings.profile)) {
		return 'Pick how deep an audit goes from the list.';
	}
	if (settings.maxAgents !== undefined && !isAgentCount(settings.maxAgents)) {
		return `An audit needs a limit between ${MIN_AUDIT_AGENTS} and ${MAX_AUDIT_AGENTS} agents.`;
	}
	if (settings.mode !== undefined && !isAuditMode(settings.mode)) {
		return 'Pick from the list where an audit runs.';
	}
	if (settings.vmCpus !== undefined && !isVmCpus(settings.vmCpus)) {
		return `An Isolated VM needs between ${MIN_VM_CPUS} and ${MAX_VM_CPUS} processors.`;
	}
	if (settings.vmMemory !== undefined && !isVmMemory(settings.vmMemory)) {
		return `An Isolated VM needs between ${MIN_VM_MEMORY} and ${MAX_VM_MEMORY} GB of memory.`;
	}
	if (settings.sandbox !== undefined && settings.sandbox !== 'docker' && settings.sandbox !== 'none') {
		return 'The audit sandbox is either docker or none.';
	}
	const envFile = normalizePath(settings.sandboxEnvFile ?? '');
	const envFileError = envFile ? pathError(envFile) : undefined;
	if (envFileError) {
		return `The file of test values ${envFileError}`;
	}
	return undefined;
}

/**
 * Whether the second check runs. Off above `medium` whatever the switch says:
 * upstream measured that there it takes away more right blocks than wrong ones.
 */
export function runsSecondCheck(settings: CloudflareAuditSettings | undefined): boolean {
	return (
		settings?.secondCheck === true && (settings.failOn === 'medium' || settings.failOn === 'low')
	);
}

export function isAuditProfile(value: unknown): value is AuditProfile {
	return (AUDIT_PROFILES as readonly unknown[]).includes(value);
}

export function isAuditMode(value: unknown): value is AuditMode {
	return (AUDIT_MODES as readonly unknown[]).includes(value);
}

export function isVmCpus(value: unknown): value is number {
	return Number.isInteger(value) && (value as number) >= MIN_VM_CPUS && (value as number) <= MAX_VM_CPUS;
}

export function isVmMemory(value: unknown): value is number {
	return Number.isInteger(value) && (value as number) >= MIN_VM_MEMORY && (value as number) <= MAX_VM_MEMORY;
}

export function isAgentCount(value: unknown): value is number {
	return (
		typeof value === 'number' &&
		Number.isInteger(value) &&
		value >= MIN_AUDIT_AGENTS &&
		value <= MAX_AUDIT_AGENTS
	);
}

function isFailOn(value: unknown): value is FailOn {
	return (FAIL_ON_LEVELS as readonly unknown[]).includes(value);
}

function isConfidence(value: unknown): value is Confidence {
	return (CONFIDENCE_LEVELS as readonly unknown[]).includes(value);
}

function isDiffBytes(value: unknown): value is number {
	return (
		typeof value === 'number' &&
		Number.isInteger(value) &&
		value >= MIN_DIFF_BYTES &&
		value <= MAX_DIFF_BYTES
	);
}
