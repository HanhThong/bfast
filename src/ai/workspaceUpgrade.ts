// Brings an older workspace up to the current settings version
// (`settings/settingsVersion.ts`): runs each pending step, then writes the new
// version into `.vscode/bfast.json`. docs/settings-version.md is the spec.
//
// It lives with the agents because the one step there is so far is theirs:
// `.bfast/agents/` is seeded only when it has never existed, so a workspace set
// up before the design styles shipped never received their skills. `vscode`-free
// — the stores come in as narrow `Pick`s — so the tests drive it with fakes.

import type { AgentStore } from './agentStore';
import type { BfastSettings } from '../settings/bfastSettings';
import { pendingUpgrade, type WorkspaceUpgradeStep } from '../settings/settingsVersion';

export interface WorkspaceUpgradeDeps {
	agents: Pick<AgentStore, 'missingBuiltIns' | 'addBuiltIns'>;
	settings: {
		/** Re-reads the file: what it says now, not what was cached at activation. */
		read(): Promise<BfastSettings | undefined>;
		/**
		 * Sets `version` in the file and nothing else — never a write of the
		 * parsed settings, which would drop every key and value the forgiving
		 * parse did not keep, in a committed file, unasked.
		 */
		setVersion(version: string): Promise<unknown>;
	};
}

export interface WorkspaceUpgradeResult {
	from: string;
	to: string;
	steps: WorkspaceUpgradeStep[];
	/** Workspace-relative paths written. */
	added: string[];
	/** Paths a step would have written but found taken, and left alone. */
	skipped: string[];
}

/**
 * Upgrades the workspace if its `bfast.json` is behind; `undefined` when there
 * is no file, or nothing to do (already current, or written by a newer BFAST).
 *
 * The version is written **last**, after every step succeeded: a step that
 * throws leaves the file where it was, so the next read tries again — and every
 * step only adds what is missing, so trying again is safe.
 */
export async function upgradeWorkspace(
	deps: WorkspaceUpgradeDeps
): Promise<WorkspaceUpgradeResult | undefined> {
	const current = await deps.settings.read();
	if (!current) {
		return undefined;
	}
	const plan = pendingUpgrade(current.version);
	if (!plan) {
		return undefined;
	}

	const added: string[] = [];
	const skipped: string[] = [];
	for (const step of plan.steps) {
		switch (step) {
			case 'design-skills': {
				// Skills of the roles the workspace has, never a role it does not:
				// a shipped role missing from an existing folder was deleted on
				// purpose, and the upgrade must not argue with that. The command
				// offers it; the upgrade does not.
				const items = (await deps.agents.missingBuiltIns()).filter(
					(item) => item.kind === 'skill' && item.skillKind === 'design'
				);
				if (items.length > 0) {
					const result = await deps.agents.addBuiltIns(items);
					added.push(...result.added);
					skipped.push(...result.skipped);
				}
				break;
			}
		}
	}

	await deps.settings.setVersion(plan.to);
	return { ...plan, added, skipped };
}
