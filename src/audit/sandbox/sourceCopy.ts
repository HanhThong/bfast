// The code as it goes into a sandbox: what git tracks, and what it does not
// ignore. An ignored `.env` therefore stays behind, and so do the tracker and
// BFAST's own folder. docs/audit/sandbox.md §Secrets is the spec.

import { createHash } from 'crypto';
import { chmod, lstat, mkdir, readFile, readlink, realpath, rm, symlink, writeFile } from 'fs/promises';
import * as path from 'path';
import type { ProcessRunner } from '../../platform/runProcess';
import { gitLine } from '../reviewTarget';

/** Names that usually hold a real secret. Committed ones are copied, so they are said first. */
const SECRET_NAME = /^(\.env.*|.*\.pem|.*\.key|id_(rsa|dsa|ecdsa|ed25519).*|credentials.*)$/i;
const EXAMPLE_NAME = /\.(example|sample|template|dist)$/i;

export function looksSecret(file: string): boolean {
	const name = path.posix.basename(file);
	return SECRET_NAME.test(name) && !EXAMPLE_NAME.test(name) && !/\.pub$/i.test(name);
}

export async function sourceFiles(
	runner: ProcessRunner,
	checkout: string,
	ownFolders: readonly string[],
	signal?: AbortSignal
): Promise<string[]> {
	const listed = await gitLine(
		runner,
		checkout,
		['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
		signal
	);
	if (listed === undefined) {
		throw new Error('git could not list the files of this repository.');
	}
	return [...new Set(listed.split('\0'))]
		.filter((file) => file && !ownFolders.some((folder) => file.startsWith(folder)))
		.sort();
}

export interface SourceCopy {
	/** Of what the checkout holds, which is how a later run knows it looks at the same code. */
	digest: string;
	/** Links that lead out of the repository, which are not in the copy. */
	leftOut: string[];
}

/**
 * Copies `files` into `to`. Symbolic links are copied as links, but for those
 * that lead out of the copy: later steps on this machine open paths in it, and
 * one such link would have them read, or write, a file of the user's. A file
 * deleted but not committed is skipped.
 */
export async function copySource(
	checkout: string,
	files: readonly string[],
	to: string,
	signal?: AbortSignal
): Promise<SourceCopy> {
	const digests = new Array<string>(files.length).fill('');
	const links: { file: string; link: string }[] = [];
	const throughLink = linkedFolders(checkout);
	let next = 0;
	const worker = async (): Promise<void> => {
		while (next < files.length) {
			signal?.throwIfAborted();
			const index = next++;
			const file = files[index];
			// A tracked folder may have become a link on disk. git still lists what
			// was in it, and reading that would follow the link.
			if (await throughLink(path.posix.dirname(file))) {
				continue;
			}
			const from = path.join(checkout, ...file.split('/'));
			const about = await lstat(from).catch(() => undefined);
			if (about?.isSymbolicLink()) {
				const link = await readlink(from);
				links.push({ file, link });
				digests[index] = `l ${file} ${link}`;
			} else if (about?.isFile()) {
				digests[index] = await copyFile(from, file, to, (about.mode & 0o100) !== 0);
			}
			// Anything else is a submodule: its files are another repository's.
		}
	};
	await Promise.all(Array.from({ length: 16 }, worker));
	signal?.throwIfAborted();
	// Last, so that no file is ever written through one.
	const leftOut = await copyLinks(links, to);
	return { digest: digest(digests), leftOut };
}

/** Whether a folder of the checkout is a link, or lies in one. Remembers what it looked at. */
function linkedFolders(checkout: string): (folder: string) => Promise<boolean> {
	const known = new Map<string, Promise<boolean>>([['.', Promise.resolve(false)]]);
	const look = (folder: string): Promise<boolean> => {
		let answer = known.get(folder);
		if (!answer) {
			answer = look(path.posix.dirname(folder)).then(
				async (parent) =>
					parent ||
					((await lstat(path.join(checkout, ...folder.split('/'))).catch(() => undefined))
						?.isSymbolicLink() ??
						false)
			);
			known.set(folder, answer);
		}
		return answer;
	};
	return look;
}

async function copyLinks(
	links: readonly { file: string; link: string }[],
	to: string
): Promise<string[]> {
	const root = await realpath(to);
	const leadsOut = (target: string): boolean => {
		const relative = path.relative(root, target);
		return relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);
	};
	const leftOut: string[] = [];
	const made: { file: string; target: string }[] = [];
	for (const { file, link } of links) {
		const target = path.join(root, ...file.split('/'));
		if (path.isAbsolute(link) || leadsOut(path.resolve(path.dirname(target), link))) {
			leftOut.push(file);
			continue;
		}
		await mkdir(path.dirname(target), { recursive: true });
		await symlink(link, target);
		made.push({ file, target });
	}
	// `a/../..` through a link to a folder can lead somewhere its text does not say.
	for (const { file, target } of made) {
		const real = await realpath(target).catch(() => undefined);
		if (real !== undefined && leadsOut(real)) {
			await rm(target);
			leftOut.push(file);
		}
	}
	return leftOut.sort();
}

function digest(entries: readonly string[]): string {
	return createHash('sha256').update(entries.filter(Boolean).join('\n')).digest('hex');
}

async function copyFile(from: string, file: string, to: string, executable: boolean): Promise<string> {
	const target = path.join(to, ...file.split('/'));
	await mkdir(path.dirname(target), { recursive: true });
	const content = await readFile(from);
	await writeFile(target, content);
	await chmod(target, executable ? 0o755 : 0o644);
	return `${executable ? 'x' : 'f'} ${file} ${createHash('sha256').update(content).digest('hex')}`;
}
