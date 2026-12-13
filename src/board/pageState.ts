// What a board's page tab (an HTML design style — UI Design) is told about
// its page: the approved one and the newest draft. One function, because two
// controllers post it — the design tab when a document opens or is approved,
// and the assistant when a run files a draft — and the message has to mean the
// same thing whoever sends it.

import * as vscode from 'vscode';
import type { DesignStore } from '../design/designStore';
import { stampPageCsp } from '../design/uiDesign';
import type { UiDraftStore } from '../design/uiDraftStore';
import type { BoardHost } from './boardHost';

export async function postPageState(
	host: BoardHost,
	store: DesignStore,
	drafts: UiDraftStore,
	ticketId: string,
	designId: string
): Promise<void> {
	const html = await store.readPage(ticketId, designId);
	const pageUri = await store.pageUri(ticketId, designId);
	const approvedAt = pageUri ? await modified(pageUri) : undefined;

	const all = await drafts.list(ticketId, designId);
	const latest = all.at(-1);
	const draftHtml = latest ? await drafts.readDraft(latest) : undefined;

	if (host.isDisposed()) {
		return;
	}
	host.post({
		type: 'designPage',
		id: ticketId,
		design: designId,
		// Stamped on the way out, never in the ticket's file: a page that came in
		// by `git pull` may carry any policy or none, and the frame must only ever
		// show one under BFAST's. A draft was stamped when it was filed; again is
		// harmless, since stamping replaces whatever policy a page carries.
		...(html !== undefined
			? {
					approved: {
						html: stampPageCsp(html),
						version: `approved:${approvedAt ?? ''}:${html.length}`,
						...(approvedAt ? { at: approvedAt } : {})
					}
				}
			: {}),
		...(latest && draftHtml !== undefined
			? {
					draft: {
						html: stampPageCsp(draftHtml),
						version: `draft:${latest.runId}`,
						runId: latest.runId,
						at: latest.at,
						instruction: latest.instruction,
						...(latest.note ? { note: latest.note } : {}),
						remote: latest.remote
					}
				}
			: {}),
		drafts: all.length
	});
}

async function modified(uri: vscode.Uri): Promise<string | undefined> {
	try {
		return new Date((await vscode.workspace.fs.stat(uri)).mtime).toISOString();
	} catch {
		return undefined;
	}
}
