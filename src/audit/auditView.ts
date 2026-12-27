// What the audit tab is shown: one screen, whole, each time something changed.
// Node-free, since both the tab and the host import it.

import type {
	AuditFiles,
	AuditRecord,
	AuditSetup,
	AuditStatus,
	ReplayRecord
} from './auditRun';
import type { SkillVersions } from './auditSkills';
import type { Attack, JournalCommand } from './sandbox/journal';

/** A folder the setup screen offers as a scope. */
export interface AuditScope {
	label: string;
	folder: string;
}

/** A branch the setup screen offers, besides the one that is open here. */
export interface AuditBranch {
	/** As git names it in full. */
	ref: string;
	name: string;
	remote: boolean;
	/** When it was last committed to: `2 days ago`. */
	when: string;
}

/** What an audit would look at, read without a model. */
export interface AuditPreview {
	branch: string;
	head: string;
	dirty: boolean;
	/** The folder where the chosen branch is checked out with work that is not committed, and so not audited. */
	uncommitted?: string;
	/** Parts the skill divides the scope into, and what upstream measured for as many. */
	units: number;
	agents: number;
	hours: number;
	threatModel?: string;
	/** Symbolic links git tracks. The skill wants the user's word on them. */
	links: string[];
	/** Committed files whose names look like a secret: they would be in the sandbox. */
	secrets: string[];
}

export type StepState = 'done' | 'now' | 'todo';

export interface AuditStep {
	title: string;
	about: string;
	state: StepState;
}

/** BFAST running kept attacks itself, after an audit or because someone asked. */
export interface ReplayProgress {
	steps: AuditStep[];
	/** The finding whose attack runs now. */
	running?: string;
	/** The findings this run is about. */
	fingerprints: string[];
	/** Whether it is the replay after an audit, rather than **Reproduce**. */
	afterAudit: boolean;
	/** The command in the replay's journal that is running, for its output. */
	command?: number;
}

export type AuditScreen =
	| {
			kind: 'setup';
			/** Which version of each skill there is. A run's own is in its record. */
			skills: SkillVersions;
			defaults: AuditSetup;
			scopes: AuditScope[];
			/** The branch that is open here; empty when none is. */
			branch: string;
			/** The other ones. */
			branches: AuditBranch[];
			agent: string;
			/** Why nothing can be handed over, when it cannot. */
			unavailable?: string;
			/** Why the agent may run a command on this machine without asking, a sentence each. */
			unasked?: string[];
			/** Why no sandbox is offered, when none is. */
			noSandbox?: string;
			/** The other mode, as far as this machine has it. Absent where there is none. */
			vm?: VmState;
			/** Another audit of this workspace that is still going. */
			busy?: { runId: string; label: string };
	  }
	| { kind: 'preparing'; record: AuditRecord; steps: AuditStep[] }
	/** The sandbox could not be made. Whether to go on without one is the user's to say. */
	| { kind: 'refused'; record: AuditRecord; message: string }
	| {
			kind: 'handover';
			record: AuditRecord;
			sentence: string;
			/** What to allow, and it is only this, when the agent asks to run a command. */
			command?: string;
			/** Where another branch's code is, which the agent has to be allowed to read. */
			checkout?: string;
			/** Why the agent was not opened. */
			error?: string;
			/** Another window prepared it and lost its connection, so whether the agent opened is not known. */
			takenOver?: boolean;
	  }
	| {
			kind: 'running';
			record: AuditRecord;
			status: AuditStatus;
			files: AuditFiles;
			attacks: Attack[];
			commands: JournalCommand[];
			/** How many of the last attacks broke in a row. */
			broke: number;
			trouble?: Trouble;
			/** What to say once it has started more agents than it may. */
			overLimit?: { headline: string; detail: string };
			activity?: AgentActivity;
	  }
	| {
			kind: 'results';
			record: AuditRecord;
			status: AuditStatus;
			files: AuditFiles;
			attacks: Attack[];
			replays: ReplayRecord[];
			replaying?: ReplayProgress;
			trouble?: Trouble;
			/** Why **Reproduce** cannot run now, when it cannot. */
			cannotReproduce?: string;
			agent: string;
	  };

/** What keeps BFAST from its work on a run, once that has gone on for a while. */
export interface Trouble {
	headline: string;
	detail: string;
}

/** What the setup screen says about the Isolated VM. */
export interface VmState {
	/** Still being looked at. */
	checking: boolean;
	/** Why it cannot be used, when it cannot. */
	refusal?: string;
	/** Whether its disk has to be made first. */
	firstTime: boolean;
	/** Whether there is an API key for Claude to work with in there. */
	hasKey: boolean;
}

/** One step of the coding agent's, or of an agent it started. */
export interface AgentLine {
	at: string;
	/** What it was started for; empty for the coding agent itself. */
	agent: string;
	kind: 'does' | 'starts' | 'says' | 'fails';
	text: string;
}

/** What the coding agent is doing, from its own record. Only some agents keep one. */
export interface AgentActivity {
	/** The last few hundred, oldest first. */
	lines: AgentLine[];
	/** Agents it started, and how many of them have not finished. */
	agents: number;
	working: number;
	/** The step that has no answer yet. */
	now?: { agent: string; text: string; at: string };
	/** What it said when it stopped: a question, more often than not. */
	asks?: string;
	lastAt: string;
}

/** Whose output the tab is showing. */
export type AuditOutputOf =
	| { kind: 'command'; n: number }
	/** One line of `replays.jsonl`, by when it ran. */
	| { kind: 'replay'; fingerprint: string; at: string }
	/** The replay that is running now. */
	| { kind: 'live' };

/** The most commands the Log lists. The file has the rest. */
export const MAX_COMMANDS = 1_000;
