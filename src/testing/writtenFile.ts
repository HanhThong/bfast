// A file a test run was told to write — its coverage, its test report — read
// only when this run wrote it. docs/tests/services.md §Coverage has the rules.
//
// Whether it did is told by looking before and after, not by comparing the
// file's time with the run's: the report has the same name every run, and in a
// batch one command starts milliseconds after the last one wrote it.
//
// No `vscode` import.

import type { Stats } from 'fs';
import * as fs from 'fs/promises';
import * as path from 'path';
import { formatBytes } from './testReport';

/** Read into memory and parsed on the extension host, so far below evidence's own cap. */
export const MAX_WRITTEN_BYTES = 20 * 1024 * 1024;

export type WrittenFile =
	| { text: string }
	/** `absent` is a file that is missing, or left over from an earlier run. */
	| { problem: string; absent: boolean };

/** What a file was before the command ran; `undefined` when there was none. */
export type FileStamp = { size: number; mtimeMs: number } | undefined;

/** Taken right before the command starts, for `readWrittenFile` to compare with. Never rejects. */
export async function stampFile(
	cwd: string,
	/** Relative to `cwd`; `undefined` when the settings name none. */
	file: string | undefined
): Promise<FileStamp> {
	const target = file === undefined ? undefined : await plainFile(cwd, file);
	return target === 'link' ? undefined : target;
}

/** Rejects only when the file cannot be read although it is there. */
export async function readWrittenFile(
	cwd: string,
	/** Relative to `cwd`. */
	file: string,
	before: FileStamp
): Promise<WrittenFile> {
	const target = await plainFile(cwd, file);
	if (target === 'link') {
		return { problem: `${file} is, or is under, a symbolic link and was not read.`, absent: false };
	}
	if (target === undefined) {
		return { problem: `the run wrote no ${file}.`, absent: true };
	}
	if (target.mtimeMs === before?.mtimeMs && target.size === before.size) {
		return { problem: `${file} was not written by this run, and was ignored.`, absent: true };
	}
	if (target.size > MAX_WRITTEN_BYTES) {
		return {
			problem: `${file} is ${formatBytes(target.size)}, over the ${formatBytes(MAX_WRITTEN_BYTES)} cap, and was not read.`,
			absent: false
		};
	}
	return { text: await fs.readFile(path.join(cwd, file), 'utf8') };
}

/**
 * The file's stat, `undefined` when it is not there, `'link'` when any part of
 * its path is a symbolic link: a committed `coverage -> /elsewhere` must not be
 * followed.
 */
async function plainFile(cwd: string, file: string): Promise<FileStamp | 'link'> {
	let current = cwd;
	let stat: Stats | undefined;
	for (const segment of file.split('/')) {
		current = path.join(current, segment);
		try {
			stat = await fs.lstat(current);
		} catch {
			return undefined;
		}
		if (stat.isSymbolicLink()) {
			return 'link';
		}
	}
	return stat?.isFile() ? { size: stat.size, mtimeMs: stat.mtimeMs } : undefined;
}
