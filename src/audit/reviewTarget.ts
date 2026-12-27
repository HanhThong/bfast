// Which checkout a review reads, what it is compared with, and which rule chose
// that. docs/audit/review.md §What gets reviewed is the table.
//
// `vscode`-free, git through an injected `ProcessRunner`.

import { realpath } from 'fs/promises';
import { readCheckedOutBranch } from '../environments/gitHead';
import { ProcessError, type ProcessRunner } from '../platform/runProcess';
import { isRefName } from '../settings/auditSettings';
import type { BaseRule } from './reviewReport';

export interface ReviewTarget {
	/** The folder runs are filed under: a ticket id, or `workspace`. */
	id: string;
	ticketId?: string;
	/** The git top level: packet paths, the agent's folder and findings are all relative to it. */
	checkout: string;
	/** Where the runs are kept, which outlives a worktree. */
	repository: string;
	/**
	 * BFAST's own folders inside the checkout, `/`-separated and ending in `/`:
	 * the tracker and `.bfast/`.
	 */
	ownFolders: string[];
	base: string;
	baseRule: BaseRule;
	/** Full commit id of the checkout's HEAD. */
	head: string;
}

/** An environment, as far as a review needs to know one. */
export interface ReviewEnvironment {
	worktreePath: string;
	/** The marker's `baseRef`. */
	baseRef?: string;
}

export const WORKSPACE_TARGET = 'workspace';

/** Nothing to review, and the sentence that says why. Becomes `not-configured`. */
export class ReviewTargetError extends Error {}

export interface ReviewTargetDeps {
	runner: ProcessRunner;
	workspaceRoot(): string | undefined;
	/** The repository worktrees are cut from; the workspace itself in an ordinary window. */
	sourceRepository(): string | undefined;
	/** The ticket's environment, or `undefined` when it has none. */
	resolveEnvironment(ticketId: string): Promise<ReviewEnvironment | undefined>;
}

const REMOTE_BASES = ['origin/HEAD', 'origin/main', 'origin/master'];

export async function resolveReviewTarget(
	deps: ReviewTargetDeps,
	options: { ticketId?: string; baseRef?: string; trackerFolder: string; signal?: AbortSignal }
): Promise<ReviewTarget> {
	const { ticketId, signal } = options;
	const git = (cwd: string, args: string[]): Promise<string | undefined> =>
		gitLine(deps.runner, cwd, args, signal);

	const workspace = deps.workspaceRoot();
	const repository = deps.sourceRepository() ?? workspace;
	if (!workspace || !repository) {
		throw new ReviewTargetError('Open a workspace folder before running a review.');
	}

	const environment = ticketId ? await deps.resolveEnvironment(ticketId) : undefined;
	if (ticketId && !environment) {
		// Never the workspace under the ticket's name: docs/scan/ holds the same rule.
		throw new ReviewTargetError(
			`${ticketId} has no environment to review. Create one from the Environments section, or review the workspace changes.`
		);
	}

	const directory = environment?.worktreePath ?? workspace;
	const checkout = await git(directory, ['rev-parse', '--show-toplevel']);
	if (!checkout) {
		throw new ReviewTargetError(`${directory} is not a git repository, so there is no change to review.`);
	}
	const head = await git(checkout, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']);
	if (!head) {
		throw new ReviewTargetError('This repository has no commits yet, so there is nothing to compare with.');
	}
	// The workspace may be a folder of a larger repository. A worktree is always
	// the whole of it, so the same prefix holds there.
	const prefix = (await git(repository, ['rev-parse', '--show-prefix'])) ?? '';

	const candidates: { ref: string; rule: BaseRule }[] = [
		{ ref: environment?.baseRef ?? '', rule: 'environment' },
		{ ref: options.baseRef ?? '', rule: 'settings' },
		...(environment
			? [{ ref: await readCheckedOutBranch(repository), rule: 'checked-out' as const }]
			: [
					...REMOTE_BASES.map((ref) => ({ ref, rule: 'remote' as const })),
					{ ref: 'HEAD', rule: 'uncommitted' as const }
				])
	];
	for (const { ref, rule } of candidates) {
		if (
			isRefName(ref) &&
			(await git(checkout, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]))
		) {
			return {
				id: ticketId ?? WORKSPACE_TARGET,
				...(ticketId ? { ticketId } : {}),
				checkout: await realFolder(checkout),
				repository,
				ownFolders: [`${prefix}${options.trackerFolder}/`, `${prefix}.bfast/`],
				base: ref,
				baseRule: rule,
				head
			};
		}
	}
	throw new ReviewTargetError(
		`BFAST could not tell which branch ${ticketId ?? 'this workspace'} should be compared with. Set audit.cloudflare.baseRef in bfast.json.`
	);
}

/** Git's own spelling can differ from the file system's; the agent's file tools compare real paths. */
async function realFolder(folder: string): Promise<string> {
	try {
		return await realpath(folder);
	} catch {
		return folder;
	}
}

/** Whether a path of the change is one of BFAST's own files. */
export function isOwnFile(target: Pick<ReviewTarget, 'ownFolders'>, file: string): boolean {
	return target.ownFolders.some((folder) => file.startsWith(folder));
}

/**
 * One trimmed answer, `undefined` when git says no. A missing git and a stop are
 * not a "no", and throw.
 */
export async function gitLine(
	runner: ProcessRunner,
	cwd: string,
	args: string[],
	signal?: AbortSignal,
	env?: NodeJS.ProcessEnv
): Promise<string | undefined> {
	signal?.throwIfAborted();
	const running = runner({
		executable: 'git',
		// Never the lock: the git extension watches the index.
		args: ['--no-optional-locks', ...args],
		cwd,
		...(env ? { env } : {})
	});
	const stop = (): void => running.cancel();
	signal?.addEventListener('abort', stop, { once: true });
	try {
		return (await running.completed).stdout.replace(/\r?\n$/, '');
	} catch (error) {
		if (error instanceof ProcessError && error.code === 'failed') {
			return undefined;
		}
		if (error instanceof ProcessError && error.code === 'not-installed') {
			throw new ReviewTargetError('A review needs git, and BFAST could not find it on the PATH.');
		}
		throw error;
	} finally {
		signal?.removeEventListener('abort', stop);
	}
}
