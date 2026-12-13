// What the MCP tools actually do, in terms of the stores the window already has.
//
// The `bfastAiContext` / `bfastScanContext` idiom: a factory that closes over
// the window's stores and answers the seam's interface, so `extension.ts` gains
// one object rather than ten closures, and `McpToolContext` never learns that a
// tracker is folders or that an environment is a worktree.
//
// The one rule that shapes every method here: **nothing waits for long work.**
// A test run, a scan and a stack start all take minutes, and an HTTP request
// that hangs that long is one the client times out — after which it retries. So
// each of those four starts the work, answers at once, and leans on the guard
// the sidebar already uses so that the retry starts nothing a second time. See
// docs/mcp/README.md §Long-running work.

import type { TicketStatus, TicketSummary, TicketType } from '../data/types';
import { TicketConflictError, type WritableTicketStore } from '../data/ticketStore';
import { buildTree, findNode, type TicketNode } from '../data/ticketTree';
import {
	allowsDesigns,
	ensureMermaidFence,
	type DesignDocument,
	type DesignStyle,
	type DesignSummary
} from '../design/designDocument';
import type { DesignStore } from '../design/designStore';
import {
	EnvironmentError,
	containerDisplayName,
	resolveContainer,
	type EnvironmentHandle
} from '../environments/environmentProvider';
import type { EnvironmentStore } from '../environments/environmentStore';
import type { TestBatches } from '../testing/testBatches';
import type {
	McpActionReport,
	McpContainerInfo,
	McpDesignDocument,
	McpDesignStyle,
	McpDesignSummary,
	McpEnvironmentInfo,
	McpToolContext
} from './mcpTools';
import { errorMessage } from '../platform/errors';
import { mcpSettingsTools, type McpSettingsAccess } from './mcpSettingsContext';

/** Every write this server makes says so, so a reader can tell where a change came from. */
export const MCP_PROVENANCE = 'over the BFAST MCP server';

/** What the tools need of the environment store — a `Pick`, so a test can hand in a literal. */
export type McpEnvironments = Pick<
	EnvironmentStore,
	| 'list'
	| 'find'
	| 'start'
	| 'stop'
	| 'availability'
	| 'containers'
	| 'restartContainer'
	| 'isRestartPending'
>;

/** What the design tools need of the design store — a `Pick`, the `McpEnvironments` idiom. */
export type McpDesigns = Pick<DesignStore, 'styles' | 'list' | 'get' | 'create' | 'update'>;

export interface McpContextDeps {
	store: WritableTicketStore;
	/**
	 * The technical design documents. Optional so a context built without them
	 * — a test that only drives tickets — refuses the design tools in words
	 * rather than failing to construct.
	 */
	designs?: McpDesigns;
	batches: TestBatches;
	environments: McpEnvironments;
	/**
	 * Called after every write that landed. The sidebar's own commands refresh
	 * the tree themselves, and the tracker watcher drops events that land while
	 * the store is writing — so a write nobody in the window asked for has to
	 * announce itself, or the sidebar and the open boards stay behind.
	 */
	onDidWrite?(): void;
	/**
	 * Starts a scan of a ticket's environment, or of the workspace when no
	 * ticket is named. A closure rather than the scan services: the scan runs in
	 * a `ScanPanel`, which is a `vscode` webview, and this module must stay the
	 * only place the tools' *meaning* lives.
	 */
	startScan(ticketId: string | undefined): Promise<McpActionReport>;
	/**
	 * Called after a type change moved a ticket's id, so a board open on the
	 * old id is reopened on the new one — the sidebar's Change Type does the
	 * same. Optional: a test with no window has no board to move.
	 */
	onDidChangeId?(oldId: string, newId: string): Promise<void> | void;
	/** Diagnostics, into the "BFAST MCP" channel. */
	log?(line: string): void;
	/**
	 * `bfast.json`, for the settings tools and for checking a service exists.
	 * Optional so a context built without it refuses those tools in words.
	 */
	settings?: McpSettingsAccess;
}

export function bfastMcpContext(deps: McpContextDeps): McpToolContext {
	const settingsTools = mcpSettingsTools(deps.settings, (line) => deps.log?.(line));
	return {
		getSettings: settingsTools.getSettings,
		listComposeServices: settingsTools.listComposeServices,
		updateSettings: settingsTools.updateSettings,
		setTestService: settingsTools.setTestService,
		removeTestService: settingsTools.removeTestService,

		/**
		 * The store refuses anything but a test case and a malformed id; the
		 * service has to exist as well, which only the settings can say — the
		 * sidebar's pick offers only the declared ones, and a client gets the
		 * same rule in words. The same service again is a non-event.
		 */
		setTestCaseService: async (id, service) => {
			const current = await deps.store.getSummary(id);
			if (!current) {
				throw new Error(`No ticket “${id}” in this workspace’s tracker.`);
			}
			if (current.type !== 'testcase') {
				throw new Error(`Only a test case runs as a service; ${id} is not one.`);
			}
			const known = settingsTools.serviceIds();
			if (service !== undefined && known !== undefined && !known.includes(service)) {
				throw new Error(
					known.length > 0
						? `No service “${service}” in the tests settings. It declares: ${known.join(', ')}.`
						: `No service “${service}”: the tests settings declare no services yet.`
				);
			}
			if (current.service === service) {
				return summaryOf(current);
			}
			const detail = await deps.store.setService(id, service, {
				comment: `Set ${MCP_PROVENANCE}.`
			});
			deps.onDidWrite?.();
			return summaryOf(detail);
		},

		listTickets: (parentId) => deps.store.listChildren(parentId),

		getTicket: (id) => deps.store.getDetail(id),

		createTicket: async (request) => {
			const created = await deps.store.createTicket({
				...(request.parentId === undefined ? {} : { parentId: request.parentId }),
				type: request.type as TicketType,
				title: request.title,
				...(request.description === undefined ? {} : { description: request.description }),
				comment: `Created ${MCP_PROVENANCE}.`
			});
			deps.onDidWrite?.();
			return created;
		},

		renameTicket: async (id, title) => {
			const renamed = await deps.store.renameTicket(id, title, {
				comment: `Renamed ${MCP_PROVENANCE}.`
			});
			deps.onDidWrite?.();
			return renamed;
		},

		/**
		 * The board's Save, for a client: `baseUpdatedAt` is the same conflict
		 * token, and when the client sends none the value just read stands in,
		 * so a save racing this one is still refused rather than clobbered. The
		 * same text again is a non-event, the `updateDesign` rule.
		 */
		updateDescription: async (request) => {
			const current = await deps.store.getDetail(request.id);
			if (!current) {
				throw new Error(`No ticket “${request.id}” in this workspace’s tracker.`);
			}
			if (request.baseUpdatedAt !== undefined && current.updatedAt !== request.baseUpdatedAt) {
				throw staleTicket(request.id, current.updatedAt);
			}
			if (request.description === current.description) {
				return current;
			}
			try {
				const updated = await deps.store.updateDescription(
					request.id,
					request.description,
					request.baseUpdatedAt ?? current.updatedAt,
					{ comment: `Edited ${MCP_PROVENANCE}.` }
				);
				deps.onDidWrite?.();
				return updated;
			} catch (failure) {
				if (failure instanceof TicketConflictError) {
					throw staleTicket(request.id, (await deps.store.getDetail(request.id))?.updatedAt);
				}
				throw failure;
			}
		},

		setAssignee: async (id, assignee) => {
			const current = await deps.store.getSummary(id);
			if (!current) {
				throw new Error(`No ticket “${id}” in this workspace’s tracker.`);
			}
			if ((current.assignee ?? undefined) === assignee) {
				return summaryOf(current);
			}
			const detail = await deps.store.setAssignee(id, assignee, {
				comment: `Set ${MCP_PROVENANCE}.`
			});
			deps.onDidWrite?.();
			return summaryOf(detail);
		},

		/**
		 * The sidebar's Change Type without its dialog. Refused while the ticket
		 * has an environment, for the sidebar's reason: its worktree, branch and
		 * stack are named after the id. The store refuses what the hierarchy
		 * forbids, and the same type again is its non-event.
		 */
		changeType: async (id, type) => {
			const current = await deps.store.getSummary(id);
			if (!current) {
				throw new Error(`No ticket “${id}” in this workspace’s tracker.`);
			}
			if (current.type === type) {
				return summaryOf(current);
			}
			if ((await deps.environments.find(id)) !== undefined) {
				throw new Error(
					`${id} has an environment, and its worktree, branch and stack are named after the id. ` +
						'Delete the environment first (in the Environments section), then change the type.'
				);
			}
			const changed = await deps.store.changeType(id, type, {
				comment: `Changed ${MCP_PROVENANCE}.`
			});
			deps.onDidWrite?.();
			if (changed.id !== id) {
				await deps.onDidChangeId?.(id, changed.id);
			}
			return summaryOf(changed);
		},

		/**
		 * The sidebar's Delete without its dialog — the `delete` function being
		 * switched on is the consent. Refused while the ticket, or anything under
		 * it, has an environment: deleting the ticket would leave a worktree and
		 * a stack behind that name a ticket nobody can find any more.
		 */
		deleteTicket: async (id) => {
			const summaries = await deps.store.listSummaries();
			const node = findNode(buildTree(summaries), id);
			if (!node) {
				throw new Error(`No ticket “${id}” in this workspace’s tracker.`);
			}
			const deleted = subtreeIds(node);
			const inside = new Set(deleted);
			const blocking = (await deps.environments.list())
				.map((environment) => environment.ticketId)
				.filter((ticketId): ticketId is string => ticketId !== undefined && inside.has(ticketId));
			if (blocking.length > 0) {
				throw new Error(
					`${blocking.join(', ')} ${blocking.length === 1 ? 'has' : 'have'} an environment. ` +
						'Delete it first (in the Environments section), then delete the ticket — nothing was deleted.'
				);
			}
			await deps.store.deleteTicket(id);
			deps.log?.(`Deleted ${id} (${deleted.length} ticket${deleted.length === 1 ? '' : 's'}) ${MCP_PROVENANCE}.`);
			deps.onDidWrite?.();
			return { deleted };
		},

		linkTickets: async (id, relation, targetId) => {
			const ticket = await deps.store.linkTickets(id, relation, targetId, {
				comment: `Linked ${MCP_PROVENANCE}.`
			});
			deps.onDidWrite?.();
			return ticket;
		},

		unlinkTickets: async (id, relation, targetId) => {
			const ticket = await deps.store.unlinkTickets(id, relation, targetId, {
				comment: `Unlinked ${MCP_PROVENANCE}.`
			});
			deps.onDidWrite?.();
			return ticket;
		},

		/**
		 * A ticket already in the requested status is left alone — no entry, no
		 * `updatedAt` bump — the way the sidebar's Set status treats picking the
		 * current one. A tool that retries, or sets the same status on every
		 * loop, must not bury the ticket's real history under non-events.
		 */
		setStatus: async (id, status) => {
			const current = await deps.store.getSummary(id);
			if (!current) {
				throw new Error(`No ticket “${id}” in this workspace’s tracker.`);
			}
			if (current.status === status) {
				return summaryOf(current);
			}
			const detail = await deps.store.updateStatus(id, status as TicketStatus, {
				comment: `Set ${MCP_PROVENANCE}.`
			});
			deps.onDidWrite?.();
			return summaryOf(detail);
		},

		/**
		 * `testBatches.start` already refuses a root that is running and one whose
		 * test cases overlap a running batch, which is exactly the "do not start it
		 * twice when the client retries" rule — so a refusal is reported as a
		 * non-failure, not thrown.
		 */
		listDesigns: async (ticketId) => {
			const { designs } = await designTicket(deps, ticketId);
			const [documents, styles] = await Promise.all([designs.list(ticketId), designs.styles()]);
			return { designs: documents.map(designSummaryOf), styles: styles.map(styleOf) };
		},

		getDesign: async (ticketId, designId) => {
			const { designs } = await designTicket(deps, ticketId);
			const document = await designs.get(ticketId, designId.toUpperCase());
			return document ? designDocumentOf(document) : undefined;
		},

		/**
		 * The style may be named by id, label or prefix, in any case — a model
		 * asked for "an ERD" will say `ERD`, and refusing that over a spelling
		 * helps nobody. An unknown one is refused with the list it could have
		 * picked from.
		 */
		createDesign: async (request) => {
			const { designs } = await designTicket(deps, request.ticketId);
			const styles = await designs.styles();
			const wanted = request.style.trim().toLowerCase();
			const style = styles.find(
				(candidate) =>
					candidate.id.toLowerCase() === wanted ||
					candidate.prefix.toLowerCase() === wanted ||
					candidate.label.toLowerCase() === wanted
			);
			if (!style) {
				throw new Error(
					`No design style “${request.style}”. This workspace offers: ${styles
						.map((candidate) => `${candidate.prefix} (${candidate.id})`)
						.join(', ')}.`
				);
			}
			const created = await designs.create(
				request.ticketId,
				style.id,
				request.title,
				request.body === undefined ? '' : ensureMermaidFence(request.body),
				`Added ${MCP_PROVENANCE}.`
			);
			deps.onDidWrite?.();
			return designDocumentOf(created);
		},

		/**
		 * The same body again is a non-event — no history entry, no `updatedAt`
		 * bump — the `setStatus` rule: an agent that saves on every loop must not
		 * bury the ticket's history under designs that did not change.
		 */
		updateDesign: async (request) => {
			const { designs } = await designTicket(deps, request.ticketId);
			const designId = request.designId.toUpperCase();
			const current = await designs.get(request.ticketId, designId);
			if (!current) {
				throw new Error(
					`No design document “${request.designId}” on ${request.ticketId}. Call list_designs to see which ones exist.`
				);
			}
			if (request.baseUpdatedAt !== undefined && current.updatedAt !== request.baseUpdatedAt) {
				throw staleDesign(designId, current.updatedAt);
			}
			const body = ensureMermaidFence(request.body);
			if (body === current.body) {
				return designDocumentOf(current);
			}
			try {
				const updated = await designs.update(
					request.ticketId,
					designId,
					body,
					request.baseUpdatedAt ?? current.updatedAt,
					`Updated ${MCP_PROVENANCE}.`
				);
				deps.onDidWrite?.();
				return designDocumentOf(updated);
			} catch (failure) {
				// Someone saved between the read above and the write: the board's
				// own conflict, said in the client's terms.
				if (failure instanceof TicketConflictError) {
					throw staleDesign(designId, (await designs.get(request.ticketId, designId))?.updatedAt);
				}
				throw failure;
			}
		},

		runTests: async (id) => {
			const started = await deps.batches.start(id);
			if (started.kind === 'refused') {
				if (started.reason === 'running' || started.reason === 'overlap') {
					return { started: false, message: started.message };
				}
				throw new Error(started.message);
			}
			// Deliberately not awaited: the batch belongs to the window, and a
			// client that gives up waiting must not leave it half-done.
			void started.completed.catch(() => undefined);
			return {
				started: true,
				message: `Started a test run for every test case under ${id}. It runs in the background — read the test cases back with get_ticket to see the statuses it sets.`
			};
		},

		runScan: (id) => deps.startScan(id),

		listEnvironments: async () => {
			const handles = await deps.environments.list();
			const titles = new Map<string, string>();
			for (const handle of handles) {
				if (handle.ticketId !== undefined) {
					const summary = await deps.store.getSummary(handle.ticketId);
					if (summary) {
						titles.set(handle.ticketId, summary.title);
					}
				}
			}
			return handles.map(
				(handle): McpEnvironmentInfo => ({
					id: handle.id,
					...(handle.ticketId === undefined ? {} : { ticketId: handle.ticketId }),
					...(handle.ticketId !== undefined && titles.has(handle.ticketId)
						? { title: titles.get(handle.ticketId) as string }
						: {}),
					...(handle.branch.length > 0 ? { branch: handle.branch } : {}),
					status: handle.status,
					...(handle.statusDetail === undefined ? {} : { error: handle.statusDetail }),
					ports: handle.ports,
					worktreePath: handle.worktreePath
				})
			);
		},

		startEnvironment: (id) =>
			operate(deps, id, 'start', (environmentId) => deps.environments.start(environmentId)),

		stopEnvironment: (id) =>
			operate(deps, id, 'stop', (environmentId) => deps.environments.stop(environmentId)),

		listContainers: async (id) => {
			const handle = await environmentFor(deps, id);
			const containers = await deps.environments.containers(handle);
			return containers.map(
				(container): McpContainerInfo => ({
					service: container.service,
					name: containerDisplayName(handle, container),
					state: container.state,
					status: container.status,
					...(container.exitCode === undefined ? {} : { exitCode: container.exitCode })
				})
			);
		},

		/**
		 * The container is resolved **before** answering, so a name that matches
		 * nothing — or a scaled service that matches several — is an error the
		 * client reads now, not a log line it never sees. The restart itself is
		 * queued behind whatever the environment is already doing, which can be
		 * a minutes-long Start, so it is started and answered at once like the
		 * rest; the store resolves the name again inside the queue.
		 *
		 * Two exceptions. While an operation is in flight the listing is the
		 * stack mid-change — a Start creating or recreating its containers — so a
		 * name it does not show yet is queued as asked rather than refused, and
		 * the store decides once the Start is done. And a restart of the same
		 * container already queued answers `started: false`: unlike a second
		 * Start, a second restart is not harmless, and a client that retried must
		 * not bounce the container twice.
		 */
		restartContainer: async (id, container) => {
			await requireAvailable(deps);
			const handle = await environmentFor(deps, id);
			let reference: string;
			let name: string;
			try {
				const target = resolveContainer(handle, await deps.environments.containers(handle), container);
				reference = target.name;
				name = containerDisplayName(handle, target);
			} catch (error) {
				if (!(isNotFound(error) && IN_FLIGHT.has(handle.status))) {
					throw error;
				}
				reference = container.trim();
				name = reference;
			}

			if (deps.environments.isRestartPending(id, reference)) {
				return {
					started: false,
					message: `A restart of ${name} in the ${id} environment is already queued; it was not queued again. Call list_containers to see it come back.`
				};
			}

			void deps.environments.restartContainer(id, reference).catch((failure: unknown) => {
				deps.log?.(`— Restart of ${name} in ${id} failed: ${errorMessage(failure)}`);
			});

			return {
				started: true,
				message:
					handle.status === 'running' || handle.status === 'stopped' || handle.status === 'error'
						? `Restarting ${name} in the ${id} environment. Call list_containers to see it running again.`
						: `The ${id} environment is ${handle.status}; the restart of ${name} is queued behind it. Call list_containers to see it running again.`
			};
		}
	};
}

/** The statuses of an environment with an operation queued or running. */
const IN_FLIGHT: ReadonlySet<string> = new Set(['creating', 'starting', 'stopping', 'restarting', 'deleting']);

function isNotFound(error: unknown): boolean {
	return error instanceof EnvironmentError && error.code === 'not-found';
}

/** Refuses up front when the backend is missing, rather than appearing to begin. */
async function requireAvailable(deps: McpContextDeps): Promise<void> {
	const availability = await deps.environments.availability();
	if (!availability.ok) {
		throw new Error(
			availability.message ??
				'The environments backend is not available in this workspace, so nothing can be started or stopped.'
		);
	}
}

/** The environment `id` names, or an error that says how to find the right one. */
async function environmentFor(deps: McpContextDeps, id: string): Promise<EnvironmentHandle> {
	const handle = await deps.environments.find(id);
	if (!handle) {
		throw new Error(
			`No environment “${id}”. Call list_environments to see which ones exist; BFAST does not create one over MCP.`
		);
	}
	return handle;
}

/**
 * Starts a stack operation and answers at once.
 *
 * The store's per-environment queue is what makes a retry safe: a second Start
 * lands behind the first rather than beside it, so the client that gave up
 * waiting cannot produce two. The backend is asked first, so a Docker that is
 * not installed refuses up front rather than appearing to begin and then
 * failing; the environment is looked up next so that a bad id is a plain error
 * instead of a promise nobody is waiting on; and the failure of the operation
 * itself goes to the log — a client learns the outcome from
 * `list_environments`, which is where an environment's status lives.
 */
async function operate(
	deps: McpContextDeps,
	id: string,
	verb: 'start' | 'stop',
	run: (id: string) => Promise<void>
): Promise<McpActionReport> {
	await requireAvailable(deps);
	await environmentFor(deps, id);

	void run(id).catch((failure: unknown) => {
		deps.log?.(
			`— ${verb === 'start' ? 'Start' : 'Stop'} of ${id} failed: ${errorMessage(failure)}`
		);
	});

	return {
		started: true,
		message: `${verb === 'start' ? 'Starting' : 'Stopping'} the ${id} environment. It takes a while — call list_environments to see when it has finished.`
	};
}

/**
 * The design store, and a ticket that may carry designs — refused in words
 * otherwise. `DesignStore.list` answers `[]` for a ticket that does not exist,
 * which over a port would read as "no documents yet" rather than a typo.
 */
async function designTicket(
	deps: McpContextDeps,
	ticketId: string
): Promise<{ designs: McpDesigns; ticket: TicketSummary }> {
	if (!deps.designs) {
		throw new Error('Technical design documents are not available in this window.');
	}
	const ticket = await deps.store.getSummary(ticketId);
	if (!ticket) {
		throw new Error(`No ticket “${ticketId}” in this workspace’s tracker.`);
	}
	if (!allowsDesigns(ticket.type)) {
		throw new Error(
			`${ticketId} is ${ticket.type === 'ac' ? 'an acceptance criterion' : 'a test case'}; technical design documents belong to an epic or a story.`
		);
	}
	return { designs: deps.designs, ticket };
}

function staleTicket(id: string, updatedAt: string | undefined): Error {
	return new Error(
		`${id} changed since it was read${updatedAt ? ` (it is now at ${updatedAt})` : ''}, so nothing was written. Read it again with get_ticket, apply the change to what is there now, and send that.`
	);
}

/** The ticket's own id first, then everything under it, depth first. */
function subtreeIds(node: TicketNode): string[] {
	return [node.ticket.id, ...node.children.flatMap(subtreeIds)];
}

function staleDesign(designId: string, updatedAt: string | undefined): Error {
	return new Error(
		`${designId} changed since it was read${updatedAt ? ` (it is now at ${updatedAt})` : ''}, so nothing was written. Read it again with get_design, apply the change to what is there now, and send that.`
	);
}

function designSummaryOf(design: DesignSummary): McpDesignSummary {
	return {
		id: design.id,
		ticketId: design.ticketId,
		style: design.style,
		title: design.title,
		fileName: design.fileName,
		...(design.updatedAt === undefined ? {} : { updatedAt: design.updatedAt }),
		...(design.page === undefined ? {} : { page: design.page })
	};
}

function designDocumentOf(document: DesignDocument): McpDesignDocument {
	return {
		...designSummaryOf(document),
		...(document.createdBy === undefined ? {} : { createdBy: document.createdBy }),
		...(document.createdAt === undefined ? {} : { createdAt: document.createdAt }),
		body: document.body
	};
}

function styleOf(style: DesignStyle): McpDesignStyle {
	return {
		id: style.id,
		label: style.label,
		prefix: style.prefix,
		...(style.output === 'html' ? { output: 'html' as const } : {})
	};
}

/** A `TicketDetail` is a `TicketSummary` already; this is only what to answer with. */
function summaryOf(detail: TicketSummary): TicketSummary {
	return {
		id: detail.id,
		key: detail.key,
		type: detail.type,
		title: detail.title,
		status: detail.status,
		...(detail.assignee === undefined ? {} : { assignee: detail.assignee }),
		...(detail.parentId === undefined ? {} : { parentId: detail.parentId }),
		...(detail.service === undefined ? {} : { service: detail.service })
	};
}
