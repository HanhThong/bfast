// Where an HTML design's drafts wait for approval, and where the page a tab
// shows is served from. `docs/designs/ui-design.md` §Drafts is the spec.
//
//   <workspace>/.bfast/ui-drafts/
//     .gitignore                       `*` — the folder ignores itself
//     <ticket>/<design>/
//       <runId>.html                   one per run, newest last, BFAST's CSP stamped
//       <runId>.json                   what was asked for, and who answered
//       refs/                          screenshots a run was handed
//
// Outside the tracker on purpose: an AI answer lands in a draft, never in the
// ticket — the rule the description and every other design style follow — and
// only Approve writes the ticket's `.html`. The frame is handed a page's text,
// not a file (`withScriptNonce` in `uiDesign.ts` says why), so nothing here is
// ever served to it.

import * as vscode from 'vscode';
import { pageRunId, pageRunTime, remoteReferences, stampPageCsp } from './uiDesign';

export const UI_DRAFTS_FOLDER = '.bfast/ui-drafts';

/** Drafts kept per document; the oldest go first. */
export const MAX_DRAFTS = 5;

/** One run's page, waiting. */
export interface PageDraft {
	runId: string;
	/** ISO 8601, read back from the run id. */
	at: string;
	uri: vscode.Uri;
	/** What the user typed for this run — the brief, or a round of feedback. */
	instruction: string;
	/** Provenance: agent, skill, provider, model, cost. */
	note?: string;
	/** Remote addresses the page tried to load, which its policy blocks. */
	remote: string[];
}

interface DraftMeta {
	instruction?: unknown;
	note?: unknown;
	remote?: unknown;
}

export class UiDraftStore {
	constructor(
		/** The workspace root, read at call time. */
		private readonly root: () => vscode.Uri | undefined
	) {}

	/** This document's folder, or `undefined` with no workspace open. */
	folder(ticketId: string, designId: string): vscode.Uri | undefined {
		const root = this.root();
		// A rank's `#` would be a fragment in a webview uri: the
		// `testCaseResultsFolder` rule.
		return root
			? vscode.Uri.joinPath(root, UI_DRAFTS_FOLDER, ticketId.replace(/#/g, '_'), designId)
			: undefined;
	}

	/** Where a run's screenshots go — inside the workspace, so the agent can `Read` them. */
	/**
	 * The folder a run's screenshots go in, **made** — through `ensureFolder`, so
	 * the ignore file is there before the first image is: a run that files no
	 * draft (it failed, or answered without a page) would otherwise leave
	 * committable PNGs in a folder nothing yet ignored.
	 */
	async ensureRefsFolder(ticketId: string, designId: string): Promise<vscode.Uri> {
		const refs = vscode.Uri.joinPath(await this.ensureFolder(ticketId, designId), 'refs');
		await vscode.workspace.fs.createDirectory(refs);
		return refs;
	}

	/** Files a run's answer as the newest draft, stamped, and prunes the oldest past `MAX_DRAFTS`. */
	async add(
		ticketId: string,
		designId: string,
		html: string,
		meta: { instruction: string; note?: string }
	): Promise<PageDraft> {
		const folder = await this.ensureFolder(ticketId, designId);
		const at = new Date();
		const runId = pageRunId(at);
		const uri = vscode.Uri.joinPath(folder, `${runId}.html`);
		const remote = remoteReferences(html);

		await write(uri, stampPageCsp(html));
		await write(
			vscode.Uri.joinPath(folder, `${runId}.json`),
			`${JSON.stringify({ instruction: meta.instruction, note: meta.note, remote }, undefined, '\t')}\n`
		);

		const drafts = await this.list(ticketId, designId);
		for (const stale of drafts.slice(0, Math.max(0, drafts.length - MAX_DRAFTS))) {
			await this.removeDraft(folder, stale.runId);
		}

		return { runId, at: at.toISOString(), uri, instruction: meta.instruction, note: meta.note, remote };
	}

	/** Every draft waiting, oldest first. Never throws. */
	async list(ticketId: string, designId: string): Promise<PageDraft[]> {
		const folder = this.folder(ticketId, designId);
		if (!folder) {
			return [];
		}
		const drafts: PageDraft[] = [];
		for (const [name, type] of await readDirectory(folder)) {
			const runId = name.endsWith('.html') ? name.slice(0, -'.html'.length) : undefined;
			const at = runId ? pageRunTime(runId) : undefined;
			if (!runId || !at || !(type & vscode.FileType.File)) {
				continue;
			}
			const meta = parseMeta(await read(vscode.Uri.joinPath(folder, `${runId}.json`)));
			drafts.push({ runId, at, uri: vscode.Uri.joinPath(folder, name), ...meta });
		}
		return drafts.sort((a, b) => a.runId.localeCompare(b.runId));
	}

	/** The newest draft, the one Approve would take. */
	async latest(ticketId: string, designId: string): Promise<PageDraft | undefined> {
		return (await this.list(ticketId, designId)).at(-1);
	}

	async readDraft(draft: PageDraft): Promise<string | undefined> {
		return read(draft.uri);
	}

	/**
	 * Throws every draft away — after an Approve, which took the newest, or a
	 * Discard. Screenshots stay: they are not drafts.
	 */
	async clear(ticketId: string, designId: string): Promise<void> {
		const folder = this.folder(ticketId, designId);
		if (!folder) {
			return;
		}
		for (const draft of await this.list(ticketId, designId)) {
			await this.removeDraft(folder, draft.runId);
		}
	}

	/** Forgets a document entirely — it was deleted. */
	async forget(ticketId: string, designId: string): Promise<void> {
		const folder = this.folder(ticketId, designId);
		if (folder) {
			try {
				await vscode.workspace.fs.delete(folder, { recursive: true, useTrash: false });
			} catch {
				// Nothing there, which is the goal.
			}
		}
	}

	private async ensureFolder(ticketId: string, designId: string): Promise<vscode.Uri> {
		const root = this.root();
		const folder = this.folder(ticketId, designId);
		if (!root || !folder) {
			throw new Error('UI designs need a workspace folder.');
		}
		// The folder ignores itself, so nothing in it can be committed by
		// accident and no `.gitignore` of the user's has to know about it.
		const ignore = vscode.Uri.joinPath(root, UI_DRAFTS_FOLDER, '.gitignore');
		if ((await read(ignore)) === undefined) {
			await write(ignore, '*\n');
		}
		await vscode.workspace.fs.createDirectory(folder);
		return folder;
	}

	private async removeDraft(folder: vscode.Uri, runId: string): Promise<void> {
		for (const name of [`${runId}.html`, `${runId}.json`]) {
			try {
				await vscode.workspace.fs.delete(vscode.Uri.joinPath(folder, name), { useTrash: false });
			} catch {
				// Already gone.
			}
		}
	}
}

/** Forgiving: a meta file that is missing or not this shape reads as "nothing asked". */
function parseMeta(text: string | undefined): Pick<PageDraft, 'instruction' | 'note' | 'remote'> {
	let meta: DraftMeta = {};
	try {
		const parsed: unknown = text ? JSON.parse(text) : {};
		meta = typeof parsed === 'object' && parsed !== null ? (parsed as DraftMeta) : {};
	} catch {
		// Leave it empty.
	}
	return {
		instruction: typeof meta.instruction === 'string' ? meta.instruction : '',
		...(typeof meta.note === 'string' ? { note: meta.note } : {}),
		remote: Array.isArray(meta.remote)
			? meta.remote.filter((entry): entry is string => typeof entry === 'string')
			: []
	};
}

async function readDirectory(uri: vscode.Uri): Promise<[string, vscode.FileType][]> {
	try {
		return await vscode.workspace.fs.readDirectory(uri);
	} catch {
		return [];
	}
}

async function read(uri: vscode.Uri): Promise<string | undefined> {
	try {
		return new TextDecoder().decode(await vscode.workspace.fs.readFile(uri));
	} catch {
		return undefined;
	}
}

async function write(uri: vscode.Uri, content: string): Promise<void> {
	await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(content));
}
