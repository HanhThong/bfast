// A scratch repository with a linked worktree, for the tests that run the
// shipped security-audit scripts for real. No model runs anywhere.

import { execFileSync } from 'child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { SKILL_FOLDER } from '../audit/auditScripts';

/** Compiled to `out/test`, so the extension's root is two levels up. */
export const EXTENSION_ROOT = path.join(__dirname, '..', '..');
export const SKILL = path.join(EXTENSION_ROOT, ...SKILL_FOLDER.split('/'));

export interface Scratch {
	root: string;
	repo: string;
	worktree: string;
	git(cwd: string, ...args: string[]): string;
	write(folder: string, file: string, text: string): void;
	dispose(): void;
}

/** `repo` is on `main`, and `worktree` on `story/ST-1`, cut from it. */
export function scratchRepository(): Scratch {
	// Real path: macOS hands out a temp folder behind a symbolic link.
	const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'bfast-audit-')));
	const repo = path.join(root, 'app');
	const worktree = path.join(root, 'worktrees', 'ST-1');
	// Neither the machine's git settings nor a global ignore file may decide a
	// test. The variable is the process's, because the scripts inherit it.
	const before = process.env.GIT_CONFIG_GLOBAL;
	const config = path.join(root, 'gitconfig');
	writeFileSync(
		config,
		`[user]\n\tname = Test\n\temail = test@example.com\n[core]\n\texcludesFile = ${path
			.join(root, 'global-ignore')
			.replace(/\\/g, '/')}\n`
	);
	writeFileSync(path.join(root, 'global-ignore'), '*.scratch\n');
	process.env.GIT_CONFIG_GLOBAL = config;

	const git = (cwd: string, ...args: string[]): string =>
		execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
	const write = (folder: string, file: string, text: string): void => {
		const target = path.join(folder, ...file.split('/'));
		mkdirSync(path.dirname(target), { recursive: true });
		writeFileSync(target, text);
	};

	mkdirSync(repo, { recursive: true });
	git(repo, 'init', '--quiet', '--initial-branch=main');
	write(repo, 'src/app.js', 'module.exports = { find };\nfunction find(id) {\n\treturn id;\n}\n');
	git(repo, 'add', '-A');
	git(repo, 'commit', '--quiet', '-m', 'first');
	git(repo, 'worktree', 'add', '--quiet', '-b', 'story/ST-1', worktree, 'HEAD');

	return {
		root,
		repo,
		worktree,
		git,
		write,
		dispose: () => {
			if (before === undefined) {
				delete process.env.GIT_CONFIG_GLOBAL;
			} else {
				process.env.GIT_CONFIG_GLOBAL = before;
			}
			rmSync(root, { recursive: true, force: true, maxRetries: 3 });
		}
	};
}

/** The defect every test plants: a query built from a request. */
export const DEFECT =
	"const db = require('./db');\nexports.show = (req, res) => {\n\tdb.query('SELECT * FROM quiz WHERE id = ' + req.query.id, (e, rows) => res.json(rows));\n};\n";

/** A reviewer's reply about `DEFECT`, in the shape upstream's schema asks for. */
export function reply(overrides: Record<string, unknown> = {}): string {
	return JSON.stringify({ findings: [reportedFinding(overrides)], notes: '' });
}

export function reportedFinding(overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		title: 'SQL injection in the quiz lookup',
		severity: 'high',
		confidence: 'high',
		change: 'introduced',
		category: 'injection',
		file: 'src/quiz.js',
		line: 3,
		attacker: 'Anyone who can reach the endpoint',
		path: 'req.query.id reaches db.query unescaped',
		missing_control: 'A parameterised query',
		impact: 'Reads the whole table',
		fix: 'Pass the id as a parameter',
		...overrides
	};
}

/** The id the gate gave the first finding, from the prompt it wrote for the checker. */
export function checkId(prompt: string): string | undefined {
	// The instructions above the list show an example with an id of its own.
	return /"id": "(F1-[0-9a-f]+)"/.exec(prompt.slice(prompt.lastIndexOf('=== FINDINGS TO CHECK ===')))?.[1];
}
