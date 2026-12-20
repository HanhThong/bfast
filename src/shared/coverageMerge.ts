// One figure from many reports: which of them still count, and what they add up
// to. docs/tests/services.md §Merged coverage is the spec.
//
// The rule that makes it honest is per file: the newest report says which
// version of a file counts, and another report is used for that file only when
// it was measured on the same source. Hits from before an edit belong to lines
// that have moved, and adding them would count lines that no longer exist.
//
// Pure and Node-free. Reports are added one at a time, in any order, so the
// host never holds more than one of them beside the result.

import {
	emptyFile,
	joinFile,
	totalsOf,
	type CoverageTotals,
	type FileCoverage
} from './coverage';

/** One report, with its paths already the workspace's. */
export interface CoverageReport {
	/** The group it counts for — `unit:api`, `testcases` — several reports may share one. */
	group: string;
	/** ISO 8601. One with no time is older than any that has one. */
	startedAt?: string;
	files: readonly FileCoverage[];
	/** Path → the hash of the source it was measured on. A path without one matches nothing. */
	hashes: Readonly<Record<string, string>>;
}

/** One version of a source file, and the hits of every report measured on it. */
interface Version {
	hash: string | undefined;
	/** The newest of those reports. */
	startedAt: string;
	coverage: FileCoverage;
	/** Whose hits are in it. */
	from: Set<string>;
}

export class CoverageMerge {
	/**
	 * Path → every version measured. All of them are kept until the end: which
	 * one is newest is not known before the last report, and a file that was
	 * edited and put back has two reports on the same code around a third.
	 */
	private readonly files = new Map<string, Version[]>();

	add(report: CoverageReport): void {
		const startedAt = report.startedAt ?? '';
		for (const file of report.files) {
			const hash = report.hashes[file.path];
			const versions = this.files.get(file.path) ?? [];
			this.files.set(file.path, versions);
			const same = versions.find((version) => hash !== undefined && version.hash === hash);
			if (same) {
				joinFile(same.coverage, file);
				same.from.add(report.group);
				same.startedAt = startedAt > same.startedAt ? startedAt : same.startedAt;
				continue;
			}
			const coverage = emptyFile(file.path);
			joinFile(coverage, file);
			versions.push({ hash, startedAt, coverage, from: new Set([report.group]) });
		}
	}

	/** Every file, as its newest version was covered, by path. */
	result(): { coverage: FileCoverage; hash: string | undefined }[] {
		return [...this.files.values()]
			.map((versions) => newest(versions))
			.map(({ coverage, hash }) => ({ coverage, hash }))
			.sort((a, b) => (a.coverage.path < b.coverage.path ? -1 : 1));
	}

	totals(): CoverageTotals {
		return totalsOf(this.result().map(({ coverage }) => coverage));
	}

	/**
	 * How many files a group measured only on code that has changed since, so
	 * that none of its hits on them count. One test case's report may be old
	 * where another's, of the same group, is not.
	 */
	leftOut(group: string): number {
		return [...this.files.values()].filter(
			(versions) =>
				versions.some(({ from }) => from.has(group)) && !newest(versions).from.has(group)
		).length;
	}
}

function newest(versions: readonly Version[]): Version {
	return versions.reduce((best, version) => (version.startedAt > best.startedAt ? version : best));
}

/** One file of the summary. */
export interface CoverageFileFigures extends CoverageTotals {
	path: string;
}

/** One group of reports, with its own figures — not its share of the whole. */
export interface CoverageGroupFigures extends CoverageTotals {
	/** `unit:<service>`, `e2e:<service>`, `testcases:<service>` or `testcases`. */
	group: string;
	/** Files measured on older code than the project's figure uses, so not counted in it. */
	leftOut: number;
}
