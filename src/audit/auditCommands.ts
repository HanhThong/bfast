// The audit's commands: the sidebar's rows and the palette's entry.

import * as vscode from 'vscode';
import { errorMessage } from '../platform/errors';
import type { AuditSession } from './auditSession';
import type { AuditStore } from './auditStore';
import type { AuditTreeNode } from './auditTree';
import type { AuditCopy } from '../environments/auditCopy';

export interface AuditCommandDeps {
	session: AuditSession;
	audits: AuditStore;
	show(runId: string | undefined): void;
	/** Closes a run's tab. */
	close(runId: string): void;
	refresh(): void;
}

/** A row about an audit: its own in Code Quality, or its copy's in Environments. */
type AuditRow = Extract<AuditTreeNode, { kind: 'auditRun' }> | ({ kind: 'auditCopy' } & AuditCopy);

export function registerAuditCommands(deps: AuditCommandDeps): vscode.Disposable[] {
	const { session, audits, show, close, refresh } = deps;
	const onRow = (
		command: string,
		act: (runId: string, row: AuditRow) => Promise<void> | void
	): vscode.Disposable =>
		vscode.commands.registerCommand(command, async (node?: AuditTreeNode | AuditRow) => {
			// Unreachable from the menu; it guards a keybinding.
			if (node?.kind !== 'auditRun' && node?.kind !== 'auditCopy') {
				void vscode.window.showWarningMessage('Right-click an audit in the Code Quality section.');
				return;
			}
			try {
				await act(node.runId, node);
			} catch (error) {
				void vscode.window.showErrorMessage(errorMessage(error));
			}
		});
	return [
		// The one that is going, when there is one: there is one at a time.
		vscode.commands.registerCommand('bfast.securityAudit', () => show(session.busyWith)),
		vscode.commands.registerCommand('bfast.removeAuditVmDisk', async () => {
			const answer = await vscode.window.showWarningMessage(
				'Remove the disk Isolated VMs start from?',
				{
					modal: true,
					detail:
						'It holds Debian, Docker and Claude Code, and none of your code. The next audit in an Isolated VM makes it again, which takes a few minutes.'
				},
				'Remove'
			);
			if (answer !== 'Remove') {
				return;
			}
			try {
				await session.removeVmDisk();
			} catch (error) {
				void vscode.window.showErrorMessage(errorMessage(error));
			}
		}),
		onRow('bfast.openSecurityAudit', (runId) => show(runId)),
		onRow('bfast.reproduceFindings', (runId) => {
			show(runId);
			return session.reproduce(runId);
		}),
		onRow('bfast.removeAuditSandbox', async (runId) => {
			await session.removeSandboxOf(runId);
			refresh();
		}),
		onRow('bfast.deleteAudit', async (runId, row) => {
			const refusal = session.cannotDelete(runId);
			if (refusal) {
				if (await vscode.window.showWarningMessage(refusal, 'Open Audit')) {
					show(runId);
				}
				return;
			}
			const detail = (await audits.isEmpty(runId))
				? 'The agent wrote nothing, so there are no results to lose.'
				: 'Its findings, report, kept attacks and log are deleted from this machine for good. ' +
					'Tickets made from its findings stay.';
			const started = new Date(row.createdAt).toLocaleString();
			const answer = await vscode.window.showWarningMessage(
				`Delete the audit of ${row.label}, started ${started}?`,
				{ modal: true, detail },
				'Delete'
			);
			if (answer === 'Delete') {
				await session.delete(runId);
				close(runId);
				refresh();
			}
		})
	];
}
