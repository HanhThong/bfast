// A board's design tabs: the documents on a ticket, and one open at a time.

import * as vscode from 'vscode';
import { TicketConflictError } from '../data/ticketStore';
import type { TicketType } from '../data/types';
import {
	allowsDesigns,
	designOutput,
	resolveStyle,
	type DesignDocument,
	type DesignStyle,
	type DesignSummary
} from '../design/designDocument';
import { errorMessage } from '../platform/errors';
import type { DesignToHost } from '../shared/protocol';
import type { BoardHost } from './boardHost';
import type { DesignBoardServices } from './boardServices';
import { postPageState } from './pageState';

export class DesignController {
	constructor(
		private readonly host: BoardHost,
		/** Absent, and a board simply grows no design tabs. */
		private readonly designs: DesignBoardServices | undefined,
		/**
		 * A document was opened. The assistant says whether a conversation about
		 * it can be continued — riding on the open rather than on `ticketDetail`,
		 * since a conversation belongs to one document.
		 */
		private readonly onDocumentOpened: (ticketId: string, designId: string) => void,
		/**
		 * A page was approved. The assistant makes the conversation that drew it
		 * the project's design conversation, which the next new page forks.
		 */
		private readonly onPageApproved: (ticketId: string, designId: string) => Promise<void> = async () =>
			undefined
	) {}

	/**
	 * The design half of a `ticketDetail`: the ticket's documents and the styles
	 * the "+" menu offers.
	 *
	 * Both absent for a ticket type that cannot carry designs, so the webview
	 * needs no rule of its own about which types those are — an absent list is
	 * what hides the tab bar's "+".
	 */
	async state(
		id: string,
		type: TicketType
	): Promise<{ designs?: DesignSummary[]; designStyles?: DesignStyle[] }> {
		const store = this.designs?.store;
		if (!store || !allowsDesigns(type)) {
			return {};
		}
		return {
			designs: await store.list(id),
			designStyles: (await this.designs?.styles()) ?? []
		};
	}

	/**
	 * Every design tab message. They share a shape — act, then send back the
	 * refreshed tab bar — so one handler keeps the reply consistent and the error
	 * path in one place.
	 */
	async handle(message: DesignToHost): Promise<void> {
		const store = this.designs?.store;
		if (!store) {
			return;
		}

		try {
			switch (message.type) {
				case 'designOpen': {
					const document = await store.get(message.id, message.design);
					if (!document) {
						throw new Error(`Design ${message.design} is no longer on this ticket.`);
					}
					this.host.post({ type: 'designDocument', id: message.id, document });
					// Riding on the open rather than on `ticketDetail`: a conversation
					// belongs to one document, and the tab bar carries every document
					// the ticket has.
					this.onDocumentOpened(message.id, message.design);
					if (await this.isPage(document.prefix)) {
						await this.postPage(message.id, message.design);
					}
					return;
				}

				case 'designCreate': {
					const document = await store.create(message.id, message.style, message.title);
					await this.postDesigns(message.id, document);
					return;
				}

				case 'designSave': {
					const document = await store.update(
						message.id,
						message.design,
						message.body,
						message.baseUpdatedAt,
						message.aiNote
					);
					await this.postDesigns(message.id, document);
					return;
				}

				case 'designRename': {
					const document = await store.rename(message.id, message.design, message.title);
					await this.postDesigns(message.id, document);
					return;
				}

				case 'designDelete': {
					// The confirmation is the host's: a webview cannot open a modal, and
					// deleting a file is the one gesture here that is hard to undo.
					const confirmed = await vscode.window.showWarningMessage(
						`Delete the design “${message.design}”?`,
						{ modal: true, detail: 'The file goes to the trash.' },
						'Delete'
					);
					if (confirmed === 'Delete') {
						await store.remove(message.id, message.design);
						// Its drafts go with it: a document created later may take the id.
						await this.designs?.pages?.drafts.forget(message.id, message.design);
						await this.postDesigns(message.id);
					}
					return;
				}

				case 'pageApprove': {
					const drafts = this.requirePages().drafts;
					const waiting = await drafts.list(message.id, message.design);
					const latest = waiting.at(-1);
					const html = latest ? await drafts.readDraft(latest) : undefined;
					if (!latest || html === undefined) {
						throw new Error('There is no draft to approve — it may have been approved in another window.');
					}
					// The draft on screen, or nothing: approving whatever is newest on
					// disk would write a page the user never saw.
					if (latest.runId !== message.runId) {
						await this.postPage(message.id, message.design);
						throw new Error(
							'A newer draft arrived while you were looking at this one. It is on screen now — ' +
								'check it, then approve again.'
						);
					}
					const document = await store.approvePage(
						message.id,
						message.design,
						html,
						message.baseUpdatedAt,
						// Every round since the last approval, oldest first: the brief,
						// then each piece of feedback — what the design log records.
						waiting.map((draft) => draft.instruction),
						latest.note
					);
					await drafts.clear(message.id, message.design);
					await this.onPageApproved(message.id, message.design);
					await this.postDesigns(message.id, document);
					await this.postPage(message.id, message.design);
					return;
				}

				case 'pageDiscard': {
					await this.requirePages().drafts.clear(message.id, message.design);
					await this.postPage(message.id, message.design);
					return;
				}

				case 'pageOpen': {
					const uri =
						message.which === 'approved'
							? await store.pageUri(message.id, message.design)
							: (await this.requirePages().drafts.latest(message.id, message.design))?.uri;
					if (!uri) {
						throw new Error(
							message.which === 'approved' ? 'No page has been approved yet.' : 'There is no draft.'
						);
					}
					if (message.target === 'editor') {
						await vscode.window.showTextDocument(uri, { preview: true });
						return;
					}
					if (vscode.env.remoteName !== undefined) {
						// A `file:` uri names a file on the remote, which a browser on this
						// machine cannot reach; the editor tab is the way to it.
						void vscode.window.showInformationMessage(
							'The page is on the remote machine, so a local browser cannot open it. ' +
								'Use “Open HTML” to read it in an editor tab.'
						);
						return;
					}
					await vscode.env.openExternal(uri);
					return;
				}
			}
		} catch (error) {
			this.host.post({
				type: 'designError',
				id: message.id,
				design: 'design' in message ? message.design : undefined,
				message:
					error instanceof TicketConflictError
						? 'This design changed on disk since you opened it. Copy your work, reload and try again.'
						: errorMessage(error, 'The design could not be saved.')
			});
		}
	}

	/** Whether documents with this prefix are pages — an HTML style's. */
	private async isPage(prefix: string): Promise<boolean> {
		return designOutput(resolveStyle((await this.designs?.styles()) ?? [], prefix)) === 'html';
	}

	private requirePages() {
		const pages = this.designs?.pages;
		if (!pages) {
			throw new Error('UI designs need a workspace folder.');
		}
		return pages;
	}

	private async postPage(id: string, design: string): Promise<void> {
		const pages = this.designs?.pages;
		if (pages && this.designs) {
			await postPageState(this.host, this.designs.store, pages.drafts, id, design);
		}
	}

	/** The refreshed tab bar, plus the document when one was written. */
	private async postDesigns(id: string, document?: DesignDocument): Promise<void> {
		const store = this.designs?.store;
		if (!store || this.host.isDisposed()) {
			return;
		}
		this.host.post({ type: 'designSaved', id, document, designs: await store.list(id) });
		// A design write files a history entry, which the board's History tab
		// shows — so the ticket has to be re-read, the way a save does it.
		this.host.onChanged();
	}
}
