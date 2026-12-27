// What a Security Audit looks at: the open workspace folder as it is, or the last
// commit of another branch. docs/audit/full-audit.md §Another branch is the spec.
//
// `vscode`-free, git through an injected `ProcessRunner`.

import * as path from 'path';
import type { ProcessRunner } from '../platform/runProcess';
import { isRefName } from '../settings/auditSettings';
import { gitLine } from './reviewTarget';

export interface AuditTarget {
	/** The workspace folder, where `.bfast/` is. */
	root: string;
	/** The git top level of that folder. */
	repository: string;
	/** Where the audited code is, which every path of a finding is relative to. */
	checkout: string;
	/** The workspace inside the repository, `/`-separated; empty when they are the same. */
	folder: string;
	/** BFAST's own folders in the checkout, each ending in `/`. */
	ownFolders: string[];
	head: string;
	dirty: boolean;
	/** Empty when no branch is checked out. */
	branch: string;
	/** The branch as git names it in full, when it is not the one that is open here. */
	ref?: string;
}

export const LOCAL_BRANCHES = 'refs/heads/';
export const REMOTE_BRANCHES = 'refs/remotes/';

export const isBranchRef = (ref: string): boolean =>
	isRefName(ref) && (ref.startsWith(LOCAL_BRANCHES) || ref.startsWith(REMOTE_BRANCHES));

/** `refs/heads/story/ST-1` → `story/ST-1`, and `refs/remotes/origin/dev` → `origin/dev`. */
export const branchName = (ref: string): string =>
	ref.replace(LOCAL_BRANCHES, '').replace(REMOTE_BRANCHES, '');

/** Nothing to audit, and the sentence that says why. */
export class AuditTargetError extends Error {}

export interface AuditTargetOptions {
	/** Another branch, by its full name. */
	ref?: string;
	/** Makes a commit's code available, and answers the folder. */
	code?: (commit: string) => Promise<string>;
	signal?: AbortSignal;
}

export async function resolveAuditTarget(
	runner: ProcessRunner,
	root: string | undefined,
	trackerFolder: string,
	{ ref, code, signal }: AuditTargetOptions = {}
): Promise<AuditTarget> {
	if (!root) {
		throw new AuditTargetError('Open a workspace folder before running an audit.');
	}
	const git = (cwd: string, ...args: string[]): Promise<string | undefined> =>
		gitLine(runner, cwd, args, signal);
	const commitOf = (name: string): Promise<string | undefined> =>
		git(root, 'rev-parse', '--verify', '--quiet', `${name}^{commit}`);
	const toplevel = await git(root, 'rev-parse', '--show-toplevel');
	if (!toplevel) {
		throw new AuditTargetError('This folder is not a git repository, and an audit records which commit it looked at.');
	}
	const repository = path.normalize(toplevel);
	const [prefix, branch] = await Promise.all([
		git(root, 'rev-parse', '--show-prefix'),
		git(repository, 'symbolic-ref', '--quiet', '--short', 'HEAD')
	]);
	const where = {
		root,
		repository,
		folder: (prefix ?? '').replace(/\/$/, ''),
		ownFolders: [`${prefix ?? ''}${trackerFolder}/`, `${prefix ?? ''}.bfast/`]
	};

	if (ref && ref !== LOCAL_BRANCHES + branch) {
		const head = isBranchRef(ref) ? await commitOf(ref) : undefined;
		if (!head || !code) {
			throw new AuditTargetError(`The branch ${branchName(ref)} is not there any more.`);
		}
		return { ...where, checkout: await code(head), head, dirty: false, branch: branchName(ref), ref };
	}

	const head = await commitOf('HEAD');
	if (!head) {
		throw new AuditTargetError('This repository has no commits yet, and an audit records which one it looked at.');
	}
	const status = await git(repository, 'status', '--porcelain', '--untracked-files=normal');
	return { ...where, checkout: repository, head, dirty: Boolean(status), branch: branch ?? '' };
}
