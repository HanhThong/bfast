// The three gestures that open a review tab. Nothing starts a run but the tab's
// own **Review** button: a run spends money, and its setup screen says on what.

import * as vscode from 'vscode';
import type { EnvironmentTreeNode } from '../environments/environmentTreeProvider';
import type { AuditTreeNode } from './auditTree';

export function registerReviewCommands(
	show: (ticketId: string | undefined, options?: { last?: boolean }) => void
): vscode.Disposable[] {
	return [
		vscode.commands.registerCommand('bfast.runSecurityReview', (node?: EnvironmentTreeNode) => {
			// Unreachable from the menu; it guards a keybinding.
			if (node?.kind !== 'environment') {
				void vscode.window.showWarningMessage(
					'Right-click an environment in the Environments section to review it.'
				);
				return;
			}
			// The master environment's folder is the workspace, and it has no ticket.
			show(node.environment.scope === 'master' ? undefined : node.environment.id);
		}),
		vscode.commands.registerCommand('bfast.reviewWorkspaceChanges', () => show(undefined)),
		vscode.commands.registerCommand('bfast.openSecurityReview', (node?: AuditTreeNode) => {
			if (node?.kind === 'review') {
				show(node.ticketId, { last: true });
			}
		})
	];
}
