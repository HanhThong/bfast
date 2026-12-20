// The lcov file a test run wrote, taken into its run folder: read under the
// evidence rules, and rewritten so that what is filed means the same thing to
// everything that reads it later. docs/tests/services.md §Coverage is the spec.
//
// Rewritten rather than copied, for two reasons. A report's paths are relative
// to whatever folder the command ran in, and two services can both report
// `src/main.ts`. And line numbers only mean something beside the source they
// were measured on, so each file's hash is taken with it — which is what lets a
// merge tell last week's report from one on today's code.
//
// No `vscode` import.

import { createHash } from 'crypto';
import * as fs from 'fs/promises';
import * as path from 'path';
import { errorMessage } from '../platform/errors';
import {
	joinFile,
	parseLcov,
	serializeLcov,
	totalsOf,
	type CoverageTotals,
	type FileCoverage
} from '../shared/coverage';
import { readWrittenFile, type FileStamp } from './writtenFile';

/** A run's coverage as it is filed. */
export interface RunCoverage {
	/** `coverage.lcov`: workspace-relative paths, forward slashes. */
	lcov: string;
	/** `coverage.json`: each of those paths → the hash of the source it was measured on. */
	hashes: Record<string, string>;
	totals: CoverageTotals;
}

export interface CoverageRequest {
	/** Absolute. Paths are rewritten relative to it, and nothing outside it is kept. */
	workspaceRoot: string;
	/** Absolute: the folder the command ran in. */
	cwd: string;
	/** The configured file, relative to `cwd`. */
	file: string;
	/** The file as it was before the command ran: `stampFile`. */
	before: FileStamp;
	/**
	 * The run may well have written none: it failed, or it ran one test case with
	 * a setting that describes the whole suite. Then a file that is missing, or
	 * left over from before, is not worth a warning.
	 */
	optional: boolean;
}

/**
 * Two runs at once write the same file, and the second one's overwrites the
 * first's before it is read. A warning, never a refusal — the evidence rule.
 */
export function coverageOverlapWarning(concurrency: number): string {
	return (
		`⚠ A coverage file is set and tests.concurrency is ${concurrency}: two runs that write the same ` +
		'file may each record the other’s.\n'
	);
}

/** Never rejects: whatever is wrong with the file is a sentence on the run, not its outcome. */
export async function takeCoverage(
	request: CoverageRequest
): Promise<{ coverage?: RunCoverage; warnings: string[] }> {
	const { cwd, file } = request;
	try {
		const written = await readWrittenFile(cwd, file, request.before);
		if ('problem' in written) {
			return {
				warnings: written.absent && request.optional ? [] : [`Coverage: ${written.problem}`]
			};
		}

		const parsed = parseLcov(written.text);
		if (parsed.files.length === 0) {
			return { warnings: [`Coverage: ${file} is not an lcov report.`] };
		}
		const { files, hashes, dropped } = await toWorkspace(parsed.files, request);
		const warnings: string[] = [];
		if (dropped.length > 0) {
			warnings.push(
				`Coverage: ${dropped.length} ${dropped.length === 1 ? 'file' : 'files'} in ${file} left out — ` +
					`not a file of this workspace (${dropped[0]}${dropped.length > 1 ? ', …' : ''}).`
			);
		}
		if (parsed.broken > 0) {
			warnings.push(
				`Coverage: ${parsed.broken} ${parsed.broken === 1 ? 'line' : 'lines'} of ${file} could not be read.`
			);
		}
		return files.length === 0
			? { warnings }
			: { coverage: { lcov: serializeLcov(files), hashes, totals: totalsOf(files) }, warnings };
	} catch (error) {
		return { warnings: [`Coverage: ${file} could not be read: ${errorMessage(error)}`] };
	}
}

/** How many source files are read at once while hashing. */
const HASH_BATCH = 32;

async function toWorkspace(
	reported: readonly FileCoverage[],
	{ workspaceRoot, cwd }: CoverageRequest
): Promise<{ files: FileCoverage[]; hashes: Record<string, string>; dropped: string[] }> {
	// A tool reports absolute paths as the OS resolves them, and the folder VS
	// Code was opened on may itself be reached through a link.
	const roots = [workspaceRoot, await fs.realpath(workspaceRoot).catch(() => workspaceRoot)];
	const files = new Map<string, FileCoverage>();
	const hashes: Record<string, string> = {};
	const dropped: string[] = [];
	for (let start = 0; start < reported.length; start += HASH_BATCH) {
		const batch = reported.slice(start, start + HASH_BATCH);
		const read = await Promise.all(
			batch.map(async (file) => {
				const relative = workspacePath(file.path, cwd, roots);
				const hash = relative === undefined ? undefined : await sourceHash(workspaceRoot, relative);
				return { file, relative, hash };
			})
		);
		for (const { file, relative, hash } of read) {
			if (relative === undefined || hash === undefined) {
				dropped.push(file.path);
			} else {
				// `src/a.ts` and `./src/a.ts` are one file once both are resolved.
				const known = files.get(relative);
				if (known) {
					joinFile(known, file);
				} else {
					files.set(relative, { ...file, path: relative });
				}
				hashes[relative] = hash;
			}
		}
	}
	return { files: [...files.values()], hashes, dropped };
}

/**
 * A report's path as a workspace-relative one with forward slashes, or
 * `undefined` when it is outside every root. `paths` is injected so a test can
 * hold Windows' rules on any machine.
 */
export function workspacePath(
	reported: string,
	cwd: string,
	roots: readonly string[],
	paths: path.PlatformPath = path
): string | undefined {
	// A tool writes the separator of the machine it ran on; `/` works on both.
	const absolute = paths.resolve(cwd, paths.sep === '\\' ? reported : reported.replace(/\\/g, '/'));
	for (const root of roots) {
		const relative = paths.relative(root, absolute);
		const outside =
			relative === '' ||
			relative === '..' ||
			relative.startsWith(`..${paths.sep}`) ||
			// Another drive, on Windows.
			paths.isAbsolute(relative);
		if (!outside) {
			return relative.split(paths.sep).join('/');
		}
	}
	return undefined;
}

/**
 * A source file's content, hashed — `undefined` when there is no such file.
 * Line endings are ignored: a checkout with `autocrlf` is the same code.
 */
export async function sourceHash(
	workspaceRoot: string,
	relative: string
): Promise<string | undefined> {
	try {
		const bytes = await fs.readFile(path.join(workspaceRoot, relative));
		return createHash('sha1')
			.update(bytes.toString('latin1').replace(/\r\n/g, '\n'), 'latin1')
			.digest('hex');
	} catch {
		return undefined;
	}
}
