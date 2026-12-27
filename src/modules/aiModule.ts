// The AI assistant's share of activation: the provider, the agents on disk,
// the window's run slots, and the commands that manage credentials and agents.

import * as vscode from 'vscode';
import { AGENTS_FOLDER, type MissingBuiltIn } from '../ai/agent';
import { AgentStore } from '../ai/agentStore';
import {
	AI_API_KEY_SECRET,
	bfastAiContext,
	RETIRED_TOKEN_SECRET,
	VM_API_KEY_SECRET
} from '../ai/aiContext';
import type { AiProvider } from '../ai/aiProvider';
import { configuredAiProvider } from '../ai/providerRegistry';
import { upgradeWorkspace } from '../ai/workspaceUpgrade';
import { TICKET_TYPES } from '../data/types';
import { errorMessage } from '../platform/errors';
import { sharedLimiter, type SharedLimiter } from '../platform/semaphore';
import { aiConcurrency } from '../settings/aiSettings';
import { SETTINGS_FILE } from '../settings/bfastSettings';
import type { CoreServices, FeatureModule } from './core';

export interface AiModuleDeps {
	/** Every open board repaints its AI button — a credential or an agent moved. */
	onAvailabilityChanged: () => Promise<void>;
	/** The ticket-type quick pick the settings form uses too. */
	pickTicketTypes: typeof import('../settings/settingsPanel').pickTicketTypes;
}

export interface AiModule extends FeatureModule {
	/** Both implementations live behind this; the `ai.provider` setting picks one. */
	provider: AiProvider;
	agents: AgentStore;
	/**
	 * One cap per window, not one per tab. `ai.concurrency` is a spend and
	 * rate-limit dial, so a dial that multiplied by the number of open tabs would
	 * not be a dial. The limit is a getter for the usual reason settings are read
	 * at call time, and because a shared cap cannot be snapshotted by one of the
	 * batches sharing it.
	 */
	slots: SharedLimiter;
}

export function activateAi(core: CoreServices, deps: AiModuleDeps): AiModule {
	const { extension, settings, workspace } = core;
	const provider = configuredAiProvider(bfastAiContext(settings, extension.secrets));
	const agents = new AgentStore(() => workspace.folder(), extension.extensionUri);
	const slots = sharedLimiter(() => aiConcurrency(workspace.block('ai')));

	// An agent is a file, so it can be edited in an ordinary editor tab, by a
	// `git pull`, or by another window. Every open board's picker follows.
	//
	// The glob reaches the whole tree, not just `*.md` at the top: a skill lives
	// at `<agent>/<skill>/SKILL.md` with examples under `resources/`, and editing
	// either has to reach the board.
	const agentWatcher = vscode.workspace.createFileSystemWatcher(`**/${AGENTS_FOLDER}/**`);
	const onAgentsChanged = () => void deps.onAvailabilityChanged();

	/**
	 * Puts a credential in the OS keychain. Deliberately not a settings field:
	 * `.vscode/bfast.json` is committed to git.
	 */
	async function storeSecret(key: string, title: string, placeholder: string): Promise<void> {
		const value = await vscode.window.showInputBox({
			title: `BFAST — ${title}`,
			prompt: 'Leave it empty to clear the stored value.',
			placeHolder: placeholder,
			password: true,
			ignoreFocusOut: true
		});

		if (value === undefined) {
			return;
		}

		const trimmed = value.trim();
		if (trimmed.length > 0) {
			await extension.secrets.store(key, trimmed);
		} else {
			await extension.secrets.delete(key);
		}

		// Every open board repaints its button, rather than staying greyed out
		// until the next reload.
		await deps.onAvailabilityChanged();
	}

	/**
	 * Add missing built-in roles and skills: what the extension ships and
	 * `.bfast/agents/` lacks, offered as a list, everything ticked. Seeding runs
	 * only when the folder has never existed, so this is how a workspace set up
	 * by an older BFAST gets a role or a skill shipped since — and the ticks are
	 * how a user keeps out one they deleted on purpose. Nothing is overwritten.
	 */
	async function addMissingBuiltIns(): Promise<void> {
		if (!workspace.folder()) {
			void vscode.window.showWarningMessage('Open a folder before adding agents.');
			return;
		}
		const missing = await agents.missingBuiltIns();
		if (missing.length === 0) {
			void vscode.window.showInformationMessage(
				`Every built-in role and skill is already in ${AGENTS_FOLDER}.`
			);
			return;
		}

		type Item = vscode.QuickPickItem & { item?: MissingBuiltIn };
		const items: Item[] = [];
		let lastRole: string | undefined;
		for (const item of missing) {
			if (item.role !== lastRole) {
				items.push({ label: item.roleName, kind: vscode.QuickPickItemKind.Separator });
				lastRole = item.role;
			}
			items.push(
				item.kind === 'role'
					? {
							label: `$(person-add) ${item.roleName}`,
							description: `the role and its ${item.skills.length} skills`,
							detail: item.skills.join(', '),
							picked: true,
							item
						}
					: {
							label: `$(add) ${item.label}`,
							description: `${item.skillKind} skill · ${item.roleName}`,
							detail: `${AGENTS_FOLDER}/${item.role}/${item.skill}/`,
							picked: true,
							item
						}
			);
		}

		const picked = await vscode.window.showQuickPick(items, {
			title: 'BFAST — add missing built-in roles and skills',
			placeHolder: 'Untick what you removed on purpose — nothing is overwritten',
			canPickMany: true,
			ignoreFocusOut: true
		});
		const chosen = (picked ?? []).flatMap((entry) => (entry.item ? [entry.item] : []));
		if (chosen.length === 0) {
			return;
		}

		try {
			const { added, skipped } = await agents.addBuiltIns(chosen);
			await deps.onAvailabilityChanged();
			const note = skipped.length > 0 ? ` ${skipped.length} already there, left as they were.` : '';
			const action = await vscode.window.showInformationMessage(
				`BFAST added ${added.length} ${added.length === 1 ? 'file' : 'files'} to ${AGENTS_FOLDER}.${note}`,
				'Open Agents'
			);
			if (action === 'Open Agents') {
				await vscode.commands.executeCommand('bfast.openAgents');
			}
		} catch (failure) {
			void vscode.window.showErrorMessage(
				errorMessage(failure, 'The built-in roles and skills could not be added.')
			);
		}
	}

	/**
	 * A `bfast.json` behind the current settings version is brought up to date
	 * on read (`workspaceUpgrade.ts`). One at a time: the upgrade's own write
	 * fires the next settings read, which must find nothing left to do rather
	 * than start a second copy.
	 */
	let upgrading = false;
	async function upgrade(): Promise<void> {
		if (upgrading) {
			return;
		}
		upgrading = true;
		try {
			const result = await upgradeWorkspace({ agents, settings });
			if (!result) {
				return;
			}
			// Said even when nothing but the version moved: `bfast.json` is a
			// committed file, and a change nobody announced is one that turns up
			// in `git status` unexplained.
			if (result.added.length === 0) {
				const action = await vscode.window.showInformationMessage(
					`BFAST updated ${SETTINGS_FILE} to version ${result.to}. Nothing else needed ` +
						'changing — commit the file with your next change.',
					'Open Settings File'
				);
				const file = settings.settingsUri;
				if (action === 'Open Settings File' && file) {
					await openInEditor(file);
				}
				return;
			}
			await deps.onAvailabilityChanged();
			const skills = result.added.length;
			const action = await vscode.window.showInformationMessage(
				`BFAST upgraded this workspace to version ${result.to}: ` +
					`${skills} design ${skills === 1 ? 'skill was' : 'skills were'} added to your roles in ` +
					`${AGENTS_FOLDER}, and ${SETTINGS_FILE} now says ${result.to}. Commit both.`,
				'Open Agents',
				'Open Settings File'
			);
			if (action === 'Open Agents') {
				await vscode.commands.executeCommand('bfast.openAgents');
			} else if (action === 'Open Settings File' && settings.settingsUri) {
				await openInEditor(settings.settingsUri);
			}
		} catch (failure) {
			// Left at the old version, so the next read tries again — every step
			// only adds what is missing.
			void vscode.window.showWarningMessage(
				errorMessage(failure, 'BFAST could not upgrade this workspace.')
			);
		} finally {
			upgrading = false;
		}
	}

	const openInEditor = async (uri: vscode.Uri): Promise<void> => {
		await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri), {
			preview: false
		});
	};

	/** Takes away the token of a Claude plan that an earlier version kept, and says so once. */
	async function dropRetiredToken(): Promise<void> {
		if ((await extension.secrets.get(RETIRED_TOKEN_SECRET)) === undefined) {
			return;
		}
		await extension.secrets.delete(RETIRED_TOKEN_SECRET);
		await deps.onAvailabilityChanged();
		void vscode.window.showInformationMessage(
			'BFAST deleted the Claude sign-in token it had stored: Anthropic does not let other tools keep one. ' +
				'The Claude CLI goes on with its own sign-in. For anything else, run “BFAST: Set AI API key”.'
		);
	}
	void dropRetiredToken().catch(() => undefined);

	return {
		provider,
		agents,
		slots,
		onSettingsApplied(current) {
			if (current) {
				void upgrade();
			}
		},
		disposables: [
			provider,
			agentWatcher,
			agentWatcher.onDidCreate(onAgentsChanged),
			agentWatcher.onDidChange(onAgentsChanged),
			agentWatcher.onDidDelete(onAgentsChanged),

			vscode.commands.registerCommand('bfast.setAiApiKey', () =>
				storeSecret(
					AI_API_KEY_SECRET,
					'Anthropic API key',
					'sk-ant-…  — stored in the OS keychain, never in bfast.json'
				)
			),

			vscode.commands.registerCommand('bfast.setVmApiKey', () =>
				storeSecret(
					VM_API_KEY_SECRET,
					'Anthropic API key for Isolated VM audits',
					'sk-ant-…  — used for these audits only, stored in the OS keychain'
				)
			),

			vscode.commands.registerCommand('bfast.clearAiCredentials', async () => {
				await extension.secrets.delete(AI_API_KEY_SECRET);
				await extension.secrets.delete(VM_API_KEY_SECRET);
				await deps.onAvailabilityChanged();
				void vscode.window.showInformationMessage('BFAST cleared its stored AI credentials.');
			}),

			vscode.commands.registerCommand('bfast.newAgent', async () => {
				const name = await vscode.window.showInputBox({
					title: 'BFAST — new agent',
					prompt: 'What is this agent called?',
					placeHolder: 'e.g. QA Engineer',
					ignoreFocusOut: true,
					validateInput: (value) => (value.trim().length > 0 ? undefined : 'Enter a name.')
				});

				// Escaping the box must not leave a stray agent behind.
				if (!name) {
					return;
				}

				const types = await deps.pickTicketTypes('BFAST — new agent', TICKET_TYPES, true);
				if (types.length === 0) {
					return;
				}

				try {
					await openInEditor(await agents.create(name, types));
				} catch (failure) {
					void vscode.window.showErrorMessage(
						errorMessage(failure, 'The agent could not be created.')
					);
				}
			}),

			vscode.commands.registerCommand('bfast.addMissingBuiltIns', addMissingBuiltIns),

			vscode.commands.registerCommand('bfast.openAgents', async () => {
				// Listing first, so a workspace that has never used the assistant gets
				// its built-in agents written before the picker claims there are none.
				const available = await agents.list();
				const picked = await vscode.window.showQuickPick(
					available.map((agent) => ({
						label: agent.name,
						description: agent.types.join(', '),
						detail: agent.description,
						slug: agent.slug
					})),
					{ title: 'BFAST agents', placeHolder: 'Pick an agent to edit' }
				);

				const uri = picked && agents.uriFor(picked.slug);
				if (uri) {
					await openInEditor(uri);
				}
			})
		]
	};
}
