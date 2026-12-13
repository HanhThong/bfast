// The `vscode` half of technical design documents: reading and writing the
// `.mdx` files that sit beside a ticket's own content file.
//
// A seam of its own rather than more of `TicketWriter`, for the reason
// `TestResultsStore` is one: a design document is not a ticket, and a remote
// tracker's store would have nothing to say about one. `TicketStore` and `TicketWriter` are
// untouched, so `MockTicketStore` and any future backend stay valid.
//
// Everything it writes goes through a promise queue of its own, the
// `FileTicketStore.write` shape — including the `recordNote` that files the
// history entry. Both in one operation is not tidiness: split across two queues
// there would be a window in which neither store reports being busy, and the
// tracker watcher would rescan the tree mid-write.

import * as vscode from 'vscode';
import {
	compareDesigns,
	designFileName,
	designId,
	designOutput,
	htmlFileName,
	nextDesignOrdinal,
	parseDesignDocument,
	parseDesignFileName,
	resolveStyle,
	serializeDesignDocument,
	styleInSentence,
	type DesignDocument,
	type DesignStyle,
	type DesignSummary
} from './designDocument';
import { pageLogEntry } from './uiDesign';
import { deleteFolder } from '../data/fileTicketStore';
import { TicketConflictError, type WritableTicketStore } from '../data/ticketStore';
import type { TicketSummary } from '../data/types';

/** Raised when a ticket cannot carry design documents, or cannot be found. */
export class DesignNotAllowedError extends Error {}

/**
 * What the store needs from the world, read **at call time** so construction
 * order in `activate()` does not matter — the `TrackerContext` posture.
 */
export interface DesignContext {
	/**
	 * Every style a board offers, built-in ones included. Asynchronous because
	 * a style is declared by a design skill, and skills are files read on demand.
	 */
	styles(): Promise<readonly DesignStyle[]>;
	/** Name stamped on the history entry a write files. */
	author(): string;
}

export class DesignStore {
	private queue: Promise<unknown> = Promise.resolve();
	private writing = 0;

	constructor(
		private readonly tickets: WritableTicketStore,
		private readonly context: DesignContext
	) {}

	/**
	 * Whether a write of ours is in flight, for the tracker watcher's `isBusy`.
	 *
	 * Note what this does *not* buy: an fs event routinely lands after the flag
	 * has cleared, so a design save still usually costs one refresh. That is
	 * wanted — it is how a board in another window, or an editor tab open on the
	 * `.mdx`, learns the document changed.
	 */
	get isWriting(): boolean {
		return this.writing > 0;
	}

	/** Every style a document can be created in — the board's "+" menu. */
	styles(): Promise<readonly DesignStyle[]> {
		return this.context.styles();
	}

	/** Every design document on a ticket, in tab order. Never throws. */
	async list(ticketId: string): Promise<DesignSummary[]> {
		const folder = await this.tickets.folderUri?.(ticketId);
		if (!folder) {
			return [];
		}

		const styles = await this.context.styles();
		const designs: DesignSummary[] = [];
		const entries = await readDirectory(folder);
		const files = new Set(
			entries.filter(([, type]) => type & vscode.FileType.File).map(([name]) => name)
		);
		for (const name of files) {
			if (!parseDesignFileName(name)) {
				continue;
			}
			const text = await readFile(vscode.Uri.joinPath(folder, name));
			const document = parseDesignDocument(text ?? '', name, ticketId, styles);
			if (document) {
				designs.push(withPage(toSummary(document), styles, (page) => files.has(page)));
			}
		}

		return designs.sort((a, b) => compareDesigns(styles, a, b));
	}

	/** One design document, or `undefined` when it is gone. */
	async get(ticketId: string, id: string): Promise<DesignDocument | undefined> {
		const found = await this.locate(ticketId, id);
		if (!found) {
			return undefined;
		}
		const text = await readFile(vscode.Uri.joinPath(found.folder, found.fileName));
		if (text === undefined) {
			return undefined;
		}
		const styles = await this.context.styles();
		const document = parseDesignDocument(text, found.fileName, ticketId, styles);
		if (!document) {
			return undefined;
		}
		const page = htmlFileName(found.fileName);
		const exists = await isFile(vscode.Uri.joinPath(found.folder, page));
		return withPage(document, styles, () => exists);
	}

	/**
	 * Where an HTML style's approved page is, or would be. The `.html` beside
	 * the `.mdx`, same stem — `undefined` when the document is gone or its
	 * style draws markdown.
	 */
	async pageUri(ticketId: string, id: string): Promise<vscode.Uri | undefined> {
		const found = await this.locate(ticketId, id);
		if (!found) {
			return undefined;
		}
		const styles = await this.context.styles();
		const parsed = parseDesignFileName(found.fileName);
		if (!parsed || designOutput(resolveStyle(styles, parsed.prefix)) !== 'html') {
			return undefined;
		}
		return vscode.Uri.joinPath(found.folder, htmlFileName(found.fileName));
	}

	/** The approved page's text, or `undefined` when nobody has approved one yet. */
	async readPage(ticketId: string, id: string): Promise<string | undefined> {
		const uri = await this.pageUri(ticketId, id);
		return uri ? readFile(uri) : undefined;
	}

	/**
	 * Makes a page the approved one — what "export to the ticket" means.
	 *
	 * The page is written first and the `.mdx` second, inside one queued
	 * operation with the history entry, so a watcher event never lands between
	 * them on a busy-flag that has cleared. The `.mdx` gets a log entry appended to
	 * its body — the briefs and the feedback that led here, which is what a
	 * reviewer reads in a diff and what Implement hands a coding agent — and its
	 * `updatedAt` bumped, since the document changed. `baseUpdatedAt` is the
	 * document's own token, refused when disk has moved on, exactly as a save.
	 */
	async approvePage(
		ticketId: string,
		id: string,
		html: string,
		baseUpdatedAt: string | undefined,
		/** Every brief and round of feedback since the last approval, oldest first. */
		instructions: readonly string[],
		comment?: string
	): Promise<DesignDocument> {
		return this.write(async () => {
			const current = await this.require(ticketId, id);
			if (baseUpdatedAt !== undefined && current.updatedAt !== baseUpdatedAt) {
				throw new TicketConflictError();
			}
			const styles = await this.context.styles();
			const style = resolveStyle(styles, current.prefix);
			if (designOutput(style) !== 'html') {
				throw new DesignNotAllowedError(`${style.label} documents are not pages.`);
			}

			const folder = await this.requireFolder(ticketId);
			const page = htmlFileName(current.fileName);
			await writeFile(vscode.Uri.joinPath(folder, page), html);

			const now = new Date().toISOString();
			const log = pageLogEntry(now, this.context.author(), instructions);
			const body = [current.body.trim(), log].filter(Boolean).join('\n\n');
			const document: DesignDocument = {
				...current,
				body: `${body}\n`,
				updatedAt: now,
				page
			};
			await writeFile(
				vscode.Uri.joinPath(folder, document.fileName),
				serializeDesignDocument(document)
			);

			await this.note(
				ticketId,
				`Approved the “${document.title}” ${styleInSentence(style.label)} page.` +
					(comment ? `\n\n${comment}` : '')
			);
			return document;
		});
	}

	/**
	 * Adds one — **empty**. A new design is written by the assistant from what the
	 * user says it should show, or by hand; a stock diagram dropped in first would
	 * be one more thing to delete before either. The ordinal is claimed from what
	 * is on disk right now, so two boards adding at once cannot land on the same
	 * file name.
	 */
	async create(
		ticketId: string,
		styleId: string,
		title: string,
		body = '',
		comment?: string
	): Promise<DesignDocument> {
		return this.write(async () => {
			const { folder } = await this.requireTicket(ticketId);
			const styles = await this.context.styles();
			const style = styles.find((candidate) => candidate.id === styleId);
			if (!style) {
				throw new DesignNotAllowedError(`No design style called “${styleId}”.`);
			}

			const existing = await this.list(ticketId);
			const ordinal = nextDesignOrdinal(existing, style.prefix);
			const now = new Date().toISOString();
			const document: DesignDocument = {
				id: designId(style.prefix, ordinal),
				ticketId,
				style: style.id,
				prefix: style.prefix,
				ordinal,
				title: title.trim() || 'Untitled',
				fileName: designFileName(style.prefix, ordinal, title),
				body,
				createdBy: this.context.author(),
				createdAt: now,
				updatedAt: now,
				extra: {}
			};

			await writeFile(
				vscode.Uri.joinPath(folder, document.fileName),
				serializeDesignDocument(document)
			);
			await this.note(
				ticketId,
				`Added the “${document.title}” ${styleInSentence(style.label)}.` + (comment ? `\n\n${comment}` : '')
			);
			return document;
		});
	}

	/**
	 * Replaces a document's body.
	 *
	 * `baseUpdatedAt` is the token the board last saw. It is the *document's* own,
	 * never the ticket's: sharing the ticket's would make saving a diagram fail
	 * the next save of a description someone had open mid-edit.
	 */
	async update(
		ticketId: string,
		id: string,
		body: string,
		baseUpdatedAt?: string,
		comment?: string
	): Promise<DesignDocument> {
		return this.write(async () => {
			const current = await this.require(ticketId, id);
			if (baseUpdatedAt !== undefined && current.updatedAt !== baseUpdatedAt) {
				throw new TicketConflictError();
			}

			const folder = await this.requireFolder(ticketId);
			const document: DesignDocument = {
				...current,
				body,
				updatedAt: new Date().toISOString()
			};
			await writeFile(
				vscode.Uri.joinPath(folder, document.fileName),
				serializeDesignDocument(document)
			);

			const style = resolveStyle(await this.context.styles(), document.prefix);
			await this.note(
				ticketId,
				`Updated the “${document.title}” ${styleInSentence(style.label)}.` +
					(comment ? `\n\n${comment}` : '')
			);
			return document;
		});
	}

	/** Retitles one. Only the slug moves; the id keeps its ordinal. */
	async rename(ticketId: string, id: string, title: string): Promise<DesignDocument> {
		return this.write(async () => {
			const current = await this.require(ticketId, id);
			const folder = await this.requireFolder(ticketId);
			const trimmed = title.trim() || 'Untitled';
			const fileName = designFileName(current.prefix, current.ordinal, trimmed);

			const document: DesignDocument = {
				...current,
				title: trimmed,
				fileName,
				updatedAt: new Date().toISOString()
			};
			const target = vscode.Uri.joinPath(folder, fileName);
			const moved = fileName !== current.fileName;
			// The page travels with its document: same stem, so the pair still finds
			// itself after the rename.
			const page = vscode.Uri.joinPath(folder, htmlFileName(current.fileName));
			const pageTarget = vscode.Uri.joinPath(folder, htmlFileName(fileName));
			const hasPage = moved && (await isFile(page));

			// Both names are checked before anything moves: a file already sitting
			// on either would be overwritten (the document) or would fail the move
			// halfway (the page), leaving a document without its page. Refused whole
			// instead, with every file where it was.
			if (moved) {
				const taken = [
					...((await isFile(target)) ? [fileName] : []),
					...(hasPage && (await isFile(pageTarget)) ? [htmlFileName(fileName)] : [])
				];
				if (taken.length > 0) {
					throw new DesignNotAllowedError(
						`${taken.join(' and ')} already ${taken.length === 1 ? 'exists' : 'exist'} in this ` +
							'ticket. Pick another title, or move that file away first.'
					);
				}
			}

			// The new document, then the page, and the old document only once both
			// landed. A page that will not move takes the new document back out, so
			// a failure part-way leaves the old pair exactly as it was.
			await writeFile(target, serializeDesignDocument(document));
			if (hasPage) {
				try {
					await vscode.workspace.fs.rename(page, pageTarget, { overwrite: false });
				} catch (failure) {
					await deleteFolder(target).catch(() => undefined);
					throw failure;
				}
			}
			if (moved) {
				await deleteFolder(vscode.Uri.joinPath(folder, current.fileName));
			}

			await this.note(ticketId, `Renamed “${current.title}” to “${trimmed}”.`);
			return document;
		});
	}

	/** Removes one, to the trash where there is one. */
	async remove(ticketId: string, id: string): Promise<void> {
		return this.write(async () => {
			const current = await this.require(ticketId, id);
			const folder = await this.requireFolder(ticketId);
			await deleteFolder(vscode.Uri.joinPath(folder, current.fileName));
			const page = vscode.Uri.joinPath(folder, htmlFileName(current.fileName));
			if (await isFile(page)) {
				await deleteFolder(page);
			}
			await this.note(ticketId, `Deleted the “${current.title}” design.`);
		});
	}

	// ------------------------------------------------------------- internals

	/**
	 * One history entry on the ticket and nothing else — no status change, no
	 * `updatedAt` bump. `history.md` is what changed about the *ticket*; a design
	 * document's own history is git's.
	 */
	private async note(ticketId: string, comment: string): Promise<void> {
		await this.tickets.recordNote(ticketId, 'designed', comment);
	}

	private async require(ticketId: string, id: string): Promise<DesignDocument> {
		const document = await this.get(ticketId, id);
		if (!document) {
			throw new DesignNotAllowedError(`Design ${id} is not on ${ticketId} any more.`);
		}
		return document;
	}

	private async locate(
		ticketId: string,
		id: string
	): Promise<{ folder: vscode.Uri; fileName: string } | undefined> {
		const folder = await this.tickets.folderUri?.(ticketId);
		if (!folder) {
			return undefined;
		}
		for (const [name, type] of await readDirectory(folder)) {
			const parsed = type & vscode.FileType.File ? parseDesignFileName(name) : undefined;
			if (parsed && designId(parsed.prefix, parsed.ordinal) === id) {
				return { folder, fileName: name };
			}
		}
		return undefined;
	}

	/** The ticket, refusing one that may not carry designs. Writing is strict. */
	private async requireTicket(
		ticketId: string
	): Promise<{ ticket: TicketSummary; folder: vscode.Uri }> {
		const ticket = await this.tickets.getSummary(ticketId);
		if (!ticket) {
			throw new DesignNotAllowedError(`${ticketId} is not in the tracker.`);
		}
		if (!allowsDesigns(ticket)) {
			throw new DesignNotAllowedError(
				'Technical design documents belong to an epic or a story.'
			);
		}
		return { ticket, folder: await this.requireFolder(ticketId) };
	}

	/**
	 * `TicketStore.folderUri` is optional — a remote-backed store has no folder
	 * to return — so this feature has to say so rather than assume one.
	 */
	private async requireFolder(ticketId: string): Promise<vscode.Uri> {
		const folder = await this.tickets.folderUri?.(ticketId);
		if (!folder) {
			throw new DesignNotAllowedError(
				'Technical design documents need a folder-backed tracker.'
			);
		}
		return folder;
	}

	/** Runs `operation` after every write already queued, never alongside one. */
	private write<T>(operation: () => Promise<T>): Promise<T> {
		const run = this.queue.then(async () => {
			this.writing++;
			try {
				return await operation();
			} finally {
				this.writing--;
			}
		});

		// The queue has to survive a rejection, or one failed write blocks the rest.
		this.queue = run.catch(() => undefined);
		return run;
	}
}

function allowsDesigns(ticket: TicketSummary): boolean {
	return ticket.type === 'epic' || ticket.type === 'story';
}

/**
 * Stamps `page` on a document of an HTML style whose page is on disk. A
 * markdown style never carries one, even with a stray `.html` beside it.
 */
function withPage<T extends DesignSummary>(
	design: T,
	styles: readonly DesignStyle[],
	exists: (page: string) => boolean
): T {
	const { page: _ignored, ...rest } = design;
	if (designOutput(resolveStyle(styles, design.prefix)) !== 'html') {
		return rest as T;
	}
	const page = htmlFileName(design.fileName);
	return (exists(page) ? { ...rest, page } : rest) as T;
}

function toSummary(document: DesignDocument): DesignSummary {
	const { id, ticketId, style, prefix, ordinal, title, fileName, updatedAt } = document;
	return { id, ticketId, style, prefix, ordinal, title, fileName, updatedAt };
}

async function readDirectory(uri: vscode.Uri): Promise<[string, vscode.FileType][]> {
	try {
		return await vscode.workspace.fs.readDirectory(uri);
	} catch {
		return [];
	}
}

async function isFile(uri: vscode.Uri): Promise<boolean> {
	try {
		return ((await vscode.workspace.fs.stat(uri)).type & vscode.FileType.File) !== 0;
	} catch {
		return false;
	}
}

async function readFile(uri: vscode.Uri): Promise<string | undefined> {
	try {
		return new TextDecoder().decode(await vscode.workspace.fs.readFile(uri));
	} catch {
		return undefined;
	}
}

async function writeFile(uri: vscode.Uri, content: string): Promise<void> {
	await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(content));
}
