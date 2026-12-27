// What comes out of an Isolated VM: the results, the journal and what the agent
// says it is doing. docs/audit/isolated-vm.md §The results is the spec.
//
// Whoever took the machine over writes these, so nothing here is believed: not a
// name, not a size, not that a file only grew. Files are written under the run's
// folder and nowhere else, and never over one of BFAST's own.
//
// `vscode`-free.

import { mkdir, open, rename, writeFile } from 'fs/promises';
import * as path from 'path';

/** The parts of a machine that are looked at. `claude` is Claude Code's record of its sessions. */
export const RESULT_ROOTS = ['run', 'journal', 'claude'] as const;
export type ResultRoot = (typeof RESULT_ROOTS)[number];

export interface ListedFile {
	root: ResultRoot;
	/** `/`-separated, relative to its root. */
	file: string;
	size: number;
	time: number;
}

/** A piece to fetch, and as the machine answers it. */
export interface Piece {
	root: ResultRoot;
	file: string;
	from: number;
}

/** Where Claude Code's record of an audit in a machine is kept, inside the run's folder. */
export const SESSIONS_FOLDER = 'sessions';

const MOST_FILES = 5_000;
/** A log is taken up to here. Another file is of no use without its end, so a bigger one stays there. */
const MOST_FILE = 32 * 1024 * 1024;
/** Fetched in one look, so that a long record does not hold the screen up. A bigger file has a look to itself. */
const MOST_AT_ONCE = 16 * 1024 * 1024;

/** How much of this computer's disk one run may take, in bytes. */
export interface Limits {
	all: number;
	/** Of that, what only the results and the journal may use. */
	spare: number;
}
const LIMITS: Limits = { all: 512 * 1024 * 1024, spare: 128 * 1024 * 1024 };

/** What an audit is for. The rest of what an agent leaves in its folder can be anything. */
const RESULTS = ['findings.json', 'coverage-ledger.json', 'if-proven.json', 'REPORT.md', 'architecture.md'];
const OVER = 'run-metadata.json';

/** BFAST's own, which the agent has no business in. `audit.json` decides what a run is. */
const OWN = /^(audit\.json|prompt\.md|replays\.jsonl|sandbox|replays|fix|sessions)(\/|$)/i;
const SEGMENT = /^(?!\.{1,2}$)[^\x00-\x1f\x7f\\/:*?"<>|]{1,200}$/;

/** Whether a name from the machine may be a file under the run's folder. */
export function isPlainPath(file: string): boolean {
	const segments = file.split('/');
	return file.length <= 600 && segments.length <= 10 && segments.every((segment) => SEGMENT.test(segment) && !/[. ]$/.test(segment));
}

/** Where a file goes, relative to the run's folder, or `undefined` when it is not taken. */
export function placeOf({ root, file }: Pick<ListedFile, 'root' | 'file'>): string | undefined {
	if (!isPlainPath(file)) {
		return undefined;
	}
	switch (root) {
		case 'run':
			return OWN.test(file) ? undefined : file;
		case 'journal':
			return `sandbox/${file}`;
		case 'claude':
			return /\.(jsonl|meta\.json)$/.test(file) ? `${SESSIONS_FOLDER}/${file}` : undefined;
	}
}

/** Never throws: an answer that cannot be read is an empty one. */
export function parseListing(text: string): ListedFile[] {
	let raw: unknown;
	try {
		raw = JSON.parse(text);
	} catch {
		return [];
	}
	const whole = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
	return (Array.isArray(raw) ? raw : [])
		.slice(0, MOST_FILES * RESULT_ROOTS.length)
		.flatMap((entry: Partial<ListedFile> | null) =>
			entry &&
			RESULT_ROOTS.includes(entry.root as ResultRoot) &&
			typeof entry.file === 'string' &&
			whole(entry.size) &&
			whole(entry.time)
				? [{ root: entry.root as ResultRoot, file: entry.file, size: entry.size, time: entry.time }]
				: []
		);
}

interface Known {
	size: number;
	time: number;
	/** How much of it is here. */
	have: number;
}

type Asked = Piece & { most: number };

/** Keeps a run's folder up to date with the machine. One for each run. */
export class ResultFiles {
	private readonly known = new Map<string, Known>();
	private tooBig: string[] = [];

	constructor(
		private readonly folder: string,
		private readonly limits = LIMITS
	) {}

	/** What stays in the machine because it is too big, as of the last look. */
	get leftOut(): readonly string[] {
		return this.tooBig;
	}

	/** What to fetch now, the most important first. */
	wanted(listing: readonly ListedFile[]): Asked[] {
		const asked: Asked[] = [];
		this.tooBig = [];
		let left = MOST_AT_ONCE;
		let all = [...this.known.values()].reduce((sum, { have }) => sum + have, 0);
		for (const entry of [...listing].sort((a, b) => rank(a) - rank(b) || a.size - b.size)) {
			const place = placeOf(entry);
			if (place === undefined) {
				continue;
			}
			const known = this.known.get(place);
			const log = grows(place);
			const size = Math.min(entry.size, MOST_FILE);
			if (known?.size === entry.size && known.time === entry.time && (!log || known.have >= size)) {
				continue;
			}
			// A log only grows, and one of a long audit is not fetched whole every second.
			const from = known && log && entry.size >= known.have ? known.have : 0;
			const more = size - (known?.have ?? 0);
			const room = this.limits.all - (rank(entry) > rank({ root: 'run', file: OVER }) ? this.limits.spare : 0);
			if ((!log && entry.size > MOST_FILE) || all + more > room) {
				this.tooBig.push(place);
				continue;
			}
			const most = log ? Math.min(size - from, left) : size;
			// Whatever comes after one that has to wait waits as well: that is how the order holds.
			if (asked.length > 0 && (left <= 0 || most > left)) {
				break;
			}
			asked.push({ root: entry.root, file: entry.file, from, most });
			left -= most;
			all += more;
		}
		return asked;
	}

	/** Writes down what was fetched, and answers which of it came. */
	async take(listing: readonly ListedFile[], asked: readonly Asked[], answer: string): Promise<ListedFile[]> {
		const came: ListedFile[] = [];
		for (const { root, file, from, content } of parsePieces(answer)) {
			const piece = asked.find((entry) => isSame(entry, { root, file }) && entry.from === from);
			const about = listing.find((entry) => isSame(entry, { root, file }));
			const place = piece && placeOf(piece);
			if (
				!piece ||
				!about ||
				place === undefined ||
				content.length > piece.most ||
				// Shorter by now than it was listed: the next look sees what it is.
				(content.length === 0 && piece.most > 0)
			) {
				continue;
			}
			const target = path.join(this.folder, ...place.split('/'));
			try {
				await mkdir(path.dirname(target), { recursive: true });
				await (piece.from > 0 ? writeAt(target, content, piece.from) : writeWhole(target, content));
			} catch (error) {
				// How much of it is there is not known any more, so it is fetched from the start.
				this.known.delete(place);
				throw error;
			}
			this.known.set(place, { size: about.size, time: about.time, have: piece.from + content.length });
			came.push(about);
		}
		return came;
	}
}

export const isSame = (a: Pick<ListedFile, 'root' | 'file'>, b: Pick<ListedFile, 'root' | 'file'>): boolean =>
	a.root === b.root && a.file === b.file;

/**
 * What comes first. That an audit is over comes after what it is about, since
 * the tab reads the files as they land, and before what an audit can do without.
 */
function rank({ root, file }: Pick<ListedFile, 'root' | 'file'>): number {
	switch (root) {
		case 'run':
			return file === OVER ? 2 : RESULTS.includes(file) ? 0 : 4;
		case 'journal':
			return 1;
		case 'claude':
			return 3;
	}
}

/** Whole or not at all: the tab may be reading it. */
async function writeWhole(target: string, content: Buffer): Promise<void> {
	const partial = `${target}.partial`;
	await writeFile(partial, content);
	await rename(partial, target);
}

/** Where it belongs and not at the end, so that what is written twice is there once. */
async function writeAt(target: string, content: Buffer, from: number): Promise<void> {
	const file = await open(target, 'r+');
	try {
		await file.write(content, 0, content.length, from);
	} finally {
		await file.close();
	}
}

const grows = (place: string): boolean => place.endsWith('.jsonl') || place.startsWith('sandbox/log/');

/** The answer of `files.cjs read`: a line of JSON for each piece. */
function parsePieces(answer: string): (Piece & { content: Buffer })[] {
	return answer.split('\n').flatMap((line) => {
		try {
			const raw = JSON.parse(line) as Partial<Record<keyof Piece | 'content', unknown>> | null;
			return raw && typeof raw.content === 'string'
				? [
						{
							root: raw.root as ResultRoot,
							file: String(raw.file),
							from: Number(raw.from),
							content: Buffer.from(raw.content, 'base64')
						}
					]
				: [];
		} catch {
			return [];
		}
	});
}
