// A Security Audit from its first click to its results: prepare, hand over,
// watch, check, replay. docs/audit/full-audit.md §The flow is the spec.
//
// One per window, and not the tab's: an audit runs for hours, the tab may be
// closed meanwhile, and so may VS Code. What it knows about a run is therefore
// on disk, and `resume` picks up whatever was going.
//
// A window that lost its connection goes on for a while where nobody sees it,
// beside the one opened in its place. So a run names the window that looks after
// it, the new one takes it over, and the old one lets go when it sees that.
//
// `vscode`-free. One audit or replay at a time, since a workspace has one
// sandbox at a time.

import { randomUUID } from 'crypto';
import { access, readFile } from 'fs/promises';
import * as path from 'path';
import type { AuditCopy } from '../environments/auditCopy';
import type { CodingAgent } from '../implement/codingAgent';
import { handoffSentence } from '../implement/implementPrompt';
import { errorMessage } from '../platform/errors';
import { ProcessError, type ProcessRunner } from '../platform/runProcess';
import {
	DEFAULT_AUDIT_AGENTS,
	DEFAULT_AUDIT_MODE,
	DEFAULT_AUDIT_PROFILE,
	type AuditMode,
	type CloudflareAuditSettings
} from '../settings/auditSettings';
import {
	environmentComposeFiles,
	environmentMainPort,
	environmentPortVariables,
	environmentProviderId,
	type EnvironmentsSettings
} from '../settings/environmentSettings';
import { serviceLabel, type TestService } from '../settings/testServices';
import { AgentLog, claudeProjects } from './agentLog';
import { auditPrompt, fixPrompt } from './auditPrompt';
import {
	auditStatus,
	checkedFindings,
	isFinished,
	severityRank,
	type AuditFiles,
	type AuditFinding,
	type AuditRecord,
	type AuditSetup,
	type ReplayAnswer
} from './auditRun';
import { runScript } from './auditScripts';
import { DEFAULT_AUDIT_SKILL, isAuditSkill, type SkillVersions } from './auditSkills';
import type { AuditedCode, AuditStore, StoredAudit } from './auditStore';
import { gitLine } from './reviewTarget';
import { AuditTargetError, resolveAuditTarget, type AuditTarget } from './auditTarget';
import { asSentence, overLimitText, type CutOff } from './auditText';
import { count } from './reviewReport';
import { BranchCode, listBranches, uncommittedElsewhere } from './branchCode';
import {
	MAX_COMMANDS,
	type AuditBranch,
	type AuditOutputOf,
	type AuditPreview,
	type AuditScope,
	type AuditScreen,
	type AuditStep,
	type ReplayProgress,
	type Trouble
} from './auditView';
import { brokeInARow, type Attack } from './sandbox/journal';
import { JournalReader } from './sandbox/journalReader';
import { replay, type ReplayAttack } from './sandbox/replay';
import {
	buildSandbox,
	listSandboxes,
	pause,
	projectName,
	removeSandbox,
	sandboxId,
	STALE_MS,
	workspaceKey,
	type Sandbox,
	type SandboxDeps,
	type SandboxRequest,
	type SandboxStep
} from './sandbox/sandboxRunner';
import { looksSecret, sourceFiles } from './sandbox/sourceCopy';
import { INSIDE, NO_API_KEY, type IsolatedVm } from './vm/isolatedVm';
import { SESSIONS_FOLDER } from './vm/results';

/** Upstream's figures for its six phases: agents per unit, and minutes for each at four at a time. */
const AGENTS_PER_UNIT = 2.3;
const MINUTES_PER_AGENT = 6;
const AGENTS_AT_ONCE = 4;

/** How often a live run's files are looked at. */
const POLL_MS = 1_000;
/** A finished run is believed once nothing was written for this long: files land one by one. */
const SETTLE_MS = 3_000;
const MAX_ACTIVITY = 500;
/** A window that is preparing says so at every look. Silent for this long, it is gone. */
const LOST_MS = 15_000;

export interface AuditSettingsNow {
	trackerFolder: string;
	cloudflare: CloudflareAuditSettings | undefined;
	environments: EnvironmentsSettings | undefined;
	services: readonly TestService[];
}

export interface AuditSessionDeps {
	store: AuditStore;
	runner: ProcessRunner;
	agent: CodingAgent;
	/** Absolute path of the skill, and which version of each there is. */
	skillFolder: string;
	skills: SkillVersions;
	/** Absolute path of `sandbox.cjs`. */
	sandboxScript: string;
	root(): string | undefined;
	/** The workspace's folder for worktrees, outside it: another branch's code goes there. */
	worktrees(): string | undefined;
	settings(): AuditSettingsNow;
	/** A line for the output channel. Never given a finding, nor what an attack printed. */
	log?: (line: string) => void;
	/** Injected by tests, which use no Docker. */
	sandbox?: SandboxEngine;
	/** The Isolated VM mode. Without it there is only Local Docker. */
	vm?: AuditVm;
	now?: () => number;
	pollMs?: number;
	settleMs?: number;
	lostMs?: number;
	pause?: (ms: number, signal: AbortSignal) => Promise<void>;
	/** Where the coding agent keeps its sessions. Injected by tests. */
	transcripts?: string;
	/** Why the agent may not ask before it runs a command here, a sentence each. */
	unasked?: () => Promise<string[]>;
}

/** What an audit needs of an Isolated VM, beside what it does with any sealed copy. */
export type AuditVm = Pick<
	IsolatedVm,
	'state' | 'build' | 'handOver' | 'cutOff' | 'open' | 'pull' | 'environment' | 'forget' | 'removeDisk' | 'dispose'
>;

export interface SandboxEngine {
	build(
		request: SandboxRequest,
		onStep: (step: SandboxStep) => void,
		signal: AbortSignal,
		log: (line: string) => void
	): Promise<Sandbox>;
	remove(id: string): Promise<void>;
	list(workspace: string): Promise<{ id: string; createdAt: string }[]>;
}

export function dockerSandbox(runner: ProcessRunner): SandboxEngine {
	const deps: SandboxDeps = { runner };
	return {
		build: (request, onStep, signal, log) => buildSandbox({ ...deps, log }, request, onStep, signal),
		remove: (id) => removeSandbox(deps, id),
		list: (workspace) => listSandboxes(deps, workspace)
	};
}

/** What is going on right now with one run. Gone when it is over: the rest is on disk. */
interface Live {
	runId: string;
	record: AuditRecord;
	stage: 'preparing' | 'refused' | 'handover' | 'watching' | 'finishing';
	step?: SandboxStep | 'write';
	/** Whether the virtual machine's disk had to be made, which is a step only then. */
	madeDisk?: boolean;
	message?: string;
	/** Why the virtual machine cannot be read, and how many looks in a row could not. */
	trouble?: { times: number; message: string };
	command?: string;
	sentence?: string;
	/** Another window is still preparing it. This one waits for that to be done. */
	elsewhere?: boolean;
	/** Another window prepared it. Until the agent was opened from here, nobody knows whether it was. */
	takenOver?: boolean;
	abort: AbortController;
	journal: JournalReader;
	/** What the agent is doing. There from the hand-over on. */
	log?: AgentLog;
	/** Set once it had to be cut off from Claude, for starting far more agents than it may. */
	cutOff?: CutOff;
	/** How many files stay in the virtual machine because they are too big. */
	leftOut?: number;
	/** It is over, but the virtual machine could not be removed, or that it is over not be saved. */
	unclosed?: { endedByUser: boolean; removed: boolean; why: string };
}

interface Replaying extends ReplayProgress {
	runId: string;
	/** The commit it copies, when that is another branch's. */
	commit?: string;
	abort: AbortController;
	journal: JournalReader;
	folder: string;
}

export class AuditSession {
	private readonly listeners = new Set<() => void>();
	private readonly engine: SandboxEngine;
	private live: Live | undefined;
	private replaying: Replaying | undefined;
	private activity: string[] = [];
	/** Why the last preparation came to nothing, until a new one starts. */
	failure: string | undefined;
	private timer: ReturnType<typeof setTimeout> | undefined;
	private disposed = false;
	/** The files as last read, so a poll with nothing new costs a few `stat`s. */
	private seen: { runId: string; stamp: string; files: AuditFiles } | undefined;
	private readonly journals = new Map<string, JournalReader>();
	/** Why the last look came to nothing. */
	private unread: string | undefined;
	/** This window, in the runs it looks after. */
	private readonly window = randomUUID();
	private readonly branches: BranchCode;
	/** The commit the setup screen looks at, when it is another branch's. */
	private previewed: string | undefined;

	constructor(private readonly deps: AuditSessionDeps) {
		this.engine = deps.sandbox ?? dockerSandbox(deps.runner);
		this.branches = new BranchCode(deps);
	}

	onDidChange(listener: () => void): { dispose(): void } {
		this.listeners.add(listener);
		return { dispose: () => void this.listeners.delete(listener) };
	}

	dispose(): void {
		this.disposed = true;
		clearTimeout(this.timer);
		// An audit in preparation was a run of this window. One that is handed over
		// is the agent's, and goes on.
		if (this.live?.stage === 'preparing') {
			this.live.abort.abort();
		}
		this.replaying?.abort.abort();
		this.deps.vm?.dispose();
		this.listeners.clear();
	}

	/** What is going on, for a row or a refusal: the run an audit or a replay is about. */
	get busyWith(): string | undefined {
		return this.live?.runId ?? this.replaying?.runId;
	}

	/** Moves when an audit gets to its next stage, which is when its row has to be drawn again. */
	get stage(): string {
		return [this.live?.runId, this.live?.stage, this.replaying?.runId].join(' ');
	}

	/** The audit that has started more agents than the user allowed. */
	get overLimit(): { runId: string; label: string; agents: number; limit: number } | undefined {
		const live = this.live;
		const agents = live?.log?.activity?.agents ?? 0;
		return live && agents > live.record.maxAgents
			? { runId: live.runId, label: live.record.label, agents, limit: live.record.maxAgents }
			: undefined;
	}

	get log(): readonly string[] {
		return this.activity;
	}

	// ------------------------------------------------------------------ setup

	async setup(): Promise<Extract<AuditScreen, { kind: 'setup' }>> {
		const { cloudflare, services } = this.deps.settings();
		const noSandbox = this.sandboxRefusal();
		const [availability, { branch, branches }, vm, unasked] = await Promise.all([
			this.deps.agent.availability(),
			this.choices(),
			this.deps.vm?.state(() => this.changed()),
			this.deps.unasked?.()
		]);
		const noVm = this.sandboxRefusal('isolated-vm') ?? vm?.refusal;
		const live = this.live;
		return {
			kind: 'setup',
			skills: this.deps.skills,
			defaults: {
				skillId: DEFAULT_AUDIT_SKILL,
				mode: (vm && cloudflare?.mode) ?? DEFAULT_AUDIT_MODE,
				scopes: [],
				profile: cloudflare?.profile ?? DEFAULT_AUDIT_PROFILE,
				maxAgents: cloudflare?.maxAgents ?? DEFAULT_AUDIT_AGENTS,
				sandbox: noSandbox === undefined,
				followLinks: false
			},
			scopes: services.map(
				(service): AuditScope => ({ label: serviceLabel(service), folder: service.folder })
			),
			branch,
			branches,
			agent: this.deps.agent.label,
			...(availability.ok
				? {}
				: { unavailable: availability.message ?? `${this.deps.agent.label} is not available.` }),
			...(unasked?.length ? { unasked } : {}),
			...(noSandbox ? { noSandbox } : {}),
			...(vm ? { vm: { ...vm, ...(noVm ? { refusal: noVm } : {}) } } : {}),
			...(live ? { busy: { runId: live.runId, label: live.record.label } } : {})
		};
	}

	/** The branches there are. None when git cannot say, which the preview then explains. */
	private async choices(): Promise<{ branch: string; branches: AuditBranch[] }> {
		try {
			const { repository, branch } = await this.target();
			const all = await listBranches(this.deps.runner, repository);
			return { branch, branches: all.filter(({ remote, name }) => remote || name !== branch) };
		} catch {
			return { branch: '', branches: [] };
		}
	}

	/** Reads the scope without a model. Throws with a sentence for the setup screen. */
	async preview(
		scopes: readonly string[],
		ref: string | undefined,
		signal: AbortSignal
	): Promise<AuditPreview> {
		const target = await this.target({ ref, signal });
		this.previewed = target.ref ? target.head : undefined;
		// Whoever looks through ten branches is not left with ten copies.
		void this.tidyCode();
		const folders = this.inRepository(target, scopes);
		const [advice, files, uncommitted] = await Promise.all([
			this.advise(target, folders, signal),
			sourceFiles(this.deps.runner, target.checkout, target.ownFolders, signal),
			target.ref
				? uncommittedElsewhere(this.deps.runner, target.repository, target.ref, signal)
				: undefined
		]);
		const agents = Math.max(1, Math.ceil(advice.units * AGENTS_PER_UNIT));
		return {
			branch: target.branch,
			head: target.head,
			dirty: target.dirty,
			...(uncommitted ? { uncommitted } : {}),
			units: advice.units,
			agents,
			hours: Math.round((agents * MINUTES_PER_AGENT) / AGENTS_AT_ONCE / 6) / 10,
			...(advice.threatModel ? { threatModel: advice.threatModel } : {}),
			links: advice.links,
			secrets: files.filter(looksSecret)
		};
	}

	/** The setup screen is gone, and with it the need for what it looked at. */
	leaveSetup(): void {
		this.previewed = undefined;
		void this.tidyCode();
	}

	// ---------------------------------------------------------------- prepare

	/** Makes the run and starts preparing it. Answers its id at once; the rest is `onDidChange`. */
	async start(setup: AuditSetup): Promise<string> {
		this.requireIdle();
		if (!isAuditSkill(setup.skillId)) {
			throw new Error('Choose the skill the audit should follow.');
		}
		const inVm = setup.mode === 'isolated-vm';
		if (inVm) {
			const vm = await this.deps.vm?.state(() => this.changed());
			const refusal = this.sandboxRefusal('isolated-vm') ?? vm?.refusal;
			if (!vm || refusal || !vm.hasKey) {
				throw new Error(refusal ?? NO_API_KEY);
			}
		}
		const target = await this.target({ ref: setup.ref, anew: true });
		this.requireIdle();
		const scopes = this.inRepository(target, setup.scopes);
		const { ref: _, ...chosen } = setup;
		const record: AuditRecord = {
			...chosen,
			...(target.ref ? { ref: target.ref } : {}),
			...(target.branch ? { branch: target.branch } : {}),
			scopes,
			// In a machine there is nothing else to look at.
			sandbox: inVm || (setup.sandbox && this.sandboxRefusal() === undefined),
			label: this.labelOf(target, setup.scopes),
			createdAt: new Date(this.now()).toISOString(),
			head: target.head,
			dirty: target.dirty,
			agent: inVm ? AGENT_IN_VM : this.deps.agent.label,
			skill: this.deps.skills[setup.skillId].commit,
			window: this.window
		};
		const runId = await this.deps.store.begin(record);
		// From here on the record is what keeps its code.
		this.previewed = undefined;
		this.activity = [];
		this.failure = undefined;
		const live: Live = {
			runId,
			record,
			stage: 'preparing',
			abort: new AbortController(),
			journal: this.journalOf(runId)
		};
		this.live = live;
		this.changed();
		void this.prepare(live, target);
		this.schedule();
		return runId;
	}

	/** Stops a preparation. The copy, if there is one, is removed on the way out. */
	stop(runId: string): void {
		const live = this.live;
		if (live?.runId !== runId || live.stage !== 'preparing') {
			return;
		}
		if (!live.elsewhere) {
			live.abort.abort();
			return;
		}
		// The window at work on it sees that the run is gone, and clears up.
		this.live = undefined;
		void this.deps.store
			.discard(runId)
			.catch((error: unknown) => this.note(errorMessage(error)))
			.finally(() => this.changed());
	}

	/** Goes on from "the sandbox could not be made". */
	async continueWithout(runId: string): Promise<void> {
		const live = this.live;
		// Without a copy the agents would only read, on this machine: not what was asked for.
		if (live?.runId !== runId || live.stage !== 'refused' || live.record.mode === 'isolated-vm') {
			return;
		}
		const { record: refused, message } = live;
		live.record = { ...refused, sandbox: false };
		delete live.record.refused;
		live.stage = 'preparing';
		delete live.message;
		this.changed();
		let target: AuditTarget;
		try {
			await this.deps.store.save(runId, live.record);
			target = await this.targetOf(live.record);
		} catch (error) {
			if (live.abort.signal.aborted) {
				await this.abandon(live, error);
				return;
			}
			// Back to the question, which can be answered again.
			this.note(errorMessage(error));
			live.record = refused;
			live.message = `${asSentence(message ?? '')} The audit could not go on without it: ${asSentence(errorMessage(error))}`.trim();
			live.stage = 'refused';
			await this.deps.store.save(runId, refused).catch(() => undefined);
			this.changed();
			return;
		}
		await this.prepare(live, target);
	}

	/** Opens the agent again, for someone who closed it before pressing Enter. */
	async handOverAgain(runId: string): Promise<void> {
		const live = this.live;
		if (live?.runId === runId && live.sentence) {
			delete live.takenOver;
			await this.open(live);
			this.changed();
		}
	}

	private async prepare(live: Live, target: AuditTarget): Promise<void> {
		const { signal } = live.abort;
		const { store } = this.deps;
		const vm = this.vmOf(live.record);
		let sandbox: Sandbox | undefined;
		try {
			const advice = await this.advise(target, live.record.scopes, signal);
			if (live.record.sandbox) {
				// A sandbox of an audit nobody ended. There is one at a time.
				await this.removeAll(target.root);
				try {
					sandbox = await (vm ?? this.engine).build(
						{
							...(await this.sandboxRequest(target, live.runId)),
							source: {
								kind: 'checkout',
								folder: target.checkout,
								files: await sourceFiles(this.deps.runner, target.checkout, target.ownFolders, signal)
							},
							journal: path.join(store.folder(live.runId), 'sandbox'),
							agents: path.join(store.folder(live.runId), 'agents')
						},
						(step) => {
							live.step = step;
							live.madeDisk ||= step === 'disk';
							this.changed();
						},
						signal,
						(line) => this.note(line)
					);
				} catch (error) {
					signal.throwIfAborted();
					const message = errorMessage(error);
					this.note(message);
					live.record = { ...live.record, refused: message };
					await store.save(live.runId, live.record);
					signal.throwIfAborted();
					// Last: from here on the user may go on without, which starts all this anew.
					live.message = message;
					live.stage = 'refused';
					this.changed();
					return;
				}
				live.record = { ...live.record, entry: sandbox.entry, source: sandbox.digest };
			}

			live.step = 'write';
			this.changed();
			if (!(await this.isOurs(live.runId))) {
				// Stopped from another window. Writing now would bring the run back.
				live.abort.abort();
				signal.throwIfAborted();
			}
			await store.refreshSkill();
			const command = !sandbox
				? undefined
				: vm
					? `node ${INSIDE.script} ${sandbox.id}`
					: this.commandOf(sandbox.id);
			const prompt = auditPrompt({
				record: live.record,
				...(vm
					? { skillFolder: INSIDE.skill, checkout: INSIDE.source, outputFolder: INSIDE.run }
					: {
							skillFolder: slashes(store.skillCopy),
							checkout: slashes(target.checkout),
							...(target.ref ? { workspace: slashes(target.root) } : {}),
							outputFolder: slashes(store.folder(live.runId))
						}),
				...(advice.threatModel ? { threatModel: advice.threatModel } : {}),
				...(sandbox && command
					? {
							sandbox: {
								command,
								entry: sandbox.entry,
								services: sandbox.services,
								...(sandbox.hostHeader ? { hostHeader: sandbox.hostHeader } : {})
							}
						}
					: {})
			});
			await store.write(live.runId, 'prompt.md', prompt);
			signal.throwIfAborted();
			live.sentence = this.sentenceOf(live.runId, live.record);
			if (vm && sandbox) {
				await vm.handOver(
					sandbox.id,
					{
						prompt,
						sentence: live.sentence,
						maxAgents: live.record.maxAgents,
						checkout: target.checkout,
						skillFolder: this.deps.skillFolder,
						workspace: workspaceKey(target.root)
					},
					signal
				);
				signal.throwIfAborted();
			} else {
				// In a machine there is nobody to ask for a command.
				live.command = command;
			}
			// Before the agent is opened, and not after: a window that has lost its
			// connection never hears back from that, and the one opened in its place
			// has only what is on disk.
			live.record = { ...live.record, handedOverAt: new Date(this.now()).toISOString() };
			live.stage = 'handover';
			delete live.step;
			live.log = this.logOf(live);
			await store.save(live.runId, live.record);
			this.changed();
			await this.open(live);
			this.changed();
		} catch (error) {
			if (sandbox) {
				await this.removeQuietly(sandbox.id);
			}
			await this.abandon(live, error);
		}
	}

	/** Gives a preparation up. Nothing was handed over, so there is nothing to keep. */
	private async abandon(live: Live, error: unknown): Promise<void> {
		await this.deps.store.discard(live.runId).catch(() => undefined);
		if (!live.abort.signal.aborted) {
			this.failure = errorMessage(error);
			this.note(this.failure);
		}
		this.live = undefined;
		void this.tidyCode();
		this.changed();
	}

	private async open(live: Live): Promise<void> {
		delete live.message;
		try {
			const vm = this.vmOf(live.record);
			if (vm) {
				vm.open(sandboxId(this.deps.root() ?? '', live.runId), live.record.label);
				return;
			}
			await this.deps.agent.open({
				label: `audit of ${live.record.label}`,
				handoffPath: this.deps.store.relative(live.runId, 'prompt.md'),
				message: live.sentence ?? ''
			});
		} catch (error) {
			// The request is written, and the sentence can be pasted by hand.
			live.message = errorMessage(error);
		}
	}

	// ------------------------------------------------------------------ watch

	/**
	 * After a window opened: goes on with the audit that was going, and removes
	 * sandboxes nobody needs any more.
	 */
	async resume(): Promise<void> {
		const root = this.deps.root();
		if (!root || this.live) {
			return;
		}
		const runs = [];
		for (const run of await this.deps.store.list()) {
			const ready =
				run.record.endedAt !== undefined ||
				// Without its request there is nothing to hand over again, nor to wait for.
				(run.record.handedOverAt !== undefined && (await this.deps.store.hasRequest(run.runId)));
			if (ready || (!run.record.handedOverAt && !(await this.isLost(run.runId)))) {
				runs.push(run);
			} else {
				// Its window closed while it was prepared, so no agent ever heard of it.
				await this.deps.store.discard(run.runId);
			}
		}
		const going = runs.find(({ record }) => !record.endedAt);
		if (going && !this.live) {
			await this.take(going);
		}
		void this.tidyCode();
		void this.deps.store.close();
		if (runs.length === 0 && !(await this.deps.store.used())) {
			// Docker is asked only in a workspace that has audited something.
			return;
		}
		const keep = going ? sandboxId(root, going.runId) : undefined;
		for (const { id, createdAt } of await this.sandboxes()) {
			const old = this.now() - Date.parse(createdAt) > STALE_MS;
			if ((id !== keep || old) && !this.replaying) {
				await this.removeQuietly(id);
			}
		}
	}

	/** Makes a run this window's, or waits for the window that is still preparing it. */
	private async take({ runId, record }: StoredAudit): Promise<void> {
		const waiting = !record.handedOverAt && !record.refused;
		const live: Live = {
			runId,
			record: waiting ? record : { ...record, window: this.window },
			// `poll` moves it on when the agent has written something.
			stage: waiting ? 'preparing' : record.handedOverAt ? 'handover' : 'refused',
			...(waiting ? { elsewhere: true } : { takenOver: true }),
			...(record.refused ? { message: record.refused } : {}),
			abort: new AbortController(),
			journal: this.journalOf(runId)
		};
		if (record.handedOverAt) {
			live.sentence = this.sentenceOf(runId, record);
			live.log = this.logOf(live);
			// The entry is known only once a sandbox was made.
			if (record.sandbox && record.entry && record.mode === DEFAULT_AUDIT_MODE) {
				live.command = this.commandOf(sandboxId(this.deps.root() ?? '', runId));
			}
		}
		this.live = live;
		if (!waiting) {
			await this.deps.store.save(runId, live.record);
		}
		this.schedule(0);
		this.changed();
	}

	/** One look at a run another window is preparing. */
	private async follow(live: Live, record: AuditRecord | undefined): Promise<void> {
		const { runId } = live;
		if (record?.handedOverAt || record?.refused) {
			await this.take({ runId, record });
			return;
		}
		if (record && !(await this.isLost(runId))) {
			return;
		}
		this.live = undefined;
		await this.deps.store.discard(runId);
		if (live.record.sandbox) {
			await this.removeQuietly(sandboxId(this.deps.root() ?? '', runId));
		}
		this.failure = 'The VS Code window that was preparing this audit is gone, and it was not ready yet. Prepare it again.';
		this.note(this.failure);
	}

	/** Whether the run is there and this window looks after it. */
	private async isOurs(runId: string): Promise<boolean> {
		return (await this.deps.store.record(runId))?.window === this.window;
	}

	/** Whether the window that was preparing a run has gone silent. */
	private async isLost(runId: string): Promise<boolean> {
		return Date.now() - (await this.deps.store.lastBeat(runId)) > (this.deps.lostMs ?? LOST_MS);
	}

	/** The user's own end of it: the sandbox goes, and BFAST stops watching. The agent is theirs to stop. */
	async end(runId: string): Promise<void> {
		const live = this.live;
		if (live?.runId !== runId || live.stage === 'preparing' || live.stage === 'finishing') {
			return;
		}
		if (live.stage === 'refused') {
			clearTimeout(this.timer);
			this.live = undefined;
			await this.deps.store.discard(runId);
			this.changed();
			return;
		}
		const again = live.unclosed !== undefined;
		try {
			await this.settle(live, async () => {
				// The screen has said it already, so whoever presses this now knows.
				const known = live.trouble?.message;
				const why = again ? undefined : await this.bringOut(live, true);
				if (why !== undefined && !known) {
					live.trouble = { times: TROUBLED_LOOKS, message: why };
					throw new Error(
						`The last results could not be fetched from the virtual machine, so it is still there. ${asSentence(why)} End the audit again to remove it without them.`
					);
				}
				await this.close(live, true, again);
			});
		} catch (error) {
			if (again) {
				// Asked for twice: it must not stand in the way of the next audit.
				this.live = undefined;
				this.changed();
			}
			throw error;
		}
	}

	/** The last of a run. Nothing else happens to it meanwhile, and when this fails the run is as it was. */
	private async settle(live: Live, work: () => Promise<void>): Promise<void> {
		const { stage } = live;
		live.stage = 'finishing';
		try {
			// Still ours until the sandbox is gone: nothing else may start meanwhile.
			await work();
			this.live = undefined;
		} catch (error) {
			live.stage = stage;
			throw error;
		} finally {
			this.changed();
		}
	}

	/** Whether a look that waited for something may go on: the run may have been ended meanwhile. */
	private isWatched(live: Live): boolean {
		return live === this.live && live.stage !== 'finishing' && !this.disposed;
	}

	private schedule(ms = this.deps.pollMs ?? POLL_MS): void {
		clearTimeout(this.timer);
		if (this.disposed || !this.live) {
			return;
		}
		this.timer = setTimeout(() => void this.poll().finally(() => this.schedule()), ms);
		this.timer.unref?.();
	}

	private async poll(): Promise<void> {
		const live = this.live;
		if (!live || live.stage === 'finishing') {
			return;
		}
		try {
			const { store } = this.deps;
			const record = await store.record(live.runId);
			const caught = !record && (await store.lastBeat(live.runId)) > 0;
			if (!this.isWatched(live) || caught) {
				// Read in the middle of a write: the next look sees it whole.
				return;
			}
			if (live.elsewhere) {
				await this.follow(live, record);
				return;
			}
			if (record?.window !== this.window) {
				this.letGo(live);
				return;
			}
			if (live.stage === 'preparing' || live.stage === 'refused') {
				await store.beat(live.runId);
				return;
			}
			const { unclosed } = live;
			if (unclosed) {
				await this.settle(live, () => this.close(live, unclosed.endedByUser));
				return;
			}
			const troubled = live.trouble?.message;
			await this.bringOut(live);
			if (troubled !== live.trouble?.message) {
				this.changed();
			}
			const before = this.seen;
			const files = await this.filesOf(live.runId, live.record);
			const moved = await live.journal.read();
			// It helps to follow an audit, and must never stop one.
			const did = (await live.log?.read().catch(() => false)) ?? false;
			if (!this.isWatched(live)) {
				return;
			}
			if (live.stage === 'handover' && (files.metadata || live.log?.started)) {
				live.stage = 'watching';
			}
			await this.holdToLimit(live);
			const running = live.journal.commands.some((command) => !command.ended);
			if (moved || did || running || this.seen !== before) {
				this.changed();
			}
			const status = auditStatus(live.record, files, this.now());
			const settled =
				files.lastWrite !== undefined &&
				Date.now() - files.lastWrite >= (this.deps.settleMs ?? SETTLE_MS);
			if (isFinished(status) && settled) {
				// Asked again: reading the files took a while, and this window may have been
				// closed or replaced meanwhile. Two would run the attacks on one copy.
				if (!(await this.isOurs(live.runId)) || !this.isWatched(live)) {
					return;
				}
				await this.settle(live, () => this.finish(live, files));
			}
			this.unread = undefined;
		} catch (error) {
			const why = live.unclosed ? errorMessage(error) : `The audit could not be read: ${errorMessage(error)}`;
			// Every look says the same until it is over.
			if (why !== this.unread) {
				this.deps.log?.(why);
			}
			this.unread = why;
		}
	}

	/**
	 * In a virtual machine a hook turns away every agent over the limit. This is
	 * for the case that it was got around: far over, the audit loses Claude. Not
	 * at once, since what Claude Code starts for itself is counted here too.
	 */
	private async holdToLimit(live: Live): Promise<void> {
		const vm = this.vmOf(live.record);
		const over = this.overLimit;
		if (!vm || live.cutOff?.done || !over || over.agents <= over.limit * 2) {
			return;
		}
		const told = live.cutOff !== undefined;
		const started = `The agent started ${over.agents} agents and may start ${over.limit}`;
		try {
			await vm.cutOff(sandboxId(this.deps.root() ?? '', live.runId));
			live.cutOff = { done: true };
			this.note(`${started}, so it was cut off from Claude.`);
		} catch (error) {
			// It goes on using the user's key, so the next look tries again.
			live.cutOff = { done: false, why: errorMessage(error) };
			if (!told) {
				this.note(`${started}, but it could not be cut off from Claude: ${errorMessage(error)}`);
			}
		}
	}

	/**
	 * Gets what was written in a virtual machine, which is what the rest of a look
	 * reads. Never rejects: answers why it could not.
	 */
	private async bringOut(live: Live, now = false): Promise<string | undefined> {
		const vm = this.vmOf(live.record);
		if (!vm) {
			return undefined;
		}
		try {
			const id = sandboxId(this.deps.root() ?? '', live.runId);
			const { length } = await vm.pull(id, this.deps.store.folder(live.runId), { now });
			delete live.trouble;
			if (length > (live.leftOut ?? 0)) {
				live.leftOut = length;
				this.note(`Too big to fetch from the virtual machine, so left there: ${count(length, 'file')}.`);
			}
			return undefined;
		} catch (error) {
			const why = errorMessage(error);
			const times = (live.trouble?.times ?? 0) + 1;
			// Once is a machine that is busy. More often, and the user has to know.
			live.trouble = { times, message: times < TROUBLED_LOOKS ? '' : why };
			return why;
		}
	}

	/** Another window took the run over, or stopped it. What it needs is not this one's to remove. */
	private letGo(live: Live): void {
		if (live.stage === 'preparing') {
			// Only a stop takes a run away this early, and `prepare` clears up after one.
			live.abort.abort();
			return;
		}
		this.live = undefined;
		this.changed();
	}

	/** The agent is done: BFAST carries out the confirmed attacks itself, then lets the sandbox go. */
	private async finish(live: Live, files: AuditFiles): Promise<void> {
		const { runId } = live;
		// Before a virtual machine is rolled back, which ends whatever was in it. The
		// results are here already, or it would not be known to be over.
		const why = await this.bringOut(live, true);
		if (why !== undefined) {
			this.note(`The last of what the agent wrote could not be fetched: ${why}`);
		}
		const root = this.deps.root();
		const confirmed = checkedFindings(files).filter((finding) => finding.verdict === 'confirmed');
		const id = root ? sandboxId(root, runId) : '';
		const up =
			live.record.sandbox &&
			confirmed.length > 0 &&
			(await this.sandboxes()).some((sandbox) => sandbox.id === id);
		if (up) {
			await this.replay(runId, live.record, confirmed, { afterAudit: true });
		}
		await this.close(live, false);
	}

	/**
	 * Lets the sandbox go and writes down that it is over. When that fails, every
	 * look tries it again. `atLast`: a machine that cannot be removed is left there.
	 */
	private async close(live: Live, endedByUser: boolean, atLast = false): Promise<void> {
		const { runId, record } = live;
		const root = this.deps.root();
		let removed = live.unclosed?.removed ?? false;
		try {
			if (root && record.sandbox && !removed) {
				const id = sandboxId(root, runId);
				// The agents are in a machine, at work with the user's key.
				await (this.vmOf(record) && !atLast ? this.remove(id) : this.removeQuietly(id));
			}
			removed = true;
			const checks = await this.deps.store.keptChecks(runId, this.codeOf(record));
			await this.deps.store.save(runId, {
				...record,
				endedAt: new Date(this.now()).toISOString(),
				...(endedByUser ? { endedByUser: true } : {}),
				...(Object.keys(checks).length > 0 ? { checks } : {})
			});
		} catch (error) {
			live.unclosed = { endedByUser, removed, why: errorMessage(error) };
			throw new Error(`${unclosedText(removed)}. ${asSentence(errorMessage(error))}`);
		}
		void this.tidyCode();
	}

	// ----------------------------------------------------------------- replay

	/** Why kept attacks cannot be run now, or `undefined`. */
	cannotReproduce(mode?: AuditMode): string | undefined {
		return this.live
			? `The audit of ${this.live.record.label} is still going, and there is one sandbox at a time.`
			: this.replaying
				? 'BFAST is running attacks already.'
				: this.sandboxRefusal(mode);
	}

	/** Runs kept attacks on the code as it is now: of the findings named, or of every confirmed one. */
	async reproduce(runId: string, fingerprints?: readonly string[]): Promise<void> {
		const record = await this.deps.store.record(runId);
		if (!record) {
			throw new Error('This audit is not there any more.');
		}
		const refusal = this.cannotReproduce(record.mode);
		if (refusal) {
			throw new Error(refusal);
		}
		if (record.ref) {
			// Said here, where someone waits for an answer: the branch may be merged and gone.
			await this.target({ ref: record.ref });
		}
		const files = await this.filesOf(runId, record);
		const findings = checkedFindings(files).filter((finding) =>
			fingerprints
				? finding.verdict !== 'rejected' && fingerprints.includes(finding.fingerprint)
				: finding.verdict === 'confirmed'
		);
		await this.replay(runId, record, findings, { afterAudit: false });
	}

	skipReplay(): void {
		this.replaying?.abort.abort();
	}

	private async replay(
		runId: string,
		record: AuditRecord,
		findings: AuditFinding[],
		{ afterAudit }: { afterAudit: boolean }
	): Promise<void> {
		if (this.replaying || findings.length === 0) {
			return;
		}
		const { store } = this.deps;
		const root = this.deps.root() ?? '';
		const vm = this.vmOf(record);
		const stampOf = new Date(this.now()).toISOString().replace(/:/g, '-');
		const folder = `replays/${stampOf}`;
		const journal = new JournalReader(path.join(store.folder(runId), ...folder.split('/')));
		const replaying: Replaying = {
			runId,
			afterAudit,
			fingerprints: findings.map((finding) => finding.fingerprint),
			steps: [],
			abort: new AbortController(),
			journal,
			folder
		};
		this.replaying = replaying;
		if (!afterAudit) {
			this.activity = [];
		}
		const { signal } = replaying.abort;
		const show = (at: 'build' | 'run' | 'remove', about = ''): void => {
			replaying.steps = replaySteps(at, about, afterAudit, record.ref && record.branch, vm !== undefined);
			this.changed();
		};
		show('build');

		const kept = await this.attacksOf(runId);
		const attacks: ReplayAttack[] = [...findings]
			.sort((a, b) => severityRank(a) - severityRank(b))
			.map(({ fingerprint }) => {
				const shown = kept.attacks.find((attack) => attack.fingerprint === fingerprint)?.shown;
				const script = shown && kept.reader.scriptFile(shown);
				return { fingerprint, ...(script ? { script } : {}) };
			});

		let copies = 0;
		let current: string | undefined;
		// The audit's own copy holds its untouched source. It goes once that is taken.
		let source: SandboxRequest['source'] | undefined;
		let code = { head: record.head, dirty: record.dirty, digest: record.source ?? '' };
		try {
			// After an audit the code comes out of its own copy, so any target will do.
			const target = await this.target(afterAudit ? { signal } : { ref: record.ref, anew: true, signal });
			if (!afterAudit) {
				code = { ...code, head: target.head, dirty: target.dirty };
				if (target.ref) {
					replaying.commit = target.head;
				}
			}
			await replay(
				{
					fresh: async () => {
						show('build');
						// A virtual machine is rolled back instead of made again, so it keeps its id.
						const from: SandboxRequest['source'] = afterAudit || (vm && source)
							? (source ?? { kind: 'sandbox', id: sandboxId(root, runId), digest: code.digest })
							: {
									kind: 'checkout',
									folder: target.checkout,
									files: await sourceFiles(this.deps.runner, target.checkout, target.ownFolders, signal)
								};
						const id =
							vm && from.kind === 'sandbox'
								? from.id
								: sandboxId(root, runId, `-r${stampOf.replace(/\D/g, '').slice(-9)}${++copies}`);
						if (current && from.kind === 'checkout') {
							await this.removeQuietly(current);
						}
						// Known before it is built, so that a stop removes it too.
						current = id;
						const built = await (vm ?? this.engine).build(
							{
								...(await this.sandboxRequest(target, runId)),
								id,
								source: from,
								journal: journal.folder
							},
							(step) => this.note(VM_STEPS.find((entry) => entry.step === step)?.title ?? step),
							signal,
							(line) => this.note(line)
						);
						code.digest = built.digest;
						if (afterAudit || vm) {
							source = { kind: 'sandbox', id, digest: built.digest };
						}
					},
					run: async (attack) => {
						replaying.running = attack.fingerprint;
						show('run');
						const env = vm && current ? await vm.environment(current, journal.folder) : {};
						return this.runKept(attack, current ?? '', replaying, env);
					},
					pause: async (ms) => {
						show('run', 'The script broke. The app may still be starting, so BFAST runs it again.');
						await (this.deps.pause ?? pause)(ms, signal);
					},
					now: () => this.now(),
					answer: async (fingerprint, answer: ReplayAnswer, detail) => {
						await store.addReplay(runId, {
							at: new Date(this.now()).toISOString(),
							fingerprint,
							answer,
							sameCode: afterAudit || (code.digest !== '' && code.digest === record.source),
							head: code.head,
							dirty: code.dirty,
							...(detail.log ? { log: detail.log } : {}),
							...(detail.code === undefined ? {} : { code: detail.code }),
							...(detail.ms === undefined ? {} : { ms: detail.ms }),
							...(detail.message ? { message: detail.message } : {})
						});
						delete replaying.running;
						delete replaying.command;
						this.changed();
					},
					remove: async () => {
						show('remove');
						if (current) {
							await this.removeQuietly(current);
						}
					}
				},
				attacks,
				signal
			);
		} catch (error) {
			this.note(errorMessage(error));
		} finally {
			this.replaying = undefined;
			if (!afterAudit) {
				void this.tidyCode();
			}
			this.changed();
		}
	}

	/** Runs a kept script byte for byte, through the same command the agent used. */
	private async runKept(
		attack: Required<ReplayAttack>,
		sandbox: string,
		replaying: Replaying,
		env: NodeJS.ProcessEnv
	): Promise<{ code: number | undefined; ms: number; log?: string }> {
		const { signal } = replaying.abort;
		const started = this.now();
		const running = this.deps.runner({
			executable: process.execPath,
			args: [this.deps.sandboxScript, sandbox, 'attack', attack.fingerprint, '--agent', 'bfast'],
			env: { ...process.env, ...env, ELECTRON_RUN_AS_NODE: '1' },
			stdin: await readFile(attack.script)
		});
		const stop = (): void => running.cancel();
		signal.addEventListener('abort', stop, { once: true });
		// The output is on screen while it runs.
		const watch = setInterval(() => {
			void replaying.journal.read().then(() => {
				replaying.command = replaying.journal.commands.at(-1)?.n;
				this.changed();
			});
		}, 500);
		let code: number | undefined;
		let refused = '';
		try {
			code = (await running.completed).code ?? undefined;
		} catch (error) {
			signal.throwIfAborted();
			if (!(error instanceof ProcessError) || error.code !== 'failed') {
				throw error;
			}
			code = error.result?.code ?? undefined;
			refused = error.result?.stderr ?? '';
		} finally {
			clearInterval(watch);
			signal.removeEventListener('abort', stop);
		}
		await replaying.journal.read();
		const last = replaying.journal.commands.at(-1);
		if (last?.fingerprint !== attack.fingerprint || !last.ended) {
			// The script did not run it at all, which is not an answer about the app.
			throw new Error(refused.trim().replace(/^sandbox: /, '').slice(0, 300) || 'the sandbox did not run the attack.');
		}
		return {
			code,
			ms: last.ms ?? this.now() - started,
			log: `${replaying.folder}/log/${String(last.n).padStart(4, '0')}.txt`
		};
	}

	// ------------------------------------------------------------------- show

	/** The screen a run's tab is on. `undefined` when there is no such run. */
	async screen(runId: string): Promise<AuditScreen | undefined> {
		const live = this.live?.runId === runId ? this.live : undefined;
		if (live?.stage === 'preparing') {
			return {
				kind: 'preparing',
				record: live.record,
				steps: live.elsewhere ? [ELSEWHERE_STEP] : prepareSteps(live, live.record.agent)
			};
		}
		if (live?.stage === 'refused') {
			return { kind: 'refused', record: live.record, message: live.message ?? '' };
		}
		if (live?.stage === 'handover' && !live.unclosed) {
			return {
				kind: 'handover',
				record: live.record,
				sentence: live.sentence ?? '',
				...(live.command ? { command: live.command } : {}),
				...(live.record.ref ? { checkout: this.branches.folder(live.record.head) } : {}),
				...(live.message ? { error: live.message } : {}),
				...(live.takenOver ? { takenOver: true } : {})
			};
		}
		const record = live?.record ?? (await this.deps.store.record(runId));
		if (!record) {
			return undefined;
		}
		const files = followed(await this.filesOf(runId, record), live);
		const { reader, attacks } = await this.attacksOf(runId);
		const activity = live?.log?.activity;
		const status = auditStatus(record, files, this.now());
		const replaying = this.replaying?.runId === runId ? this.replaying : undefined;
		const trouble = live && troubleOf(live);
		if (live && !isFinished(status)) {
			return {
				kind: 'running',
				record,
				status,
				files,
				attacks,
				commands: reader.commands.slice(-MAX_COMMANDS),
				broke: brokeInARow(reader.commands),
				...(trouble ? { trouble } : {}),
				...(this.overLimit ? { overLimit: overLimitText(record, this.overLimit.agents, live.cutOff) } : {}),
				...(activity ? { activity } : {})
			};
		}
		const cannotReproduce = this.cannotReproduce(record.mode);
		return {
			kind: 'results',
			record,
			status,
			files,
			attacks,
			replays: await this.deps.store.replays(runId),
			...(trouble ? { trouble } : {}),
			...(replaying
				? {
						replaying: {
							steps: replaying.steps,
							fingerprints: replaying.fingerprints,
							afterAudit: replaying.afterAudit,
							...(replaying.running ? { running: replaying.running } : {}),
							...(replaying.command ? { command: replaying.command } : {})
						}
					}
				: {}),
			...(cannotReproduce ? { cannotReproduce } : {}),
			agent: this.deps.agent.label
		};
	}

	/** What one command, or one replay, printed. */
	async output(runId: string, of: AuditOutputOf): Promise<string> {
		switch (of.kind) {
			case 'command':
				return (await this.attacksOf(runId)).reader.output(of.n);
			case 'live': {
				const replaying = this.replaying?.runId === runId ? this.replaying : undefined;
				return replaying?.command ? replaying.journal.output(replaying.command) : '';
			}
			case 'replay': {
				const found = (await this.deps.store.replays(runId)).find(
					(entry) => entry.at === of.at && entry.fingerprint === of.fingerprint
				);
				const place = /^(replays\/[^/]+)\/log\/(\d{4,})\.txt$/.exec(found?.log ?? '');
				const folder = place ? this.deps.store.inside(runId, place[1]) : undefined;
				return folder && place ? new JournalReader(folder).output(Number(place[2])) : '';
			}
		}
	}

	/** Where a command's kept script lies, absolute. */
	async scriptFile(runId: string, n: number): Promise<string | undefined> {
		const { reader } = await this.attacksOf(runId);
		const command = reader.commands.find((entry) => entry.n === n);
		return command && reader.scriptFile(command);
	}

	async rows(): Promise<
		{ run: StoredAudit; files: AuditFiles; attacks: Attack[]; replays: Awaited<ReturnType<AuditStore['replays']>> }[]
	> {
		const runs = await this.deps.store.list();
		if (runs.length === 0) {
			return [];
		}
		const rows = [];
		// One after another: a run not read before starts the skill's validators.
		for (const run of runs) {
			const live = this.live?.runId === run.runId ? this.live : undefined;
			rows.push({
				run: live ? { ...run, record: live.record } : run,
				files: followed(await this.deps.store.files(run.runId, this.codeOf(run.record)), live),
				attacks: (await this.attacksOf(run.runId)).attacks,
				replays: await this.deps.store.replays(run.runId)
			});
		}
		return rows;
	}

	/** The runs whose sandbox is still up. Empty when Docker cannot be asked. */
	async sandboxRuns(): Promise<string[]> {
		const root = this.deps.root();
		const runs = root ? await this.deps.store.list() : [];
		if (!root || !runs.some(({ record }) => record.sandbox)) {
			return [];
		}
		const up = (await this.sandboxes()).map((sandbox) => sandbox.id);
		return runs.map((run) => run.runId).filter((runId) => up.some((id) => id.startsWith(sandboxId(root, runId))));
	}

	/**
	 * The copies there are now, for the Environments section: the one being made
	 * included, and the ones a replay makes. Empty when Docker cannot be asked.
	 */
	async copies(): Promise<AuditCopy[]> {
		const root = this.deps.root();
		const runs = root ? (await this.deps.store.list()).filter(({ record }) => record.sandbox) : [];
		if (!root || runs.length === 0) {
			return [];
		}
		const ids = new Set((await this.sandboxes()).map(({ id }) => id));
		const { live, replaying } = this;
		if (live?.stage === 'preparing' && live.record.sandbox) {
			// Docker knows nothing of it while the files are copied.
			ids.add(sandboxId(root, live.runId));
		}
		return [...ids].sort().flatMap((id) => {
			const run = runs.find(({ runId }) => id.startsWith(sandboxId(root, runId)));
			if (!run) {
				return [];
			}
			const { runId, record } = run;
			const state =
				live?.runId === runId && live.stage === 'preparing'
					? 'preparing'
					: record.endedAt && replaying?.runId !== runId
						? 'left'
						: 'running';
			return [
				{
					projectName: projectName(id),
					runId,
					label: record.label,
					createdAt: record.createdAt,
					...(record.branch ? { branch: record.branch } : {}),
					...(record.mode === 'isolated-vm' ? { vm: true } : {}),
					state,
					about:
						state === 'preparing'
							? 'Preparing…'
							: state === 'left'
								? 'Left over'
								: replaying?.runId === runId
									? 'Running · BFAST runs the attacks again'
									: live?.stage === 'handover'
										? `Running · press Enter in ${record.agent}`
										: live?.stage === 'watching'
											? 'Running · under attack'
											: 'Running'
				}
			];
		});
	}

	/** Removes a run's sandbox by hand. Refused while an attack may be using it. */
	async removeSandboxOf(runId: string): Promise<void> {
		if (this.busyWith === runId) {
			throw new Error('This audit is still going. Use **End audit** in its tab.');
		}
		const root = this.deps.root();
		for (const { id } of root ? await this.sandboxes() : []) {
			if (root && id.startsWith(sandboxId(root, runId))) {
				this.deps.vm?.forget(id);
				await this.engine.remove(id);
			}
		}
		this.changed();
	}

	/** Why a run cannot be deleted now, or `undefined`. */
	cannotDelete(runId: string): string | undefined {
		return this.live?.runId === runId
			? 'This audit is still going. End it in its tab first.'
			: this.replaying?.runId === runId
				? 'BFAST is running this audit’s attacks again. Wait for it, or skip the rest in its tab.'
				: undefined;
	}

	/** Deletes a run with everything that came of it. There is no way back. */
	async delete(runId: string): Promise<void> {
		const refusal = this.cannotDelete(runId);
		if (refusal) {
			throw new Error(refusal);
		}
		// Also what keeps a name that is no run's away from the folder it would lead to.
		if (!(await this.deps.store.record(runId))) {
			throw new Error('This audit is not there any more.');
		}
		// First, and not at all when it fails: its row is the only way to remove it later.
		await this.removeSandboxOf(runId);
		await this.deps.store.discard(runId);
		this.journals.delete(runId);
		void this.tidyCode();
		this.changed();
	}

	/** Hands a finding to the coding agent to fix. */
	async fix(runId: string, fingerprint: string): Promise<void> {
		const { store, agent } = this.deps;
		const { record, finding, index } = await this.finding(runId, fingerprint);
		const shown = (await this.attacksOf(runId)).attacks.find(
			(attack) => attack.fingerprint === fingerprint
		)?.shown;
		const file = `fix/${index + 1}.md`;
		await store.write(
			runId,
			file,
			fixPrompt(finding, {
				record,
				...(shown?.script ? { script: store.relative(runId, `sandbox/${shown.script}`) } : {})
			})
		);
		const handoffPath = store.relative(runId, file);
		await agent.open({
			label: `fix for ${record.label}`,
			handoffPath,
			message: handoffSentence(handoffPath)
		});
	}

	async finding(
		runId: string,
		fingerprint: string
	): Promise<{ record: AuditRecord; finding: AuditFinding; index: number }> {
		const record = await this.deps.store.record(runId);
		const findings = record ? checkedFindings(await this.filesOf(runId, record)) : [];
		const index = findings.findIndex((entry) => entry.fingerprint === fingerprint);
		if (!record || index < 0) {
			throw new Error('This finding is not there any more.');
		}
		return { record, finding: findings[index], index };
	}

	/**
	 * Where to open a place a finding names: in the folder that was audited, or,
	 * for another branch, as the file was in that commit. Its folder is BFAST's
	 * own, and what somebody typed there would be lost.
	 */
	async codeFor(runId: string): Promise<{ folder: string } | { commit: string }> {
		const record = await this.deps.store.record(runId);
		return record?.ref ? { commit: record.head } : { folder: (await this.target()).checkout };
	}

	/** The remote's address with no credentials in it, for the question before a ticket is made. */
	async remote(): Promise<string | undefined> {
		const { repository } = await this.target();
		const url = await gitLine(this.deps.runner, repository, ['remote', 'get-url', 'origin']);
		return url?.replace(/^([a-z+]+:\/\/)[^@/]*@/i, '$1');
	}

	// ---------------------------------------------------------------- helpers

	/** What the agent's input is filled with. */
	private sentenceOf(runId: string, { mode }: Pick<AuditRecord, 'mode'>): string {
		return handoffSentence(
			mode === 'isolated-vm' ? INSIDE.request : this.deps.store.relative(runId, 'prompt.md')
		);
	}

	/** The virtual machine's side of a run, for one that has it. */
	private vmOf({ mode }: Pick<AuditRecord, 'mode'>): AuditVm | undefined {
		return mode === 'isolated-vm' ? this.deps.vm : undefined;
	}

	/** Removes what makes the Isolated VM's audits start fast. The next one makes it again. */
	async removeVmDisk(): Promise<void> {
		await this.deps.vm?.removeDisk(workspaceKey(this.deps.root() ?? ''));
		this.changed();
	}

	private logOf({ runId, record }: Pick<Live, 'runId' | 'record'>): AgentLog {
		const inVm = record.mode === 'isolated-vm';
		return new AgentLog({
			// A machine's own record is brought out with its results.
			projects: inVm
				? path.join(this.deps.store.folder(runId), SESSIONS_FOLDER)
				: (this.deps.transcripts ?? claudeProjects()),
			root: inVm ? INSIDE.source : (this.deps.root() ?? ''),
			target: inVm
				? INSIDE.source
				: record.ref
					? this.branches.folder(record.head)
					: (this.deps.root() ?? ''),
			sentence: this.sentenceOf(runId, record),
			since: Date.parse(record.handedOverAt ?? record.createdAt) || 0
		});
	}

	/** What the agent starts every command with. */
	private commandOf(sandbox: string): string {
		return `node ${shellPath(slashes(this.deps.sandboxScript))} ${sandbox}`;
	}

	private now(): number {
		return (this.deps.now ?? Date.now)();
	}

	private changed(): void {
		for (const listener of this.listeners) {
			listener();
		}
	}

	private note(text: string): void {
		// Docker's lines name the copy in full each time, and there is only one.
		const line = text.trimEnd().replace(/bfast-audit-[a-z0-9-]*\d{17}(-r\d+)?[-_]/g, '');
		this.activity = [...this.activity, line].slice(-MAX_ACTIVITY);
		this.deps.log?.(line);
		this.changed();
	}

	private requireIdle(): void {
		const going = this.live?.record.label;
		if (going !== undefined || this.replaying) {
			throw new Error(
				going === undefined
					? 'BFAST is still running kept attacks. Wait for it, or skip the rest.'
					: `The audit of ${going} is still going. End it before starting another one.`
			);
		}
	}

	/** The folder that is open here, or the last commit of `ref`. `anew`: see `BranchCode.ensure`. */
	private target(options: { ref?: string; anew?: boolean; signal?: AbortSignal } = {}): Promise<AuditTarget> {
		const { ref, anew, signal } = options;
		return resolveAuditTarget(
			this.deps.runner,
			this.deps.root(),
			this.deps.settings().trackerFolder,
			{
				...(ref ? { ref } : {}),
				code: (commit) => this.branches.ensure(commit, { anew, signal }),
				...(signal ? { signal } : {})
			}
		);
	}

	/** The target a run was made for: a branch may have moved on since. */
	private async targetOf({ ref, branch, head }: AuditRecord): Promise<AuditTarget> {
		const target = await this.target();
		return ref
			? { ...target, checkout: await this.branches.ensure(head), head, dirty: false, branch: branch ?? '', ref }
			: target;
	}

	/** What the validators need of a run's code, which is made ready only when they are run. */
	private codeOf(record: AuditRecord): AuditedCode {
		return {
			checkout: async () => (await this.targetOf(record)).checkout,
			...(record.checks ? { checks: record.checks } : {})
		};
	}

	/** Removes the code of branches nobody looks at any more. Never rejects. */
	private async tidyCode(): Promise<void> {
		const runs = await this.deps.store.list().catch(() => []);
		await this.branches.tidy([
			...runs.flatMap(({ record }) => (record.ref && !record.endedAt ? [record.head] : [])),
			...(this.previewed ? [this.previewed] : []),
			...(this.replaying?.commit ? [this.replaying.commit] : [])
		]);
	}

	/** Scopes are chosen relative to the workspace, and the skill reads the repository. */
	private inRepository(target: AuditTarget, scopes: readonly string[]): string[] {
		return scopes.map((scope) => {
			const folder = path.posix.normalize([target.folder, scope].filter(Boolean).join('/'));
			if (folder.startsWith('..') || folder.startsWith('/') || /[\n`|]/.test(folder)) {
				throw new AuditTargetError(`${scope} is not a folder of this repository.`);
			}
			return folder.replace(/\/$/, '');
		});
	}

	private labelOf(target: AuditTarget, scopes: readonly string[]): string {
		if (scopes.length === 0) {
			return path.basename(target.repository);
		}
		const services = this.deps.settings().services;
		return scopes
			.map((scope) => {
				const service = services.find((entry) => entry.folder === scope);
				return service ? serviceLabel(service) : scope;
			})
			.join(', ')
			.slice(0, 80);
	}

	private sandboxRefusal(mode: AuditMode = DEFAULT_AUDIT_MODE): string | undefined {
		const { cloudflare, environments } = this.deps.settings();
		if (mode === 'isolated-vm' && !this.deps.vm) {
			return 'There is no Isolated VM here.';
		}
		if (cloudflare?.sandbox === 'none' && mode === DEFAULT_AUDIT_MODE) {
			return 'The sandbox is switched off in the settings.';
		}
		return environmentProviderId(environments) === 'docker-compose'
			? undefined
			: 'The sandbox needs environments that run on Docker Compose.';
	}

	private async sandboxRequest(
		target: AuditTarget,
		runId: string
	): Promise<Omit<SandboxRequest, 'source' | 'journal'>> {
		const { cloudflare, environments } = this.deps.settings();
		const values = cloudflare?.sandboxEnvFile;
		// A branch can have its own. One that git ignores is only in the open folder.
		const [repository] = values
			? await existing([target.checkout, target.repository], [target.folder, values])
			: [];
		return {
			id: sandboxId(target.root, runId),
			workspace: workspaceKey(target.root),
			folder: target.folder,
			composeFiles: environmentComposeFiles(environments),
			portVariables: environmentPortVariables(environments),
			mainPort: environmentMainPort(environments),
			...(values
				? {
						envFile: {
							file: path.join(repository ?? target.repository, target.folder, values),
							repository: repository ?? target.repository
						}
					}
				: {})
		};
	}

	private async advise(
		target: AuditTarget,
		scopes: readonly string[],
		signal: AbortSignal
	): Promise<{ units: number; threatModel?: string; links: string[] }> {
		const ask = (...links: string[]): ReturnType<typeof runScript> =>
			runScript(
				{ runner: this.deps.runner, skillFolder: this.deps.skillFolder },
				'advise.cjs',
				[
					...['--repo', target.checkout, '--request', 'deep', '--json', ...links],
					...scopes.flatMap((scope) => ['--scope', scope])
				],
				target.checkout,
				signal
			);
		let answer = await ask();
		let links: string[] = [];
		if (answer.code === 11) {
			links = trackedLinks(await this.linksOf(target, signal));
			answer = await ask('--skip-symlinks');
		}
		if (answer.code !== 0) {
			throw new Error(answer.message || 'The repository could not be read.');
		}
		const advice = JSON.parse(answer.stdout) as {
			units?: unknown;
			threat_model?: unknown;
		};
		const model = advice.threat_model;
		const threatModel =
			typeof model === 'string'
				? model
				: typeof model === 'object' && model !== null
					? String((model as { path?: unknown }).path ?? '')
					: '';
		return {
			units: typeof advice.units === 'number' ? advice.units : 0,
			...(threatModel ? { threatModel } : {}),
			links
		};
	}

	private async linksOf(target: AuditTarget, signal: AbortSignal): Promise<string> {
		return (await gitLine(this.deps.runner, target.checkout, ['ls-files', '-s', '-z'], signal)) ?? '';
	}

	private journalOf(runId: string): JournalReader {
		let reader = this.journals.get(runId);
		if (!reader) {
			reader = new JournalReader(path.join(this.deps.store.folder(runId), 'sandbox'));
			this.journals.set(runId, reader);
		}
		return reader;
	}

	private async attacksOf(runId: string): Promise<{ reader: JournalReader; attacks: Attack[] }> {
		const reader = this.journalOf(runId);
		await reader.read();
		return { reader, attacks: reader.attacks(this.now()) };
	}

	private async filesOf(runId: string, record: AuditRecord): Promise<AuditFiles> {
		const stamp = await this.deps.store.stamp(runId);
		if (this.seen?.runId === runId && this.seen.stamp === stamp) {
			return this.seen.files;
		}
		const files = await this.deps.store.files(runId, this.codeOf(record));
		this.seen = { runId, stamp, files };
		return files;
	}

	private async sandboxes(): Promise<{ id: string; createdAt: string }[]> {
		const root = this.deps.root();
		return root ? this.engine.list(workspaceKey(root)).catch(() => []) : [];
	}

	private async removeAll(root: string): Promise<void> {
		for (const { id } of await this.engine.list(workspaceKey(root)).catch(() => [])) {
			await this.removeQuietly(id);
		}
	}

	private async remove(id: string): Promise<void> {
		this.deps.vm?.forget(id);
		await this.engine.remove(id);
	}

	private async removeQuietly(id: string): Promise<void> {
		try {
			await this.remove(id);
		} catch (error) {
			this.note(`A sandbox could not be removed: ${errorMessage(error)}. Use Remove Sandbox in Code Quality.`);
		}
	}
}

const SANDBOX_STEPS: { step: SandboxStep; title: string; about: string }[] = [
	{
		step: 'copy',
		title: 'Copy the source',
		about: 'Files git ignores stay behind, so your .env is not in the copy.'
	},
	{ step: 'start', title: 'Start the copy', about: 'No port is opened on this machine.' },
	{ step: 'seal', title: 'Cut the network off', about: 'The containers move to a sealed network.' },
	{
		step: 'check',
		title: 'Check that it is sealed',
		about: 'Every container is tried: the Internet, and services of this machine.'
	}
];

/** What an Isolated VM adds around them. */
const VM_STEPS: typeof SANDBOX_STEPS = [
	{
		step: 'disk',
		title: 'Make the virtual machine’s disk',
		about: 'Debian, Docker and Claude Code. Only the first time, and it takes a few minutes.'
	},
	{
		step: 'machine',
		title: 'Start the virtual machine',
		about: 'It has the Internet while your stack is built, and nothing on this network.'
	},
	...SANDBOX_STEPS,
	{
		step: 'lock',
		title: 'Take the machine’s network away',
		about: 'From outside, so nothing inside can bring it back. Then it is kept, to be rolled back to.'
	}
];

/** In a virtual machine there is one agent, whatever Implement hands over to. */
const AGENT_IN_VM = 'Claude Code';
/** Looks at a machine that fail in a row before it is said. */
const TROUBLED_LOOKS = 5;

const unclosedText = (removed: boolean): string =>
	removed
		? 'The end of this audit could not be saved'
		: 'The virtual machine could not be removed, so Claude Code goes on in it';

/** What keeps BFAST from its work on a run, for whichever screen the run is on. */
function troubleOf({ unclosed, trouble }: Live): Trouble | undefined {
	return unclosed
		? { headline: unclosedText(unclosed.removed), detail: `${asSentence(unclosed.why)} BFAST keeps trying.` }
		: trouble?.message
			? {
					headline: 'BFAST cannot look into the virtual machine',
					detail: `${asSentence(trouble.message)} It keeps trying. What is shown here is what came out before.`
				}
			: undefined;
}

/** A run's files, with what the agent's own record adds: that it began, and that it is at work. */
function followed(files: AuditFiles, live: Live | undefined): AuditFiles {
	const activity = live?.log?.activity;
	return activity
		? {
				...files,
				started: true,
				agents: Math.max(files.agents, activity.agents),
				lastWrite: Math.max(files.lastWrite ?? 0, Date.parse(activity.lastAt))
			}
		: files;
}

const slashes = (file: string): string => file.replace(/\\/g, '/');

const ELSEWHERE_STEP: AuditStep = {
	title: 'Another VS Code window is preparing it',
	about: 'The one that lost its connection. The audit goes on here as soon as it is ready.',
	state: 'now'
};

function prepareSteps(live: Live, agent: string): AuditStep[] {
	const inVm = live.record.mode === 'isolated-vm';
	const all = [
		...(inVm
			? VM_STEPS.filter(({ step }) => step !== 'disk' || live.madeDisk)
			: live.record.sandbox
				? SANDBOX_STEPS
				: []),
		inVm
			? {
					step: 'write' as const,
					title: `Put ${agent} in, with the request`,
					about: 'Your API key stays outside. A gate adds it to what goes to Claude.'
				}
			: { step: 'write' as const, title: `Write the request for ${agent}`, about: '' }
	];
	const at = all.findIndex(({ step }) => step === live.step);
	return all.map(({ title, about }, index) => ({
		title,
		about,
		state: index < at ? 'done' : index === Math.max(at, 0) ? 'now' : 'todo'
	}));
}

function replaySteps(
	at: 'build' | 'run' | 'remove',
	about: string,
	afterAudit: boolean,
	branch: string | undefined,
	inVm: boolean
): AuditStep[] {
	const all = [
		{
			step: 'build',
			title: afterAudit
				? inVm
					? 'Roll the virtual machine back'
					: 'Build a fresh copy of the stack'
				: branch
					? `Copy the last commit of ${branch}, and seal the copy`
					: 'Copy the code as it is now, and seal the copy',
			about: !afterAudit
				? 'Your own stack is not touched.'
				: inVm
					? 'To before the agents came. What they left in it is gone.'
					: 'The copy the agents used goes away.'
		},
		{ step: 'run', title: 'Run each attack again', about: 'The same files, byte for byte. No agent takes part.' },
		{ step: 'remove', title: inVm ? 'Remove the machine' : 'Remove the copy', about: '' }
	];
	const now = all.findIndex(({ step }) => step === at);
	return all.map((entry, index) => ({
		title: entry.title,
		about: index === now && about ? about : entry.about,
		state: index < now ? 'done' : index === now ? 'now' : 'todo'
	}));
}

/** Those of `folders` that hold the file `parts` name. */
async function existing(folders: readonly string[], parts: readonly string[]): Promise<string[]> {
	const found = await Promise.all(
		folders.map((folder) =>
			access(path.join(folder, ...parts)).then(
				() => true,
				() => false
			)
		)
	);
	return folders.filter((_, index) => found[index]);
}

/** `git ls-files -s -z`: mode, id, stage, a tab and the path. */
function trackedLinks(listing: string): string[] {
	return listing
		.split('\0')
		.filter((entry) => entry.startsWith('120000 '))
		.map((entry) => entry.slice(entry.indexOf('\t') + 1));
}

/** Quoted only when it has to be: the path of an extension can hold a space. */
function shellPath(file: string): string {
	return /^[\w@%+=:,./-]+$/.test(file) ? file : `"${file.replace(/(["$`\\])/g, '\\$1')}"`;
}
