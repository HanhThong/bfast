// lcov, read and written: what a test run covered, file by file.
//
// Hand-rolled for the reason `yaml.ts` is, and forgiving the way
// `historyFile.ts` is: an unknown record type is skipped, a broken line counted,
// and nothing throws. **Totals are always counted** from the line and branch
// records — a report's own `LF`/`LH`/`BRF`/`BRH` are never read, so the figure
// beside a suite and the merged one are the same arithmetic.
//
// Pure and Node-free: the board bundles the types and `percentText`, and
// turning a report's paths into workspace ones is `testing/coverageFile.ts`'s.

/** What one report says about one source file. */
export interface FileCoverage {
	/** As the report names it, until `coverageFile.ts` makes it workspace-relative. */
	path: string;
	/** Line number → how often it ran. */
	lines: Map<number, number>;
	/** `<line>,<block>,<branch>` → how often it was taken; 0 when its line never ran. */
	branches: Map<string, number>;
	/** Function name → its line and how often it was called. Carried, not counted. */
	functions: Map<string, { line?: number; hits: number }>;
}

export interface CoverageCount {
	found: number;
	hit: number;
}

export interface CoverageTotals {
	lines: CoverageCount;
	branches: CoverageCount;
}

export interface ParsedLcov {
	/** One entry per path, in the order first seen; a path listed twice is joined. */
	files: FileCoverage[];
	/** Lines of a known record type that could not be read. */
	broken: number;
}

export function parseLcov(text: string): ParsedLcov {
	const files = new Map<string, FileCoverage>();
	let current: FileCoverage | undefined;
	let broken = 0;

	for (const raw of text.split(/\r?\n/)) {
		const line = raw.trim();
		if (line === 'end_of_record') {
			current = undefined;
			continue;
		}
		const colon = line.indexOf(':');
		if (colon < 0) {
			continue;
		}
		const type = line.slice(0, colon);
		const value = line.slice(colon + 1);
		if (type === 'SF') {
			const path = value.trim();
			if (path.length === 0) {
				broken++;
				current = undefined;
				continue;
			}
			// A record with no `end_of_record` ends here, as it would have there.
			current = files.get(path) ?? emptyFile(path);
			files.set(path, current);
			continue;
		}
		const read = RECORDS[type];
		if (read && (current === undefined || !read(current, value))) {
			broken++;
		}
	}
	return { files: [...files.values()], broken };
}

/** The record types that carry something; each answers whether the line could be read. */
const RECORDS: Record<string, ((file: FileCoverage, value: string) => boolean) | undefined> = {
	// DA:<line>,<hits>[,<checksum>]
	DA(file, value) {
		const [line, hits] = value.split(',');
		const number = lineNumber(line);
		const count = hitCount(hits);
		if (number === undefined || count === undefined) {
			return false;
		}
		add(file.lines, number, count);
		return true;
	},
	// BRDA:<line>,<block>,<branch>,<taken | ->  — the branch may itself hold a comma.
	BRDA(file, value) {
		const last = value.lastIndexOf(',');
		const key = value.slice(0, last);
		const taken = value.slice(last + 1).trim();
		const count = taken === '-' ? 0 : hitCount(taken);
		if (key.split(',').length < 3 || lineNumber(key.split(',')[0]) === undefined || count === undefined) {
			return false;
		}
		add(file.branches, key, count);
		return true;
	},
	// FN:<line>[,<end line>],<name>
	FN(file, value) {
		const match = /^(\d+),(?:\d+,)?(.+)$/.exec(value);
		if (!match) {
			return false;
		}
		const known = file.functions.get(match[2]);
		file.functions.set(match[2], { line: Number(match[1]), hits: known?.hits ?? 0 });
		return true;
	},
	// FNDA:<hits>,<name>
	FNDA(file, value) {
		const comma = value.indexOf(',');
		const count = hitCount(value.slice(0, comma));
		const name = value.slice(comma + 1);
		if (comma < 0 || count === undefined || name.length === 0) {
			return false;
		}
		const known = file.functions.get(name);
		file.functions.set(name, { ...known, hits: (known?.hits ?? 0) + count });
		return true;
	}
};

export function emptyFile(path: string): FileCoverage {
	return { path, lines: new Map(), branches: new Map(), functions: new Map() };
}

/** Adds `other`'s hits to `file`. Both must describe the same version of one source file. */
export function joinFile(file: FileCoverage, other: FileCoverage): void {
	for (const [line, hits] of other.lines) {
		add(file.lines, line, hits);
	}
	for (const [branch, hits] of other.branches) {
		add(file.branches, branch, hits);
	}
	for (const [name, { line, hits }] of other.functions) {
		const known = file.functions.get(name);
		file.functions.set(name, {
			...(known?.line !== undefined ? { line: known.line } : line !== undefined ? { line } : {}),
			hits: (known?.hits ?? 0) + hits
		});
	}
}

export function totalsOf(files: Iterable<FileCoverage>): CoverageTotals {
	const totals: CoverageTotals = { lines: { found: 0, hit: 0 }, branches: { found: 0, hit: 0 } };
	for (const file of files) {
		count(totals.lines, file.lines.values());
		count(totals.branches, file.branches.values());
	}
	return totals;
}

/** lcov again, with the counts recomputed and every file's records in line order. */
export function serializeLcov(files: Iterable<FileCoverage>): string {
	const out: string[] = [];
	for (const file of files) {
		out.push('TN:', `SF:${file.path}`);
		const functions = [...file.functions];
		for (const [name, { line }] of functions) {
			if (line !== undefined) {
				out.push(`FN:${line},${name}`);
			}
		}
		for (const [name, { hits }] of functions) {
			out.push(`FNDA:${hits},${name}`);
		}
		if (functions.length > 0) {
			out.push(`FNF:${functions.length}`, `FNH:${functions.filter(([, { hits }]) => hits > 0).length}`);
		}
		const totals = totalsOf([file]);
		for (const [line, hits] of [...file.lines].sort(([a], [b]) => a - b)) {
			out.push(`DA:${line},${hits}`);
		}
		out.push(`LF:${totals.lines.found}`, `LH:${totals.lines.hit}`);
		for (const [branch, hits] of file.branches) {
			out.push(`BRDA:${branch},${hits}`);
		}
		out.push(`BRF:${totals.branches.found}`, `BRH:${totals.branches.hit}`, 'end_of_record');
	}
	return out.length > 0 ? `${out.join('\n')}\n` : '';
}

/**
 * `74.1%`, rounded **down**: one uncovered line in ten thousand must not read as
 * 100%. `undefined` when there was nothing to cover, which is not 0%.
 */
export function percentText(counted: CoverageCount): string | undefined {
	if (counted.found === 0) {
		return undefined;
	}
	const tenths = Math.floor((counted.hit * 1000) / counted.found);
	return tenths % 10 === 0 ? `${tenths / 10}%` : `${(tenths / 10).toFixed(1)}%`;
}

/** Totals from a JSON file, or `undefined` when they are not totals. */
export function parseTotals(raw: unknown): CoverageTotals | undefined {
	const lines = parseCount(field(raw, 'lines'));
	const branches = parseCount(field(raw, 'branches'));
	return lines && branches ? { lines, branches } : undefined;
}

function parseCount(raw: unknown): CoverageCount | undefined {
	const found = field(raw, 'found');
	const hit = field(raw, 'hit');
	return isCount(found) && isCount(hit) && hit <= found ? { found, hit } : undefined;
}

function isCount(value: unknown): value is number {
	return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function field(raw: unknown, key: string): unknown {
	return typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>)[key] : undefined;
}

function add<K>(counts: Map<K, number>, key: K, hits: number): void {
	counts.set(key, (counts.get(key) ?? 0) + hits);
}

function count(into: CoverageCount, hits: Iterable<number>): void {
	for (const value of hits) {
		into.found++;
		if (value > 0) {
			into.hit++;
		}
	}
}

function lineNumber(text: string | undefined): number | undefined {
	return text !== undefined && /^\d+$/.test(text.trim()) ? Number(text) : undefined;
}

/** A hit count. Some tools write a float for a very hot line; a negative one is a tool's bug. */
function hitCount(text: string | undefined): number | undefined {
	if (text === undefined || text.trim() === '') {
		return undefined;
	}
	const value = Number(text);
	return Number.isFinite(value) ? Math.max(0, Math.round(value)) : undefined;
}
