// The tests inside one run of a suite, and the tree the board draws of them.
// docs/tests/services.md §The tests of a suite is the spec.
//
// Read from the JUnit report by `testing/junitReport.ts`, filed in the run
// folder as `tests.json`, and bundled into the board: no `vscode` and no
// `node:` import.

export type SuiteTestOutcome = 'passed' | 'failed' | 'skipped';

export interface SuiteTest {
	/**
	 * As the tool reports it, the blocks around it included: `app > answers
	 * /health`. No two tests of a file share one: see `nameApart` in `junitReport.ts`.
	 */
	name: string;
	outcome: SuiteTestOutcome;
	ms?: number;
	/** Why it failed: the first lines of it. */
	message?: string;
	/** The line of the test's own file it failed on. */
	line?: number;
}

export interface SuiteTestFile {
	/** Relative to the service's folder, forward slashes — or whatever the tool grouped by. */
	path: string;
	/** `path` is a package, a class or a title, so there is nothing to open. */
	noSource?: boolean;
	tests: SuiteTest[];
}

export interface SuiteTestRef {
	file: string;
	name: string;
}

/** What `run.json` keeps of them, so a list of runs reads no `tests.json`. */
export interface SuiteTestCounts {
	total: number;
	failed: number;
	skipped: number;
	/** The first `MAX_FAILING` failed ones. */
	failing: SuiteTestRef[];
	/**
	 * Every passed one, as its `testId`, run together. With `failing` it is what
	 * gives one test a history: one that is in neither was skipped, or was not
	 * there yet. Absent past `MAX_PASSED_IDS`.
	 */
	passedIds?: string;
}

export const MAX_FAILING = 50;
export const MAX_PASSED_IDS = 20_000;
const TEST_ID_CHARS = 5;
/** Past this the tree stops and says how many more there are. */
export const MAX_TREE_ROWS = 500;

export function countTests(files: readonly SuiteTestFile[]): SuiteTestCounts {
	const counts: SuiteTestCounts = { total: 0, failed: 0, skipped: 0, failing: [] };
	for (const file of files) {
		for (const test of file.tests) {
			counts.total++;
			if (test.outcome === 'skipped') {
				counts.skipped++;
			} else if (test.outcome === 'failed') {
				counts.failed++;
				if (counts.failing.length < MAX_FAILING) {
					counts.failing.push({ file: file.path, name: test.name });
				}
			}
		}
	}
	return counts;
}

/** What a run keeps of its tests: the counts, and which passed. */
export function summarizeTests(files: readonly SuiteTestFile[]): SuiteTestCounts {
	const counts = countTests(files);
	if (counts.total - counts.failed - counts.skipped > MAX_PASSED_IDS) {
		return counts;
	}
	const passedIds = files
		.flatMap(({ path, tests }) =>
			tests.filter(({ outcome }) => outcome === 'passed').map(({ name }) => testId({ file: path, name }))
		)
		.join('');
	return { ...counts, passedIds };
}

/**
 * A test as five characters — FNV-1a, cut to base 36 — so that a run of a
 * thousand tests says which passed in 5 KB. Two tests sharing one is a chance in
 * sixty million, and costs one wrong mark in a list of old runs.
 */
function testId({ file, name }: SuiteTestRef): string {
	let hash = 0x811c9dc5;
	for (const char of `${file}\n${name}`) {
		hash = Math.imul(hash ^ char.codePointAt(0)!, 0x01000193);
	}
	return ((hash >>> 0) % 36 ** TEST_ID_CHARS).toString(36).padStart(TEST_ID_CHARS, '0');
}

/** `115 passed`, `2 of 115 failed`, `53 passed · 2 skipped`. */
export function countSentence({ total, failed, skipped }: SuiteTestCounts): string {
	const passed = total - failed - skipped;
	return [
		failed > 0 ? `${failed} of ${total} failed` : `${passed} passed`,
		...(skipped > 0 ? [`${skipped} skipped`] : [])
	].join(' · ');
}

/** Read back from `run.json`, which may have come from git: anything unusable is no counts. */
export function parseTestCounts(raw: unknown): SuiteTestCounts | undefined {
	if (typeof raw !== 'object' || raw === null) {
		return undefined;
	}
	const { total, failed, skipped, failing, passedIds } = raw as Record<string, unknown>;
	const count = (value: unknown): value is number =>
		typeof value === 'number' && Number.isInteger(value) && value >= 0;
	if (!count(total) || !count(failed) || !count(skipped) || failed + skipped > total) {
		return undefined;
	}
	return {
		total,
		failed,
		skipped,
		failing: (Array.isArray(failing) ? failing : []).filter(
			(ref): ref is SuiteTestRef => typeof ref?.file === 'string' && typeof ref?.name === 'string'
		),
		...(typeof passedIds === 'string' ? { passedIds } : {})
	};
}

/** `tests.json`, read the same way. */
export function parseTestFiles(text: string | undefined): SuiteTestFile[] | undefined {
	try {
		const raw: unknown = JSON.parse(text ?? '');
		return Array.isArray(raw)
			? raw.flatMap((file): SuiteTestFile[] =>
					typeof file?.path === 'string' && Array.isArray(file.tests)
						? [
								{
									path: file.path,
									...(file.noSource === true ? { noSource: true } : {}),
									tests: file.tests.filter(isTest)
								}
							]
						: []
				)
			: undefined;
	} catch {
		return undefined;
	}
}

function isTest(test: Partial<SuiteTest> | null): test is SuiteTest {
	return (
		typeof test?.name === 'string' &&
		(test.outcome === 'passed' || test.outcome === 'failed' || test.outcome === 'skipped')
	);
}

/**
 * How one test did in a run, as far as `run.json` alone can say. `undefined` when
 * it did not run then, or the run kept too little to tell.
 */
export function outcomeIn(
	counts: SuiteTestCounts | undefined,
	ref: SuiteTestRef
): 'passed' | 'failed' | undefined {
	if (counts === undefined) {
		return undefined;
	}
	if (counts.failing.some(({ file, name }) => file === ref.file && name === ref.name)) {
		return 'failed';
	}
	const id = testId(ref);
	for (let at = 0; at < (counts.passedIds?.length ?? 0); at += TEST_ID_CHARS) {
		if (counts.passedIds!.startsWith(id, at)) {
			return 'passed';
		}
	}
	return undefined;
}

/** One line of the tree: a folder, a file, or a test. */
export type SuiteTreeRow =
	| {
			kind: 'folder' | 'file';
			/** Its path, which is also its key. */
			path: string;
			label: string;
			depth: number;
			open: boolean;
			total: number;
			failed: number;
	  }
	| { kind: 'test'; file: string; test: SuiteTest; depth: number };

export interface SuiteTreeOptions {
	filter: 'failed' | 'all';
	/** Matched against the file and the test's name. */
	query: string;
	/** What was opened or closed by hand, by path. */
	open: Readonly<Record<string, boolean>>;
}

interface Folder {
	path: string;
	label: string;
	folders: Map<string, Folder>;
	files: { file: SuiteTestFile; tests: SuiteTest[] }[];
}

/**
 * Folder → file → test, the folders that hold a single thing joined to it
 * (`modules/quizzes/domain/`). A folder's and a file's counts are always of
 * everything in them, whatever is shown. A filter or a search opens what it found.
 */
export function suiteTree(
	files: readonly SuiteTestFile[],
	{ filter, query, open }: SuiteTreeOptions
): { rows: SuiteTreeRow[]; more: number } {
	const needle = query.trim().toLowerCase();
	const root: Folder = { path: '', label: '', folders: new Map(), files: [] };
	for (const file of files) {
		const tests = file.tests.filter(
			(test) =>
				(filter === 'all' || test.outcome === 'failed') &&
				(needle === '' || `${file.path} ${test.name}`.toLowerCase().includes(needle))
		);
		if (tests.length === 0) {
			continue;
		}
		let at = root;
		for (const name of file.path.split('/').slice(0, -1)) {
			// An absolute path's first name is empty, and is a folder like any other.
			const path = at === root ? name : `${at.path}/${name}`;
			const next = at.folders.get(name) ?? { path, label: name, folders: new Map(), files: [] };
			at.folders.set(name, next);
			at = next;
		}
		at.files.push({ file, tests });
	}

	const found = needle !== '' || filter === 'failed';
	const rows: SuiteTreeRow[] = [];
	const walk = (folder: Folder, depth: number): void => {
		for (const child of folder.folders.values()) {
			const shown = joined(child);
			const inside = countTests(files.filter(({ path }) => path.startsWith(`${shown.path}/`)));
			// The top level is open: one closed row says nothing of what there is.
			const isOpen = open[shown.path] ?? (found || depth === 0);
			rows.push({
				kind: 'folder',
				path: shown.path,
				label: `${shown.label}/`,
				depth,
				open: isOpen,
				total: inside.total,
				failed: inside.failed
			});
			if (isOpen) {
				walk(shown, depth + 1);
			}
		}
		for (const { file, tests } of folder.files) {
			const all = countTests([file]);
			const isOpen = open[file.path] ?? found;
			rows.push({
				kind: 'file',
				path: file.path,
				label: file.path.split('/').pop() ?? file.path,
				depth,
				open: isOpen,
				total: all.total,
				failed: all.failed
			});
			if (isOpen) {
				for (const test of tests) {
					rows.push({ kind: 'test', file: file.path, test, depth: depth + 1 });
				}
			}
		}
	};
	walk(root, 0);
	return { rows: rows.slice(0, MAX_TREE_ROWS), more: Math.max(0, rows.length - MAX_TREE_ROWS) };
}

function joined(folder: Folder): Folder {
	let at = folder;
	while (at.files.length === 0 && at.folders.size === 1) {
		const [only] = at.folders.values();
		at = { ...only, label: `${at.label}/${only.label}` };
	}
	return at;
}
