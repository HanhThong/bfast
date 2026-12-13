// What a UI design run is shown before it draws: the project's earlier pages,
// the ticket's other design documents, and the application as it runs today.
// `docs/designs/ui-design.md` §What Claude is shown is the spec.
//
// Gathered by the host at run time and handed over **by path** — the agent
// has `Read`, so it reads what it judges useful, fresh. Every source is
// best-effort: a reference that cannot be gathered is left out, and the run
// goes ahead with what there is.

import * as path from 'path';
import * as vscode from 'vscode';
import type { TicketStore } from '../data/ticketStore';
import type { TicketSummary } from '../data/types';
import type { EnvironmentHandle } from '../environments/environmentProvider';
import { designOutput, resolveStyle, type DesignStyle, type DesignSummary } from './designDocument';
import type { DesignStore } from './designStore';
import type { PageRelation, UiReferences } from './uiDesign';

/** Earlier pages named in one prompt, nearest first. */
export const MAX_REFERENCE_PAGES = 8;

export interface UiReferenceDeps {
	store: TicketStore;
	designs: Pick<DesignStore, 'list'>;
	styles: () => Promise<readonly DesignStyle[]>;
	/** The workspace root, which every path in the prompt is relative to. */
	root: () => vscode.Uri | undefined;
	/** Every environment, live status included. Absent: no environment is offered. */
	environments?: () => Promise<EnvironmentHandle[]>;
	/**
	 * Takes one screenshot into `file`. Absent, or failing, means none — said
	 * in `screenshotNote`, never thrown.
	 */
	screenshot?: (url: string, file: string) => Promise<{ ok: true } | { ok: false; message: string }>;
}

export async function gatherUiReferences(
	deps: UiReferenceDeps,
	ticketId: string,
	designId: string,
	/**
	 * Makes and answers the folder screenshots go in — inside the workspace, so
	 * the agent may `Read` them. Called only when there is one to take, and it
	 * is the draft store's to make: the folder has to be ignored by git first.
	 */
	refsFolder: (() => Promise<vscode.Uri | undefined>) | undefined
): Promise<UiReferences> {
	const references: UiReferences = { pages: [], documents: [], screenshots: [] };
	const root = deps.root();
	const ticket = await deps.store.getSummary(ticketId);
	if (!root || !ticket) {
		return references;
	}
	const styles = await deps.styles();
	const relative = (uri: vscode.Uri) => toRelative(root, uri);
	const seen = new Set<string>();

	const collect = async (owner: TicketSummary, relation: PageRelation) => {
		seen.add(owner.id);
		const folder = await deps.store.folderUri?.(owner.id);
		if (!folder) {
			return [];
		}
		return (await deps.designs.list(owner.id))
			.filter((design) => design.page && !(owner.id === ticketId && design.id === designId))
			.map((design) => ({
				design,
				entry: {
					path: relative(vscode.Uri.joinPath(folder, design.page!)),
					ticketId: owner.id,
					ticketTitle: owner.title,
					design: design.id,
					title: design.title,
					relation
				}
			}));
	};

	// Nearest first: this ticket's other pages, its ancestors', the tickets
	// directly under it (an epic's stories draw its screens), its siblings'.
	const ancestors = await ancestorsOf(deps.store, ticket);
	references.pages.push(...(await collect(ticket, 'this ticket')).map((found) => found.entry));
	for (const ancestor of ancestors) {
		references.pages.push(...(await collect(ancestor, 'parent')).map((found) => found.entry));
	}
	const children = await deps.store.listChildren(ticket.id).catch(() => []);
	for (const child of children) {
		if (carriesDesigns(child)) {
			references.pages.push(...(await collect(child, 'child')).map((found) => found.entry));
		}
	}
	const siblings = await deps.store.listChildren(ticket.parentId).catch(() => []);
	for (const sibling of siblings) {
		if (sibling.id !== ticket.id && carriesDesigns(sibling)) {
			references.pages.push(...(await collect(sibling, 'sibling')).map((found) => found.entry));
		}
	}

	// Then the newest anywhere else — the full walk, paid only while there is
	// still room in the prompt.
	if (references.pages.length < MAX_REFERENCE_PAGES) {
		const elsewhere: { design: DesignSummary; entry: UiReferences['pages'][number] }[] = [];
		const everyone = await deps.store.listSummaries().catch(() => []);
		for (const other of everyone) {
			if (!seen.has(other.id) && carriesDesigns(other)) {
				elsewhere.push(...(await collect(other, 'elsewhere')));
			}
		}
		elsewhere.sort((a, b) => (b.design.updatedAt ?? '').localeCompare(a.design.updatedAt ?? ''));
		references.pages.push(...elsewhere.map((found) => found.entry));
	}
	references.pages = references.pages.slice(0, MAX_REFERENCE_PAGES);

	// The ticket's other documents — what is stored, how a flow runs, how it is
	// built — so the screens agree with them.
	const folder = await deps.store.folderUri?.(ticket.id);
	if (folder) {
		for (const design of await deps.designs.list(ticket.id)) {
			const style = resolveStyle(styles, design.prefix);
			if (designOutput(style) === 'markdown') {
				references.documents.push({
					path: relative(vscode.Uri.joinPath(folder, design.fileName)),
					label: style.label,
					title: design.title
				});
			}
		}
	}

	await addEnvironment(deps, references, [ticket, ...ancestors], designId, refsFolder, relative);
	return references;
}

/**
 * The environment the new screens join: the ticket's own, else the nearest
 * ancestor's, else the master environment. Its worktree is the source; when
 * its stack is running, its main port is the address screenshotted.
 */
async function addEnvironment(
	deps: UiReferenceDeps,
	references: UiReferences,
	lineage: readonly TicketSummary[],
	designId: string,
	refsFolder: (() => Promise<vscode.Uri | undefined>) | undefined,
	relative: (uri: vscode.Uri) => string
): Promise<void> {
	if (!deps.environments) {
		return;
	}
	const all = await deps.environments().catch(() => []);
	const environment =
		lineage
			.map((owner) => all.find((handle) => handle.scope !== 'master' && handle.ticketId === owner.id))
			.find((handle) => handle !== undefined) ??
		all.find((handle) => handle.scope === 'master');
	if (!environment) {
		return;
	}

	const port = environment.mainPort ? environment.ports[environment.mainPort] : undefined;
	const url =
		environment.status === 'running' && port !== undefined ? `http://localhost:${port}` : undefined;
	references.environment = {
		id: environment.id,
		...(environment.branch ? { branch: environment.branch } : {}),
		// The master environment *is* the workspace — already the working
		// directory, and no folder of its own to hand the run.
		...(environment.scope === 'master' ? {} : { source: environment.worktreePath }),
		...(url ? { url } : {})
	};

	if (!url || !deps.screenshot || !refsFolder) {
		return;
	}
	const folder = await refsFolder();
	if (!folder) {
		return;
	}
	const file = vscode.Uri.joinPath(folder, `${environment.id.replace(/[^A-Za-z0-9.-]/g, '_')}-${designId}.png`);
	const shot = await deps.screenshot(url, file.fsPath);
	if (shot.ok) {
		references.screenshots.push({ path: relative(file), url });
	} else {
		references.screenshotNote = shot.message;
	}
}

async function ancestorsOf(store: TicketStore, ticket: TicketSummary): Promise<TicketSummary[]> {
	const ancestors: TicketSummary[] = [];
	let parentId = ticket.parentId;
	// Bounded: a tracker is never this deep, and a cycle would otherwise spin.
	for (let depth = 0; parentId && depth < 16; depth++) {
		const parent = await store.getSummary(parentId);
		if (!parent) {
			break;
		}
		ancestors.push(parent);
		parentId = parent.parentId;
	}
	return ancestors;
}

function carriesDesigns(ticket: TicketSummary): boolean {
	return ticket.type === 'epic' || ticket.type === 'story';
}

function toRelative(root: vscode.Uri, uri: vscode.Uri): string {
	return path.relative(root.fsPath, uri.fsPath).split(path.sep).join('/');
}
