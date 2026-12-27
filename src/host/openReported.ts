// Opening the file a report points at: a scan's issue, a review's or an audit's finding.

import * as path from 'path';
import * as vscode from 'vscode';

/**
 * Opens `file` at `line` in an editor tab.
 *
 * The path came from somewhere BFAST does not control — a server, or a model
 * that read untrusted text — so it is joined onto the folder the report is about
 * and refused if it escapes: the `safeLinkHref` posture for a file path.
 */
export async function openReported(
	root: string,
	file: string,
	line: number | undefined,
	what: 'scanned' | 'reviewed' | 'audited'
): Promise<void> {
	const resolved = path.resolve(root, file);
	const inside =
		resolved === root || resolved.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
	if (root.length === 0 || !inside) {
		void vscode.window.showWarningMessage(
			`BFAST will not open \`${file}\` — it is outside the folder that was ${what}.`
		);
		return;
	}

	try {
		const document = await vscode.workspace.openTextDocument(vscode.Uri.file(resolved));
		const at = Math.max(0, (line ?? 1) - 1);
		await vscode.window.showTextDocument(document, {
			preview: false,
			selection: new vscode.Range(at, 0, at, 0)
		});
	} catch {
		void vscode.window.showWarningMessage(`BFAST could not open \`${file}\`.`);
	}
}
