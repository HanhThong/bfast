// Security reviews' and audits' share of activation: their tabs, their commands,
// and the rows it adds to the Code Quality section.

import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { bfastAiContext, VM_API_KEY_SECRET } from '../ai/aiContext';
import type { AiProvider } from '../ai/aiProvider';
import { SKILL_FOLDER } from '../audit/auditScripts';
import { parseSkillVersions, type SkillVersions } from '../audit/auditSkills';
import { unaskedCommands } from '../audit/agentPermissions';
import { registerAuditCommands } from '../audit/auditCommands';
import { AuditPanel, type AuditPanelServices } from '../audit/auditPanel';
import { AuditSession } from '../audit/auditSession';
import { AuditStore } from '../audit/auditStore';
import { AuditTree } from '../audit/auditTree';
import { codeAtCommit } from '../host/codeAtCommit';
import type { AuditCopy } from '../environments/auditCopy';
import { registerReviewCommands } from '../audit/reviewCommands';
import { ReviewPanel } from '../audit/reviewPanel';
import type { ReviewServices } from '../audit/reviewServices';
import { ReviewStore } from '../audit/reviewStore';
import { WORKSPACE_TARGET, type ReviewEnvironment } from '../audit/reviewTarget';
import { IsolatedVm } from '../audit/vm/isolatedVm';
import type { WritableTicketStore } from '../data/ticketStore';
import type { CodingAgent } from '../implement/codingAgent';
import { registerRevivable } from '../host/revivable';
import { errorMessage } from '../platform/errors';
import { runProcess } from '../platform/runProcess';
import type { SharedLimiter } from '../platform/semaphore';
import { DEFAULT_VM_CPUS, DEFAULT_VM_MEMORY } from '../settings/auditSettings';
import { DEFAULT_TRACKER_FOLDER } from '../settings/bfastSettings';
import type { CoreServices, FeatureModule } from './core';

export interface AuditModuleDeps {
	store: WritableTicketStore;
	provider: AiProvider;
	/** The window's `ai.concurrency` slots, shared with Generate. */
	slots: SharedLimiter;
	/** The ticket's environment; the one coupling to Environments. */
	resolveEnvironment(ticketId: string): Promise<ReviewEnvironment | undefined>;
	/** The repository worktrees are cut from, which is where reviews are kept. */
	sourceRepository(): string | undefined;
	/** The workspace's folder for worktrees, outside it. */
	worktrees(): string | undefined;
	/** After an audit's sealed copy came or went, for its row in Environments. */
	onDidChangeCopies(): void;
	/** The Code Quality section's channel and its repaint, which this tool shares. */
	output: vscode.OutputChannel;
	refresh(): void;
	/** The agent an audit is handed to. */
	agent: CodingAgent;
	/** After a ticket was made from a finding. */
	onDidWrite(): void;
}

export interface AuditModule extends FeatureModule {
	/** The rows for the Code Quality section. */
	tree: AuditTree;
	/** The sealed copies that are up, for the Environments section. */
	copies(): Promise<AuditCopy[]>;
}

export function activateAudit(core: CoreServices, deps: AuditModuleDeps): AuditModule {
	const { extension, workspace } = core;
	const skillFolder = path.join(extension.extensionUri.fsPath, ...SKILL_FOLDER.split('/'));
	const skills = readSkillVersions(extension.extensionUri.fsPath);
	const reviews = new ReviewStore(deps.sourceRepository);

	const services: ReviewServices = {
		run: {
			provider: deps.provider,
			slots: deps.slots,
			store: deps.store,
			reviews,
			skillFolder,
			skillCommit: skills.cloudflare.commit,
			runner: runProcess,
			settings: () => ({
				trackerFolder: workspace.trackerFolder() ?? DEFAULT_TRACKER_FOLDER,
				ai: workspace.block('ai'),
				cloudflare: workspace.block('audit')?.cloudflare
			}),
			workspaceRoot: () => workspace.root(),
			sourceRepository: deps.sourceRepository,
			resolveEnvironment: deps.resolveEnvironment
		},
		reviews,
		output: deps.output,
		refresh: deps.refresh,
		ticketTitle: async (id) => (await deps.store.getSummary(id).catch(() => undefined))?.title
	};

	// An audit reads this window's own folder, so it is kept there too.
	const audits = new AuditStore({ root: () => workspace.root(), runner: runProcess, skillFolder });
	// Beside the extension's code and not in it: these run with plain Node, and in a machine.
	const sandboxScript = path.join(extension.extensionUri.fsPath, 'audit', 'sandbox.cjs');
	const claude = bfastAiContext(core.settings, extension.secrets);
	const vm = new IsolatedVm({
		runner: runProcess,
		folder: path.join(extension.extensionUri.fsPath, 'audit', 'vm'),
		sandboxScript,
		// Never the sign-in of a Claude plan: docs/ai/sign-in.md.
		apiKey: async () =>
			(await extension.secrets.get(VM_API_KEY_SECRET))?.trim() || (await claude.credentials()).apiKey,
		size: () => {
			const { vmCpus, vmMemory } = workspace.block('audit')?.cloudflare ?? {};
			return { cpus: vmCpus ?? DEFAULT_VM_CPUS, memoryGb: vmMemory ?? DEFAULT_VM_MEMORY };
		},
		openTerminal: ({ name, executable, args }) =>
			vscode.window.createTerminal({ name, shellPath: executable, shellArgs: args }).show()
	});
	const session = new AuditSession({
		store: audits,
		runner: runProcess,
		agent: deps.agent,
		skillFolder,
		skills,
		sandboxScript,
		vm,
		root: () => workspace.root(),
		unasked: async () => {
			const root = workspace.root();
			const extensionSettings = vscode.workspace.getConfiguration('claudeCode');
			return root
				? unaskedCommands({
						agent: deps.agent.id,
						root,
						extension: {
							initialMode: extensionSettings.get<string>('initialPermissionMode') || undefined,
							allowBypass: extensionSettings.get<boolean>('allowDangerouslySkipPermissions')
						}
					})
				: [];
		},
		worktrees: deps.worktrees,
		settings: () => ({
			trackerFolder: workspace.trackerFolder() ?? DEFAULT_TRACKER_FOLDER,
			cloudflare: workspace.block('audit')?.cloudflare,
			environments: workspace.block('environments'),
			services: workspace.block('tests')?.services ?? []
		}),
		log: (line) => deps.output.appendLine(line)
	});
	const auditServices: AuditPanelServices = {
		session,
		audits,
		tickets: deps.store,
		output: deps.output,
		onDidCreateTicket: (ticketId) => {
			deps.onDidWrite();
			void vscode.commands.executeCommand('bfast.openTicket', ticketId);
		}
	};
	const showAudit = (runId: string | undefined): void =>
		AuditPanel.show(extension.extensionUri, auditServices, runId);
	let resumed = false;
	let stage = session.stage;
	/** The audit the user was last told of. */
	let toldOf: string | undefined;

	return {
		tree: new AuditTree({ reviews, audits: session, skillDate: skills.cloudflare.date }),
		copies: () => session.copies(),
		onSettingsApplied(current) {
			// Once, and only in a workspace that uses BFAST: it may ask Docker.
			if (current && !resumed) {
				resumed = true;
				session
					.resume()
					.catch((error: unknown) => deps.output.appendLine(`Audits: ${errorMessage(error)}`));
			}
		},
		disposables: [
			session,
			codeAtCommit(runProcess, () => workspace.root()),
			// The setup screen says whether there is an API key.
			extension.secrets.onDidChange(() => AuditPanel.refreshSetup()),
			// The rows move on the section's own timer; a start and an end show at once.
			session.onDidChange(() => {
				if (stage !== session.stage) {
					stage = session.stage;
					deps.refresh();
					deps.onDidChangeCopies();
				}
				const over = session.overLimit;
				if (over && over.runId !== toldOf) {
					// Beside the tab, which nobody watches for an hour.
					toldOf = over.runId;
					void vscode.window
						.showWarningMessage(
							`The security audit of ${over.label} has started ${over.agents} agents, and you allowed ${over.limit}.`,
							'Open Audit'
						)
						.then((answer) => answer && showAudit(over.runId));
				}
			}),
			...registerAuditCommands({
				session,
				audits,
				show: showAudit,
				close: (runId) => AuditPanel.close(runId),
				refresh: () => {
					deps.refresh();
					deps.onDidChangeCopies();
				}
			}),
			registerRevivable(AuditPanel.viewType, (panel, state) => {
				const run = (state as { auditRun?: unknown } | undefined)?.auditRun;
				if (typeof run !== 'string') {
					return false;
				}
				AuditPanel.revive(panel, extension.extensionUri, auditServices, run);
				return true;
			}),
			...registerReviewCommands((ticketId, options) => {
				ReviewPanel.show(extension.extensionUri, services, ticketId, options);
			}),
			registerRevivable(ReviewPanel.viewType, (panel, state) => {
				const target = (state as { reviewTarget?: unknown } | undefined)?.reviewTarget;
				if (typeof target !== 'string') {
					return false;
				}
				ReviewPanel.revive(
					panel,
					extension.extensionUri,
					services,
					target === WORKSPACE_TARGET ? undefined : target
				);
				return true;
			})
		]
	};
}

/** What the build wrote of the skills it fetched. The versions are empty when that cannot be read. */
export function readSkillVersions(extensionFolder: string): SkillVersions {
	let text = '';
	try {
		text = fs.readFileSync(path.join(extensionFolder, 'out', 'auditSkills.json'), 'utf8');
	} catch {
		// Only shown and recorded: an audit runs without.
	}
	return parseSkillVersions(text);
}
