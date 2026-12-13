import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { UI_DRAFTS_FOLDER, UiDraftStore } from '../design/uiDraftStore';

suite('BFAST UI design drafts folder', () => {
	const roots: string[] = [];
	suiteTeardown(() => {
		for (const root of roots) {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	function scratch(): { root: string; drafts: UiDraftStore } {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bfast-drafts-'));
		roots.push(root);
		return { root, drafts: new UiDraftStore(() => vscode.Uri.file(root)) };
	}

	// A run that screenshots the app but files no draft must not leave a PNG
	// git would pick up.
	test('the screenshots folder exists only once the folder ignores itself', async () => {
		const { root, drafts } = scratch();
		const refs = await drafts.ensureRefsFolder('ST-1.1', 'UI-1');
		assert.strictEqual(
			fs.readFileSync(path.join(root, ...UI_DRAFTS_FOLDER.split('/'), '.gitignore'), 'utf8'),
			'*\n'
		);
		assert.ok(fs.statSync(refs.fsPath).isDirectory());
		assert.ok(refs.fsPath.startsWith(path.join(root, ...UI_DRAFTS_FOLDER.split('/'))));
	});
});
