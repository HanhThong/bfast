// The `version` field of `.vscode/bfast.json`: which shape of BFAST workspace
// the file belongs to, and what has to happen to bring an older one up to date.
// docs/settings-version.md is the spec.
//
// It is the workspace's version, not the extension's: it moves only when a
// release needs to change something in the workspace itself — today, the
// design skills that `.bfast/agents/` never received because it was seeded
// before they existed. A release that changes nothing on disk leaves it alone.
//
// Node-free and `vscode`-free: `bfastSettings.ts` reads it, and the settings
// webview bundles that.

/** What a file with no `version` is: everything written before the field existed. */
export const LEGACY_SETTINGS_VERSION = '0.1.0';

/** The version a new file is written at, and the one an older file is upgraded to. */
export const SETTINGS_VERSION = '0.2.0';

const VERSION = /^(\d+)\.(\d+)\.(\d+)$/;

/** A `major.minor.patch` string, or `undefined` for anything else — read forgivingly. */
export function parseSettingsVersion(raw: unknown): string | undefined {
	if (typeof raw !== 'string') {
		return undefined;
	}
	const trimmed = raw.trim();
	return VERSION.test(trimmed) ? trimmed : undefined;
}

/** The version a file is at: its own, or `0.1.0` when it has none (or an unreadable one). */
export function effectiveSettingsVersion(version: string | undefined): string {
	return parseSettingsVersion(version) ?? LEGACY_SETTINGS_VERSION;
}

/** Negative when `a` is older than `b`, zero when equal, positive when newer. */
export function compareSettingsVersions(a: string, b: string): number {
	const left = VERSION.exec(a);
	const right = VERSION.exec(b);
	if (!left || !right) {
		return 0;
	}
	for (let index = 1; index <= 3; index += 1) {
		const difference = Number(left[index]) - Number(right[index]);
		if (difference !== 0) {
			return difference;
		}
	}
	return 0;
}

/** One thing an upgrade does to a workspace. */
export type WorkspaceUpgradeStep =
	/**
	 * Copies the shipped design skills (`design-*`) into every built-in role in
	 * `.bfast/agents/` that should have one and does not. Never overwrites, never
	 * brings back a role the user deleted.
	 */
	'design-skills';

/** An upgrade, by the version it lands a workspace on. */
interface WorkspaceUpgrade {
	to: string;
	steps: readonly WorkspaceUpgradeStep[];
}

/**
 * Every upgrade, oldest first. A workspace runs each one newer than its own
 * version and no newer than `SETTINGS_VERSION`, in order — so a file two
 * versions behind gets both, and a file from a newer BFAST gets none.
 */
export const WORKSPACE_UPGRADES: readonly WorkspaceUpgrade[] = [
	{ to: '0.2.0', steps: ['design-skills'] }
];

/**
 * What bringing a workspace at `version` up to `SETTINGS_VERSION` involves:
 * the steps, in order, and the version to write when they are done.
 * `undefined` when it is already there — or ahead, which is a file written by
 * a newer BFAST and must never be written back down.
 */
export function pendingUpgrade(
	version: string | undefined
): { from: string; to: string; steps: WorkspaceUpgradeStep[] } | undefined {
	const from = effectiveSettingsVersion(version);
	if (compareSettingsVersions(from, SETTINGS_VERSION) >= 0) {
		return undefined;
	}
	const steps = WORKSPACE_UPGRADES.filter(
		(upgrade) =>
			compareSettingsVersions(upgrade.to, from) > 0 &&
			compareSettingsVersions(upgrade.to, SETTINGS_VERSION) <= 0
	).flatMap((upgrade) => upgrade.steps);
	return { from, to: SETTINGS_VERSION, steps: [...new Set(steps)] };
}

/**
 * `bfast.json`'s text with `version` set and **nothing else changed**: every
 * other key and value as the file had it — a key BFAST does not know, a value
 * the forgiving parse would have dropped — in its own order, at the file's own
 * indentation. An upgrade happens on read, unasked, to a committed file, so it
 * may move exactly the one field it owns; writing back the parsed settings
 * would quietly delete whatever the parse did not understand. The environment
 * worktree's MCP-port retarget follows the same posture.
 *
 * Throws when the text is not a JSON object: there is nothing safe to add a
 * key to, and the caller leaves the file alone.
 */
export function withSettingsVersion(text: string, version: string): string {
	const raw: unknown = JSON.parse(text);
	if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
		throw new Error('bfast.json is not a JSON object.');
	}
	const { version: _previous, ...rest } = raw as Record<string, unknown>;
	const indent = /\n([ \t]+)"/.exec(text)?.[1] ?? '  ';
	const eol = text.includes('\r\n') ? '\r\n' : '\n';
	const body = JSON.stringify({ version, ...rest }, undefined, indent);
	return `${eol === '\n' ? body : body.replace(/\n/g, '\r\n')}${eol}`;
}
