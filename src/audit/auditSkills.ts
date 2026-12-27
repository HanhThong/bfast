// The skills a Security Audit can follow: what its setup screen offers, and
// where each one is. Node-free, since the tab bundles it.
//
// A skill's code is not in this repository. It is a git submodule under
// `vendor/`, pinned to a commit, which `scripts/audit-skills.js` clones when
// BFAST is built. docs/audit/skill.md §Adding a skill says what else one needs.

import type { AuditSettings } from '../settings/auditSettings';

/** Also the key its settings have in `audit`, so a block without a row here does not compile. */
export type AuditSkillId = keyof AuditSettings;

export interface AuditSkill {
	/** As its repository is called. */
	name: string;
	author: string;
	about: string;
	repository: string;
	/** The submodule, and the skill's folder in it. */
	module: string;
	folder: string;
}

export const AUDIT_SKILLS: Readonly<Record<AuditSkillId, AuditSkill>> = {
	cloudflare: {
		name: 'security-audit-skill',
		author: 'Cloudflare, Inc.',
		about: 'Works in six phases, from a survey of the code to a report, and has other agents check each finding.',
		repository: 'https://github.com/cloudflare/security-audit-skill',
		module: 'vendor/security-audit-skill',
		folder: 'skills/security-audit'
	}
};
export const AUDIT_SKILL_IDS = Object.keys(AUDIT_SKILLS) as AuditSkillId[];
export const DEFAULT_AUDIT_SKILL: AuditSkillId = 'cloudflare';

export function isAuditSkill(value: unknown): value is AuditSkillId {
	return typeof value === 'string' && Object.hasOwn(AUDIT_SKILLS, value);
}

/** Which commit of a skill, and when it was made: ISO 8601. Both empty when not known. */
export interface SkillVersion {
	commit: string;
	date: string;
}
export type SkillVersions = Readonly<Record<AuditSkillId, SkillVersion>>;

/** Reads what `scripts/audit-skills.js` wrote, by submodule. Never throws. */
export function parseSkillVersions(text: string): SkillVersions {
	let raw: Record<string, Partial<Record<keyof SkillVersion, unknown>> | undefined> = {};
	try {
		raw = Object(JSON.parse(text));
	} catch {
		// A version is only shown and recorded; the skill works without.
	}
	const string = (value: unknown): string => (typeof value === 'string' ? value : '');
	return Object.fromEntries(
		AUDIT_SKILL_IDS.map((id) => {
			const version = raw[AUDIT_SKILLS[id].module];
			return [id, { commit: string(version?.commit), date: string(version?.date) }];
		})
	) as SkillVersions;
}

/**
 * The rules a run followed: a link to them exactly as they were, and their short
 * version. The commit of a past run is read from its file, so anything that is
 * not one gets the repository and no version.
 */
export function skillLink(id: AuditSkillId, commit: string): { url: string; version?: string } {
	const { repository } = AUDIT_SKILLS[id];
	return /^[0-9a-f]{40}$/.test(commit)
		? { url: `${repository}/tree/${commit}`, version: commit.slice(0, 7) }
		: { url: repository };
}

/** `17 Dec 2026`, in the date's own zone: it names a version, not a moment. */
export function shortDate(iso: string): string {
	const at = new Date(iso);
	return Number.isNaN(at.getTime())
		? ''
		: `${at.getUTCDate()} ${at.toLocaleString('en', { month: 'short', timeZone: 'UTC' })} ${at.getUTCFullYear()}`;
}
