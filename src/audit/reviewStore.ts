// Where reviews are kept: `<source repository>/.bfast/security/<target>/<runId>/`.
// docs/audit/review.md §Where a review is kept is the spec.
//
// The folder ignores itself, so a finding cannot be committed by accident, and
// it belongs to the source repository because deleting an environment deletes
// its worktree. `vscode`-free: the source repository can be outside the
// workspace that is open.

import { mkdir, readdir, readFile, rm, writeFile } from 'fs/promises';
import * as path from 'path';
import {
	parseReviewReport,
	type BaseRule,
	type MissingLines,
	type ReviewOutcome,
	type ReviewRecord,
	type ReviewReport
} from './reviewReport';
import { makeSecurityFolder, SECURITY_FOLDER } from './securityFolder';

/** What a Security Audit keeps in the same folder: its runs, and the agents' copy of the skill. */
const NOT_TARGETS = new Set(['audit', 'skill']);

/** Finished runs kept per target; the oldest go first. */
export const MAX_REVIEW_RUNS = 10;

/**
 * How old a folder with no `run.json` must be before it is taken for a run that
 * died: another window may be filling a younger one.
 */
const DEAD_RUN_MS = 24 * 60 * 60_000;

const RUN_FILE = 'run.json';
/** An ISO time with `:` written `-`, which Windows refuses in a name. */
const RUN_ID = /^(\d{4}-\d{2}-\d{2}T\d{2})-(\d{2})-(\d{2}\.\d{3}Z)$/;

export interface StoredReview extends ReviewRecord {
	runId: string;
	folder: string;
}

export class ReviewStore {
	constructor(private readonly repository: () => string | undefined) {}

	/** Makes a run's folder. It is not listed until `finish`. */
	async begin(target: string, at: Date): Promise<{ runId: string; folder: string }> {
		const targetFolder = this.targetFolder(target);
		const root = this.root();
		if (!targetFolder || !root) {
			throw new Error('A review needs a workspace folder.');
		}
		// First, so nothing is ever in a folder that git or somebody else still sees.
		await makeSecurityFolder(root);
		await mkdir(targetFolder, { recursive: true });
		const runId = at.toISOString().replace(/:/g, '-');
		const folder = path.join(targetFolder, runId);
		await mkdir(folder);
		return { runId, folder };
	}

	/** Writes `run.json`, which is what makes the run exist, then drops the oldest. */
	async finish(target: string, folder: string, record: ReviewRecord): Promise<void> {
		await writeFile(path.join(folder, RUN_FILE), `${JSON.stringify(record, undefined, '\t')}\n`);
		await this.prune(target, new Date(record.finishedAt));
	}

	/** Takes back a run that ended without anything worth keeping. */
	async discard(folder: string): Promise<void> {
		await rm(folder, { recursive: true, force: true });
	}

	/** Finished runs of a target, newest first. Never throws. */
	async list(target: string): Promise<StoredReview[]> {
		const targetFolder = this.targetFolder(target);
		const runs: StoredReview[] = [];
		for (const runId of await runIds(targetFolder)) {
			const folder = path.join(targetFolder!, runId);
			const record = parseRecord(await read(path.join(folder, RUN_FILE)));
			if (record) {
				runs.push({ ...record, runId, folder });
			}
		}
		return runs.sort((a, b) => b.runId.localeCompare(a.runId));
	}

	/** The targets that have a folder: ticket ids as folder names, and `workspace`. */
	async targets(): Promise<string[]> {
		const root = this.root();
		try {
			const entries = root ? await readdir(root, { withFileTypes: true }) : [];
			return entries
				.filter((entry) => entry.isDirectory() && !NOT_TARGETS.has(entry.name))
				.map((entry) => entry.name);
		} catch {
			return [];
		}
	}

	async report(run: Pick<StoredReview, 'folder'>): Promise<ReviewReport> {
		return parseReviewReport((await read(path.join(run.folder, 'result.json'))) ?? '');
	}

	private async prune(target: string, now: Date): Promise<void> {
		const targetFolder = this.targetFolder(target);
		const finished = new Set((await this.list(target)).map((run) => run.runId));
		const keep = new Set([...finished].slice(0, MAX_REVIEW_RUNS));
		for (const runId of await runIds(targetFolder)) {
			const stale = finished.has(runId)
				? !keep.has(runId)
				: now.getTime() - startedAt(runId) > DEAD_RUN_MS;
			if (stale) {
				await this.discard(path.join(targetFolder!, runId)).catch(() => undefined);
			}
		}
	}

	private root(): string | undefined {
		const repository = this.repository();
		return repository ? path.join(repository, ...SECURITY_FOLDER.split('/')) : undefined;
	}

	private targetFolder(target: string): string | undefined {
		const root = this.root();
		// The rule test results follow for a rank.
		return root ? path.join(root, target.replace(/#/g, '_')) : undefined;
	}
}

async function runIds(folder: string | undefined): Promise<string[]> {
	try {
		return folder ? (await readdir(folder)).filter((name) => RUN_ID.test(name)) : [];
	} catch {
		return [];
	}
}

function startedAt(runId: string): number {
	return Date.parse(runId.replace(RUN_ID, '$1:$2:$3'));
}

async function read(file: string): Promise<string | undefined> {
	try {
		return await readFile(file, 'utf8');
	} catch {
		return undefined;
	}
}

/** Forgiving about details, strict about the outcome: without one there is no run. */
function parseRecord(text: string | undefined): ReviewRecord | undefined {
	let raw: Partial<Record<keyof ReviewRecord, unknown>>;
	try {
		raw = JSON.parse(text ?? '') as typeof raw;
	} catch {
		return undefined;
	}
	if (typeof raw !== 'object' || raw === null || !isStored(raw.outcome)) {
		return undefined;
	}
	const str = (value: unknown): string => (typeof value === 'string' ? value : '');
	return {
		outcome: raw.outcome,
		...(str(raw.ticketId) ? { ticketId: str(raw.ticketId) } : {}),
		finishedAt: str(raw.finishedAt),
		checkout: str(raw.checkout),
		head: str(raw.head),
		dirty: raw.dirty === true,
		base: str(raw.base),
		baseRule: str(raw.baseRule) as BaseRule,
		missing: Array.isArray(raw.missing)
			? raw.missing.filter(
					(entry): entry is MissingLines =>
						typeof entry?.path === 'string' && typeof entry?.lines === 'number'
				)
			: [],
		...(str(raw.threatModel) ? { threatModel: str(raw.threatModel) } : {}),
		details: str(raw.details),
		skill: str(raw.skill)
	};
}

/** The outcomes that leave a run behind: the three verdicts, and a reply nobody could read. */
export function isStored(outcome: unknown): outcome is ReviewOutcome {
	return (
		outcome === 'passed' ||
		outcome === 'blocked' ||
		outcome === 'incomplete' ||
		outcome === 'not-completed'
	);
}
