// The test results store: every recorded run of every test case, and of every
// service's whole suite, filed **outside the tracker** under `tests.resultsFolder` — see
// `testResultsPaths.ts` for the layout and why it is keyed by id.
//
// This is the other history. `history.md` inside a ticket folder records what
// changed about the ticket; a run folder here records what happened when its
// tests ran. They used to share a file — every run appended a `tested` or a
// status entry naming its evidence folder, which sat inside the ticket — and
// the ticket's history read as a test log. Now a run writes here and nothing
// else, and the one thing that still reaches `history.md` is a status the run
// changed, which *is* a change to the ticket.
//
// The `FileTicketStore` posture throughout: reading is forgiving (a folder made
// by hand, a `run.json` that is gone, a results folder that does not exist yet
// all list rather than throw), writing is strict and serialised through a
// queue, and nothing is read through a symbolic link.

import * as vscode from 'vscode';
import type { TestRunFile, TestRunRecord } from '../data/types';
import { suffixFileName } from '../data/trackerPaths';
import {
	evidenceFileName,
	serviceResultsSegments,
	testCaseResultsFolder
} from './testResultsPaths';
import { isServiceId, type SuiteKind } from '../settings/testServices';
import {
	COVERAGE_FILE,
	COVERAGE_HASHES_FILE,
	OUTPUT_FILE,
	parseTestRun,
	RECORD_FILES,
	RUN_FILE,
	runIdFor,
	serializeTestRun,
	startedAtFromRunId,
	TESTS_FILE,
	type NewTestRun,
	type RunFolderEntry
} from './testRunFile';
import { errorMessage } from '../platform/errors';
import { parseTestFiles, summarizeTests, type SuiteTestFile } from '../shared/suiteTests';

/**
 * Everything the store needs from the outside world, read at call time — the
 * `TrackerContext` shape, so it can be built before settings have been read
 * and a test can point it at a scratch folder.
 */
export interface TestResultsContext {
	/** Absolute uri of the results folder, or `undefined` with no workspace open. */
	rootUri(): vscode.Uri | undefined;
	/** The author recorded in each `run.json`. */
	author(): string;
}

/** Thrown when a run is recorded before there is a workspace to file it in. */
export class TestResultsNotConfiguredError extends Error {
	constructor() {
		super('Open a workspace folder before recording a test run.');
		this.name = 'TestResultsNotConfiguredError';
	}
}

/** How many numbered siblings are tried before a name is given up on. */
const MAX_NAME_ATTEMPTS = 10;
/** How far back a report is looked for, so a suite that stopped writing one is let go of. */
const MAX_COVERAGE_LOOKBACK = 20;

/** A filed report, as the merge reads it. */
export interface StoredCoverage {
	/** The run folder's name. */
	run: string;
	/** ISO 8601; absent for a folder not named after a time. */
	startedAt: string | undefined;
	/** The report and its hashes — apart, so finding out that nothing moved reads neither. */
	read(): Promise<{
		lcov: string;
		/** Source path → hash, empty when the file is gone or unreadable. */
		hashes: Record<string, string>;
	}>;
}

/** Whose runs: a test case's, or one suite of a service. */
export type CoverageOwner = { testCase: string } | { service: string; suite: SuiteKind };

export class TestResultsStore {
	/** Serialises writes, so two runs landing at once cannot pick the same folder. */
	private queue: Promise<unknown> = Promise.resolve();

	constructor(private readonly context: TestResultsContext) {}

	/** The results root, for a watcher; `undefined` with no workspace open. */
	rootUri(): vscode.Uri | undefined {
		return this.context.rootUri();
	}

	/**
	 * Where one test case's runs live — `<root>/<testCaseResultsFolder(id)>` —
	 * whether or not it exists yet. The board turns it into the base its
	 * evidence urls resolve against, and `openEvidence` checks a name against it.
	 */
	testCaseFolder(id: string): vscode.Uri | undefined {
		const root = this.context.rootUri();
		return root ? vscode.Uri.joinPath(root, testCaseResultsFolder(id)) : undefined;
	}

	/**
	 * Files one run: the evidence files copied in, then `output.log` and what the
	 * run covered, then `run.json` last — so a folder without one is a write that died, not a
	 * verdict. Creates the folders on first use. Files are copied provider-side
	 * (`workspace.fs.copy`), never read into memory.
	 *
	 * Touches nothing in the tracker: the runner's status write, when the
	 * verdict moves the ticket, is the only thing that does.
	 */
	async addRun(id: string, run: NewTestRun): Promise<TestRunRecord> {
		return this.file([testCaseResultsFolder(id)], id, run);
	}

	/** `addRun` for a service's whole suite, filed under `services/<id>/<kind>/`. */
	async addServiceRun(serviceId: string, kind: SuiteKind, run: NewTestRun): Promise<TestRunRecord> {
		return this.file(suiteSegments(serviceId, kind), `${serviceId} ${kind}`, run);
	}

	/** Files one run in the folder `segments` name, which `owner` is named after in an error. */
	private file(segments: string[], owner: string, run: NewTestRun): Promise<TestRunRecord> {
		return this.write(async () => {
			const folder = await this.writableFolder(segments, owner);

			// The start time names the folder; two runs starting in one millisecond
			// (a test's fake, more likely than a suite) get a numbered sibling.
			const desired = runIdFor(run.startedAt);
			let runId = desired;
			for (let attempt = 2; await this.exists(vscode.Uri.joinPath(folder, runId)); attempt++) {
				if (attempt > MAX_NAME_ATTEMPTS) {
					throw new Error(`Could not find a free run folder name for ${desired}.`);
				}
				runId = `${desired}-${attempt}`;
			}
			const target = vscode.Uri.joinPath(folder, runId);
			await vscode.workspace.fs.createDirectory(target);

			const warnings = [...(run.warnings ?? [])];
			const files: TestRunFile[] = [];
			const taken = new Set<string>(RECORD_FILES);
			for (const source of run.files) {
				let name = evidenceFileName(source);
				for (let attempt = 1; taken.has(name); attempt++) {
					name = suffixFileName(evidenceFileName(source), attempt);
				}
				const copy = vscode.Uri.joinPath(target, name);
				try {
					await vscode.workspace.fs.copy(vscode.Uri.file(source), copy, { overwrite: false });
					taken.add(name);
					const size = (await vscode.workspace.fs.stat(copy)).size;
					files.push({ name, size });
				} catch (error) {
					// The reporter may still be rewriting its folder; one lost file is a
					// warning on the run, not a lost run.
					warnings.push(
						`${source} could not be copied: ${errorMessage(error)}`
					);
				}
			}

			await this.writeFile(target, OUTPUT_FILE, run.output);
			if (run.coverage) {
				await this.writeFile(target, COVERAGE_FILE, run.coverage.lcov);
				await this.writeFile(
					target,
					COVERAGE_HASHES_FILE,
					`${JSON.stringify(run.coverage.hashes, null, 1)}\n`
				);
			}
			if (run.tests) {
				await this.writeFile(target, TESTS_FILE, `${JSON.stringify(run.tests, null, 1)}\n`);
			}
			await this.writeFile(
				target,
				RUN_FILE,
				serializeTestRun({
					startedAt: run.startedAt,
					finishedAt: run.finishedAt,
					outcome: run.outcome,
					exitCode: run.exitCode,
					author: this.context.author(),
					command: run.command,
					...(run.evidencePattern ? { evidencePattern: run.evidencePattern } : {}),
					files,
					...(run.outputTruncated ? { outputTruncated: true } : {}),
					...(warnings.length > 0 ? { warnings } : {}),
					...(run.coverage ? { coverage: run.coverage.totals } : {}),
					...(run.tests ? { tests: summarizeTests(run.tests) } : {})
				})
			);

			// Read back through the same parser the board uses, so what the runner
			// holds is exactly what disk says.
			return this.readRun(target, runId);
		});
	}

	/**
	 * A test case's run folders, newest first — the folder name is the start
	 * time, so a descending sort by name is a sort by time. Only the first
	 * `limit` folders are read; the rest are counted. A read, not queued: what
	 * it finds is whatever is on disk right now.
	 */
	listRuns(
		id: string,
		limit = Number.POSITIVE_INFINITY
	): Promise<{ runs: TestRunRecord[]; total: number }> {
		return this.list([testCaseResultsFolder(id)], limit);
	}

	/** `listRuns` for a service's suite. */
	async listServiceRuns(
		serviceId: string,
		kind: SuiteKind,
		limit = Number.POSITIVE_INFINITY
	): Promise<{ runs: TestRunRecord[]; total: number }> {
		return this.list(suiteSegments(serviceId, kind), limit);
	}

	private async list(
		segments: string[],
		limit: number
	): Promise<{ runs: TestRunRecord[]; total: number }> {
		const folder = await this.readableFolder(segments);
		if (!folder) {
			return { runs: [], total: 0 };
		}
		const names = await this.runFolders(folder);

		const runs: TestRunRecord[] = [];
		for (const name of names.slice(0, Math.max(0, limit))) {
			runs.push(await this.readRun(vscode.Uri.joinPath(folder, name), name));
		}
		return { runs, total: names.length };
	}

	/** The tail of a run's `output.log`; `undefined` when the run or the file is gone. */
	readOutput(
		id: string,
		runId: string,
		maxChars: number
	): Promise<{ text: string; truncated: boolean } | undefined> {
		return this.output([testCaseResultsFolder(id)], runId, maxChars);
	}

	/** `readOutput` for a service's suite. */
	async readServiceOutput(
		serviceId: string,
		kind: SuiteKind,
		runId: string,
		maxChars: number
	): Promise<{ text: string; truncated: boolean } | undefined> {
		return this.output(suiteSegments(serviceId, kind), runId, maxChars);
	}

	/** The tests of one run of a suite; `undefined` when it kept no list of them. */
	async readServiceTests(
		serviceId: string,
		kind: SuiteKind,
		runId: string
	): Promise<SuiteTestFile[] | undefined> {
		return parseTestFiles(await this.recordFile(suiteSegments(serviceId, kind), runId, TESTS_FILE));
	}

	private async output(
		segments: string[],
		runId: string,
		maxChars: number
	): Promise<{ text: string; truncated: boolean } | undefined> {
		const text = await this.recordFile(segments, runId, OUTPUT_FILE);
		if (text === undefined) {
			return undefined;
		}
		return text.length > maxChars
			? { text: text.slice(text.length - maxChars), truncated: true }
			: { text, truncated: false };
	}

	/** One of the files BFAST writes into a run folder, read as text. */
	private async recordFile(
		segments: string[],
		runId: string,
		name: string
	): Promise<string | undefined> {
		const folder = await this.readableFolder(segments);
		if (!folder) {
			return undefined;
		}
		// The same posture as the listing: a symlinked run folder or log is not a run.
		const runEntry = (await this.readDirectory(folder)).find(([entry]) => entry === runId);
		if (!runEntry || runEntry[1] & vscode.FileType.SymbolicLink) {
			return undefined;
		}
		const run = vscode.Uri.joinPath(folder, runId);
		const type = await this.entryType(run, name);
		if (type === undefined || type & vscode.FileType.SymbolicLink) {
			return undefined;
		}
		return this.readFile(run, name);
	}

	/**
	 * What the newest run **that has a report** covered, for the merge. Not simply
	 * the latest run: many tools write no report when a test fails, and one red
	 * run must not take a whole suite out of the project's figure.
	 */
	async latestCoverage(owner: CoverageOwner): Promise<StoredCoverage | undefined> {
		const folder = await this.readableFolder(
			'testCase' in owner
				? [testCaseResultsFolder(owner.testCase)]
				: suiteSegments(owner.service, owner.suite)
		);
		if (!folder) {
			return undefined;
		}
		const names = (await this.runFolders(folder)).slice(0, MAX_COVERAGE_LOOKBACK);
		for (const name of names) {
			const run = vscode.Uri.joinPath(folder, name);
			const type = await this.entryType(run, COVERAGE_FILE);
			if (
				type !== undefined &&
				!(type & vscode.FileType.SymbolicLink) &&
				type & vscode.FileType.File
			) {
				return {
					run: name,
					startedAt: startedAtFromRunId(name.replace(/-\d+$/, '')),
					read: async () => ({
						lcov: (await this.readFile(run, COVERAGE_FILE)) ?? '',
						hashes: parseHashes(await this.readFile(run, COVERAGE_HASHES_FILE))
					})
				};
			}
		}
		return undefined;
	}

	/** The run folders of one owner, newest first: the name is the start time. */
	private async runFolders(folder: vscode.Uri): Promise<string[]> {
		return (await this.readDirectory(folder))
			.filter(([, fileType]) => fileType & vscode.FileType.Directory)
			// A symlinked folder is not a run: following it could leave the store.
			.filter(([, fileType]) => !(fileType & vscode.FileType.SymbolicLink))
			.map(([name]) => name)
			.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
	}

	/**
	 * The folder `segments` name when every one of them is a real directory;
	 * `undefined` when one is absent (no runs yet) or a symbolic link — the
	 * results folder may be pulled from git, and a link anywhere on the way would
	 * point every run's folder — listed, played, opened — somewhere else on the
	 * disk.
	 */
	private async readableFolder(segments: readonly string[]): Promise<vscode.Uri | undefined> {
		let folder = this.context.rootUri();
		for (const name of segments) {
			if (!folder) {
				return undefined;
			}
			const type = await this.entryType(folder, name);
			if (
				type === undefined ||
				type & vscode.FileType.SymbolicLink ||
				!(type & vscode.FileType.Directory)
			) {
				return undefined;
			}
			folder = vscode.Uri.joinPath(folder, name);
		}
		return folder;
	}

	/** The same, for a write: created when absent, refused when one is a link. */
	private async writableFolder(segments: readonly string[], owner: string): Promise<vscode.Uri> {
		let folder = this.context.rootUri();
		if (!folder) {
			throw new TestResultsNotConfiguredError();
		}
		for (const name of segments) {
			const type = await this.entryType(folder, name);
			if (type !== undefined && type & vscode.FileType.SymbolicLink) {
				throw new Error(
					`${owner}'s results folder is a symbolic link; BFAST will not write through it.`
				);
			}
			folder = vscode.Uri.joinPath(folder, name);
		}
		await vscode.workspace.fs.createDirectory(folder);
		return folder;
	}

	private async entryType(folder: vscode.Uri, name: string): Promise<vscode.FileType | undefined> {
		return (await this.readDirectory(folder)).find(([entry]) => entry === name)?.[1];
	}

	/** One run folder, read forgivingly: the listing is the truth, `run.json` annotates it. */
	private async readRun(folder: vscode.Uri, name: string): Promise<TestRunRecord> {
		const entries: RunFolderEntry[] = [];
		for (const [entryName, fileType] of await this.readDirectory(folder)) {
			const kind: RunFolderEntry['kind'] =
				fileType & vscode.FileType.SymbolicLink
					? 'symlink'
					: fileType & vscode.FileType.File
						? 'file'
						: fileType & vscode.FileType.Directory
							? 'directory'
							: 'other';
			let size: number | undefined;
			if (kind === 'file' && !RECORD_FILES.includes(entryName)) {
				try {
					size = (await vscode.workspace.fs.stat(vscode.Uri.joinPath(folder, entryName))).size;
				} catch {
					// Vanished between the listing and the stat; listed without a size.
				}
			}
			entries.push({ name: entryName, kind, ...(size !== undefined ? { size } : {}) });
		}
		return parseTestRun(await this.readFile(folder, RUN_FILE), name, entries);
	}

	private write<T>(operation: () => Promise<T>): Promise<T> {
		const result = this.queue.then(operation, operation);
		this.queue = result.catch(() => undefined);
		return result;
	}

	private async readDirectory(uri: vscode.Uri): Promise<[string, vscode.FileType][]> {
		try {
			return await vscode.workspace.fs.readDirectory(uri);
		} catch {
			return [];
		}
	}

	private async readFile(folder: vscode.Uri, name: string): Promise<string | undefined> {
		try {
			return new TextDecoder().decode(
				await vscode.workspace.fs.readFile(vscode.Uri.joinPath(folder, name))
			);
		} catch {
			return undefined;
		}
	}

	private async writeFile(folder: vscode.Uri, name: string, content: string): Promise<void> {
		await vscode.workspace.fs.writeFile(
			vscode.Uri.joinPath(folder, name),
			new TextEncoder().encode(content)
		);
	}

	private async exists(uri: vscode.Uri): Promise<boolean> {
		try {
			await vscode.workspace.fs.stat(uri);
			return true;
		} catch {
			return false;
		}
	}
}

/**
 * A suite's folder. The id comes from settings, and from a webview message by
 * way of them; it becomes a path here, so it is checked here too.
 */
function suiteSegments(serviceId: string, kind: SuiteKind): string[] {
	if (!isServiceId(serviceId)) {
		throw new Error(`“${serviceId}” is not a service id.`);
	}
	return serviceResultsSegments(serviceId, kind);
}

/** `coverage.json`, read forgivingly: a path with no usable hash is simply not there. */
function parseHashes(text: string | undefined): Record<string, string> {
	try {
		const raw: unknown = JSON.parse(text ?? '');
		return typeof raw === 'object' && raw !== null && !Array.isArray(raw)
			? Object.fromEntries(
					Object.entries(raw).filter((entry): entry is [string, string] => typeof entry[1] === 'string')
				)
			: {};
	} catch {
		return {};
	}
}
