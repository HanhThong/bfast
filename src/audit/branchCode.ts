// The code of a branch that is not checked out here: its last commit, in a folder
// BFAST makes for the audit and removes after it. docs/audit/full-audit.md
// §Another branch is the spec.
//
// The user's own checkout never switches. The folder lies with the environments'
// worktrees, outside the workspace: a second copy of the code inside it would turn
// up in every search, test run and image build there. It is a git worktree on no
// branch, so nobody is kept from checking that branch out.
//
// Keyed by commit, and holding nothing else: what a run reads can always be made
// again. `vscode`-free.

import { access, mkdir, readdir, rm } from 'fs/promises';
import * as path from 'path';
import { gitArgs, removeWorktree } from '../environments/gitWorktree';
import { ProcessError, summariseStderr, type ProcessRunner } from '../platform/runProcess';
import { AuditTargetError, branchName, isBranchRef, REMOTE_BRANCHES, LOCAL_BRANCHES } from './auditTarget';
import type { AuditBranch } from './auditView';
import { gitLine } from './reviewTarget';
import { workspaceKey } from './sandbox/sandboxRunner';

/** Beside the environments' folders, none of which can have this name. */
const HOME_FOLDER = 'audit';

/**
 * Every branch of the repository, the last one committed to first. A remote's
 * branch is left out when the local one of that name is at the same commit.
 */
export async function listBranches(
	runner: ProcessRunner,
	repository: string,
	signal?: AbortSignal
): Promise<AuditBranch[]> {
	const listed = await gitLine(
		runner,
		repository,
		[
			'for-each-ref',
			'--sort=-committerdate',
			// A tab can be in no ref's name.
			'--format=%(refname)%09%(symref)%09%(objectname)%09%(committerdate:relative)',
			LOCAL_BRANCHES,
			REMOTE_BRANCHES
		],
		signal
	);
	const all = (listed ?? '')
		.split(/\r?\n/)
		.map((line) => line.split('\t'))
		// `origin/HEAD` only points at another one.
		.filter(([ref, symref]) => isBranchRef(ref) && !symref)
		.map(([ref, , commit, when]) => ({
			ref,
			name: branchName(ref),
			remote: ref.startsWith(REMOTE_BRANCHES),
			commit,
			when: when ?? ''
		}));
	const local = all.filter((branch) => !branch.remote);
	return all
		.filter(
			({ remote, name, commit }) =>
				!remote || !local.some((known) => name.endsWith(`/${known.name}`) && known.commit === commit)
		)
		.map(({ ref, name, remote, when }) => ({ ref, name, remote, when }));
}

/** The folder where a local branch is checked out with work nobody has committed, if there is one. */
export async function uncommittedElsewhere(
	runner: ProcessRunner,
	repository: string,
	ref: string,
	signal?: AbortSignal
): Promise<string | undefined> {
	const listed = await gitLine(runner, repository, ['worktree', 'list', '--porcelain'], signal);
	const entry = (listed ?? '')
		.split(/\r?\n\r?\n/)
		.map((text) => text.split(/\r?\n/))
		.find((lines) => lines.includes(`branch ${ref}`));
	const folder = entry?.find((line) => line.startsWith('worktree '))?.slice('worktree '.length);
	if (!folder || !(await exists(folder))) {
		return undefined;
	}
	const status = await gitLine(runner, folder, ['status', '--porcelain'], signal);
	return status ? path.normalize(folder) : undefined;
}

export interface BranchCodeDeps {
	runner: ProcessRunner;
	/** The workspace folder. */
	root(): string | undefined;
	/** The workspace's folder for worktrees, which is outside it. */
	worktrees(): string | undefined;
}

export class BranchCode {
	/** One at a time: two would make, or clear, the same folder. */
	private last: Promise<unknown> = Promise.resolve();

	constructor(private readonly deps: BranchCodeDeps) {}

	/** Where a commit's code is, or would be. */
	folder(commit: string): string {
		return path.join(this.home(), this.name(commit));
	}

	/**
	 * The folder with a commit's code, made when it is not there. `anew` also
	 * makes it again when something in it was changed, for a run that starts: in
	 * the middle of one an agent is reading it.
	 */
	async ensure(commit: string, options: { anew?: boolean; signal?: AbortSignal } = {}): Promise<string> {
		return this.queued(async () => {
			const { anew, signal } = options;
			const folder = this.folder(commit);
			if (await this.holds(folder, commit, anew === true, signal)) {
				return folder;
			}
			await rm(folder, { recursive: true, force: true, maxRetries: 3 });
			await mkdir(path.dirname(folder), { recursive: true });
			await this.git(
				[
					// A repository can keep its hooks among its files, and these are a
					// branch's nobody here has looked at yet.
					...['-c', 'core.hooksPath=/dev/null'],
					// `--force`: git may still know the folder from before it was cleaned away.
					...['worktree', 'add', '--force', '--detach', folder, commit]
				],
				signal
			);
			return folder;
		});
	}

	/** Removes this workspace's folders, but those of `keep`. Never rejects. */
	async tidy(keep: readonly string[]): Promise<void> {
		await this.queued(async () => {
			const root = this.deps.root();
			if (!root || !this.deps.worktrees()) {
				return;
			}
			const home = this.home();
			const kept = keep.map((commit) => this.name(commit));
			for (const name of await readdir(home).catch(() => [])) {
				if (name.startsWith(`${workspaceKey(root)}-`) && !kept.includes(name)) {
					// The next look tries again.
					await removeWorktree(this.deps.runner, root, path.join(home, name)).catch(() => undefined);
				}
			}
		});
	}

	private async holds(
		folder: string,
		commit: string,
		clean: boolean,
		signal?: AbortSignal
	): Promise<boolean> {
		// Without its own `.git`, git would answer for a repository around it.
		if (!(await exists(path.join(folder, '.git')))) {
			return false;
		}
		const { runner } = this.deps;
		if ((await gitLine(runner, folder, ['rev-parse', 'HEAD'], signal)) !== commit) {
			return false;
		}
		return !clean || (await gitLine(runner, folder, ['status', '--porcelain'], signal)) === '';
	}

	private name(commit: string): string {
		return `${workspaceKey(this.deps.root() ?? '')}-${commit.slice(0, 12)}`;
	}

	private home(): string {
		const worktrees = this.deps.worktrees();
		if (!worktrees) {
			throw new AuditTargetError('Open a workspace folder before running an audit.');
		}
		return path.join(worktrees, HOME_FOLDER);
	}

	private queued<T>(work: () => Promise<T>): Promise<T> {
		const next = this.last.then(work, work);
		this.last = next.catch(() => undefined);
		return next;
	}

	private async git(args: string[], signal?: AbortSignal): Promise<void> {
		signal?.throwIfAborted();
		const running = this.deps.runner({
			executable: 'git',
			args: gitArgs(args),
			cwd: this.deps.root()
		});
		const stop = (): void => running.cancel();
		signal?.addEventListener('abort', stop, { once: true });
		try {
			await running.completed;
		} catch (error) {
			signal?.throwIfAborted();
			const said = error instanceof ProcessError ? error.result?.stderr : undefined;
			throw new AuditTargetError(
				`The branch could not be checked out for the audit. ${said?.trim() ? summariseStderr(said) : ''}`.trim()
			);
		} finally {
			signal?.removeEventListener('abort', stop);
		}
	}
}

async function exists(file: string): Promise<boolean> {
	return access(file).then(
		() => true,
		() => false
	);
}
