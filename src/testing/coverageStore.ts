// The project's coverage: every source's latest report merged into
// `<resultsFolder>/coverage/`, for a scan and for any lcov viewer.
// docs/tests/services.md §Merged coverage is the spec.
//
//   coverage/
//     .gitignore     `*` — both files can be rebuilt, and would conflict on every merge
//     lcov.info      the merged report, for any lcov viewer
//     summary.json   totals, each group's own figures, each file's, and the runs it came from
//
// Worked out when something asks for it, and after a run: `invalidate()` says the
// sources may have moved, and the next scan pays for the look. A look
// that finds the same runs as last time reads no report at all.
//
// No `vscode` import: the results store is a `Pick`, the tracker a function.

import * as fs from 'fs/promises';
import * as path from 'path';
import {
	parseLcov,
	parseTotals,
	serializeLcov,
	totalsOf,
	type CoverageTotals,
	type FileCoverage
} from '../shared/coverage';
import {
	CoverageMerge,
	type CoverageFileFigures,
	type CoverageGroupFigures
} from '../shared/coverageMerge';
import { SUITE_KINDS, testServices } from '../settings/testServices';
import { testsCoverage, type TestsSettings } from '../settings/testsSettings';
import { sourceHash, workspacePath } from './coverageFile';
import type { CoverageOwner, StoredCoverage } from './testResultsStore';

/** Beside the test cases' folders; no ticket id and no service folder can be called this. */
export const COVERAGE_FOLDER = 'coverage';
export const MERGED_REPORT_FILE = 'lcov.info';
export const SUMMARY_FILE = 'summary.json';

export interface CoverageStoreDeps {
	results: { latestCoverage(owner: CoverageOwner): Promise<StoredCoverage | undefined> };
	/** Absolute; `undefined` before there is a workspace. */
	resultsFolder: () => string | undefined;
	workspaceRoot: () => string | undefined;
	settings: () => TestsSettings | undefined;
	/** Every test case in the tracker. Only asked when something measures coverage. */
	testCases: () => Promise<{ id: string; service?: string }[]>;
}

/** `summary.json`, as this file writes and reads it. */
interface CoverageSummary {
	at: string;
	totals: CoverageTotals;
	groups: CoverageGroupFigures[];
	files: (CoverageFileFigures & { hash?: string })[];
	/** Source → the run it was read from. The same list means the same figures. */
	runs: Record<string, string>;
}

export interface CoverageStore {
	/** A source may have moved: look again when next asked. */
	invalidate(): void;
	/** Looks now. Never rejects. */
	refresh(): Promise<void>;
	/** The merged report's path, when there is one. Looks first when it may be old, or not made yet. */
	mergedReport(): Promise<string | undefined>;
	/**
	 * The merged report cut down to one folder, for a tool that sees only that
	 * folder: its files alone, with paths relative to it. A file whose source has
	 * changed since it was measured is left out and counted — its covered lines
	 * may be other lines now. `undefined` when nothing was measured there. Looks
	 * first when the figures may be old.
	 */
	reportFor(
		directory: string
	): Promise<{ lcov: string; at: string; files: number; leftOut: number } | undefined>;
}

export function createCoverageStore(deps: CoverageStoreDeps): CoverageStore {
	/** What `summary.json` holds, read once — a promise, so two askers share the one read. */
	let summary: Promise<CoverageSummary | undefined> | undefined;
	/** The folder it was read from: a changed setting points at another. */
	let readFrom: string | undefined;
	let dirty = true;
	let running: Promise<void> | undefined;

	const folder = (): string | undefined => {
		const root = deps.resultsFolder();
		return root === undefined ? undefined : path.join(root, COVERAGE_FOLDER);
	};

	const current = (): Promise<CoverageSummary | undefined> => {
		const target = folder();
		if (summary === undefined || readFrom !== target) {
			readFrom = target;
			summary = target === undefined ? Promise.resolve(undefined) : readSummary(target);
		}
		return summary;
	};

	const look = async (): Promise<void> => {
		const target = folder();
		const known = await current();
		if (target === undefined) {
			return;
		}
		const sources = await findSources(deps);
		const runs = Object.fromEntries(sources.map(({ key, report }) => [key, report.run]));
		if (sameRuns(known?.runs, runs)) {
			return;
		}

		if (sources.length === 0) {
			// Nothing measures coverage any more; figures nobody can renew are not kept.
			for (const name of [MERGED_REPORT_FILE, SUMMARY_FILE]) {
				await fs.rm(path.join(target, name), { force: true });
			}
			summary = Promise.resolve(undefined);
		} else {
			summary = Promise.resolve(await merge(sources, runs, target));
		}
	};

	const refresh = (): Promise<void> => {
		dirty = true;
		// One look at a time; asks made during one end in one more.
		running ??= (async () => {
			try {
				while (dirty) {
					dirty = false;
					await look();
				}
			} catch {
				// A results folder that cannot be written costs the figures, never a run.
			} finally {
				running = undefined;
			}
		})();
		return running;
	};

	const lookIfOld = async (): Promise<void> => {
		if (dirty || running) {
			await refresh();
		}
	};

	return {
		invalidate() {
			dirty = true;
		},
		refresh,
		async mergedReport() {
			await lookIfOld();
			const target = folder();
			return target !== undefined && (await current()) !== undefined
				? path.join(target, MERGED_REPORT_FILE)
				: undefined;
		},
		async reportFor(directory) {
			await lookIfOld();
			const root = deps.workspaceRoot();
			const target = folder();
			const found = await current();
			if (root === undefined || target === undefined || found === undefined) {
				return undefined;
			}
			const measuredOn = new Map(found.files.map((file) => [file.path, file.hash]));
			const files: FileCoverage[] = [];
			let leftOut = 0;
			for (const file of parseLcov(await fs.readFile(path.join(target, MERGED_REPORT_FILE), 'utf8')).files) {
				const inside = workspacePath(path.join(root, file.path), directory, [directory]);
				if (inside === undefined) {
					continue;
				}
				const hash = measuredOn.get(file.path);
				if (hash === undefined || (await sourceHash(root, file.path)) !== hash) {
					leftOut++;
					continue;
				}
				files.push({ ...file, path: inside });
			}
			return files.length + leftOut === 0
				? undefined
				: { lcov: serializeLcov(files), at: found.at, files: files.length, leftOut };
		}
	};
}

interface Source {
	/** Unique: a suite, or one test case. */
	key: string;
	/** Whose figures it counts towards. */
	group: string;
	report: StoredCoverage;
}

/**
 * Every source's latest run that has a report. Only what the settings still
 * measure: a coverage field that was cleared takes its old reports with it, and
 * so does a service or a ticket that is gone.
 */
async function findSources(deps: CoverageStoreDeps): Promise<Source[]> {
	const settings = deps.settings();
	const wanted: { key: string; group: string; owner: CoverageOwner }[] = [];
	const measured = new Set<string>();
	for (const service of testServices(settings)) {
		for (const suite of SUITE_KINDS) {
			if (service[suite]?.coverage !== undefined) {
				const group = `${suite}:${service.id}`;
				wanted.push({ key: group, group, owner: { service: service.id, suite } });
			}
		}
		if (service.e2e?.coverage !== undefined) {
			measured.add(service.id);
		}
	}
	const project = testsCoverage(settings) !== undefined;
	if (project || measured.size > 0) {
		for (const { id, service } of await deps.testCases()) {
			if (service === undefined ? project : measured.has(service)) {
				wanted.push({
					key: id,
					group: service === undefined ? 'testcases' : `testcases:${service}`,
					owner: { testCase: id }
				});
			}
		}
	}

	const found: Source[] = [];
	for (const { key, group, owner } of wanted) {
		const report = await deps.results.latestCoverage(owner);
		if (report) {
			found.push({ key, group, report });
		}
	}
	return found;
}

async function merge(
	sources: readonly Source[],
	runs: Record<string, string>,
	target: string
): Promise<CoverageSummary> {
	const whole = new CoverageMerge();
	const groups = new Map<string, CoverageMerge>();
	for (const { group, report } of sources) {
		// One report in memory at a time, and a breath between two.
		const { lcov, hashes } = await report.read();
		const parsed = {
			group,
			...(report.startedAt !== undefined ? { startedAt: report.startedAt } : {}),
			files: parseLcov(lcov).files,
			hashes
		};
		whole.add(parsed);
		const own = groups.get(group) ?? new CoverageMerge();
		own.add(parsed);
		groups.set(group, own);
	}

	const files = whole.result();
	const summary: CoverageSummary = {
		at: new Date().toISOString(),
		totals: whole.totals(),
		groups: [...groups].map(([group, own]) => ({
			group,
			...own.totals(),
			leftOut: whole.leftOut(group)
		})),
		files: files.map(({ coverage, hash }) => ({
			path: coverage.path,
			...(hash !== undefined ? { hash } : {}),
			...totalsOf([coverage])
		})),
		runs
	};
	await fs.mkdir(target, { recursive: true });
	if ((await fs.lstat(target)).isSymbolicLink()) {
		throw new Error('The coverage folder is a symbolic link; BFAST will not write through it.');
	}
	await fs.writeFile(path.join(target, '.gitignore'), '*\n');
	await fs.writeFile(
		path.join(target, MERGED_REPORT_FILE),
		serializeLcov(files.map(({ coverage }) => coverage))
	);
	// Last, so a summary always has its report.
	await fs.writeFile(path.join(target, SUMMARY_FILE), `${JSON.stringify(summary, null, 1)}\n`);
	return summary;
}

/** Read forgivingly: a file that is not ours is the same as none, and is written again. */
async function readSummary(target: string): Promise<CoverageSummary | undefined> {
	try {
		const raw = JSON.parse(await fs.readFile(path.join(target, SUMMARY_FILE), 'utf8')) as Partial<CoverageSummary>;
		const totals = parseTotals(raw.totals);
		if (!totals || typeof raw.at !== 'string' || !Array.isArray(raw.files) || !Array.isArray(raw.groups)) {
			return undefined;
		}
		return {
			at: raw.at,
			totals,
			groups: raw.groups.flatMap((entry) => {
				const figures = parseTotals(entry);
				return figures && typeof entry.group === 'string'
					? [{ group: entry.group, ...figures, leftOut: Number(entry.leftOut) || 0 }]
					: [];
			}),
			files: raw.files.flatMap((entry) => {
				const figures = parseTotals(entry);
				return figures && typeof entry.path === 'string'
					? [{ path: entry.path, ...figures, ...(typeof entry.hash === 'string' ? { hash: entry.hash } : {}) }]
					: [];
			}),
			runs: typeof raw.runs === 'object' && raw.runs !== null ? raw.runs : {}
		};
	} catch {
		return undefined;
	}
}

function sameRuns(
	known: Record<string, string> | undefined,
	found: Record<string, string>
): boolean {
	const keys = Object.keys(found);
	return (
		Object.keys(known ?? {}).length === keys.length &&
		keys.every((key) => known?.[key] === found[key])
	);
}
