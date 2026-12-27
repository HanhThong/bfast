// A file as it was in one commit, read-only, whatever is checked out. What a
// report about another branch opens.

import * as vscode from 'vscode';
import type { ProcessRunner } from '../platform/runProcess';

const SCHEME = 'bfast-code';

/** Reads the files `openAtCommit` opens out of the repository `root` is in. */
export function codeAtCommit(runner: ProcessRunner, root: () => string | undefined): vscode.Disposable {
	return vscode.workspace.registerTextDocumentContentProvider(SCHEME, {
		provideTextDocumentContent: async ({ path, query }) => {
			const cwd = root();
			if (!cwd || !/^[0-9a-f]{40,64}$/.test(query)) {
				throw new Error('There is no such commit.');
			}
			// Git looks it up in the commit alone, so no path can lead anywhere else.
			const object = `${query}:${path.replace(/^\/+/, '')}`;
			return (await runner({ executable: 'git', args: ['cat-file', 'blob', object], cwd }).completed).stdout;
		}
	});
}

/** Opens `file`, relative to the repository, as it was in `commit`. */
export async function openAtCommit(commit: string, file: string, line: number): Promise<void> {
	try {
		const uri = vscode.Uri.from({ scheme: SCHEME, path: `/${file}`, query: commit });
		const document = await vscode.workspace.openTextDocument(uri);
		const at = Math.max(0, line - 1);
		await vscode.window.showTextDocument(document, {
			preview: false,
			selection: new vscode.Range(at, 0, at, 0)
		});
	} catch {
		void vscode.window.showWarningMessage(
			`BFAST could not open \`${file}\` as it was in ${commit.slice(0, 7)}.`
		);
	}
}
