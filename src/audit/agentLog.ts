// What the coding agent is doing right now, read from the record Claude Code
// keeps of its own sessions. docs/audit/full-audit.md §What the agent is doing
// is the spec.
//
// The skill's files say how far an audit is, and they come late: the first one
// minutes after Enter, the next when a whole agent is done. Claude Code writes a
// line for every step, its agents' included, to
// `~/.claude/projects/<folder>/<session>.jsonl`. That format is nobody's
// promise, so everything here is read forgivingly and nothing depends on it: with
// no such file, or one that cannot be read, the tab shows what it showed before.
//
// Only a session that was given this audit's request is read, and only from
// there on. What it says goes to the tab, never to a log or a file: it can name
// a defect. `vscode`-free.

import { readdir, readFile, realpath, stat } from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import type { AgentActivity, AgentLine } from './auditView';
import { plainText } from './sandbox/journalReader';
import { LineTail } from './lineTail';

/** The most the tab is given. */
const MAX_LINES = 300;
const MAX_TEXT = 400;
const MAX_ASKS = 1_500;
/** A session can be long before it is handed an audit. */
const MOST_BYTES = 32 * 1024 * 1024;
/** Once a session is found, another is looked for this often: the request can be pasted twice. */
const LOOK_AGAIN = 10;
/** A file system rounds the time a file was written, some down by two seconds. */
const ROUNDED_MS = 2_000;
/** A helper silent for this long was stopped, or its end was never written down. */
const GONE_MS = 30 * 60_000;

/** Steps that say nothing about the audit. */
const SILENT = /^(ToolSearch|TodoWrite|Task(Create|Update|List|Get|Output|Stop))$/;
const SPAWNS = /^(Agent|Task)$/;

type Json = Record<string, unknown>;

/** Where Claude Code keeps its sessions, a folder for each folder it ran in. */
export const claudeProjects = (): string =>
	path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');

/** `/home/me/my_app` → `-home-me-my-app`. */
export const projectFolder = (folder: string): string => folder.replace(/[^a-zA-Z0-9]/g, '-');

export interface AgentLogOptions {
	/** `claudeProjects()`, or a test's own. */
	projects: string;
	/** The folder the agent runs in. */
	root: string;
	/**
	 * The folder it audits, which paths are shown relative to. When that is not
	 * `root`, a file read in `root` shows its whole path: it is not the code
	 * that was asked for.
	 */
	target: string;
	/** The sentence it was handed. A run's id is in it, so no other session has it. */
	sentence: string;
	/** When, in milliseconds. A session not written since then cannot have it. */
	since: number;
}

interface Agent {
	tail: LineTail;
	name: string;
	/** Calls with no answer yet. */
	open: Map<string, { text: string; at: string; quiet: boolean }>;
	/** Whether its last word was its last. */
	done: boolean;
	/** When it last wrote, in milliseconds; 0 before it did. */
	lastAt: number;
}

interface Session {
	main: Agent;
	folder: string;
	agents: Map<string, Agent>;
	startedAt: string;
}

export class AgentLog {
	private readonly candidates = new Map<string, LineTail>();
	private readonly sessions = new Map<string, Session>();
	private lines: AgentLine[] = [];
	private asks: string | undefined;
	private lastAt = 0;
	private looks = 0;
	private folders: string[] | undefined;
	private reading: Promise<boolean> = Promise.resolve(false);

	constructor(private readonly options: AgentLogOptions) {}

	/** Whether the agent got the request, which is when somebody pressed Enter. */
	get started(): boolean {
		return this.sessions.size > 0;
	}

	/** Takes in what was written since; answers whether anything was. */
	read(): Promise<boolean> {
		this.reading = this.reading.catch(() => false).then(() => this.readOn());
		return this.reading;
	}

	get activity(): AgentActivity | undefined {
		if (!this.started) {
			return undefined;
		}
		const all = [...this.sessions.values()].flatMap((session) => [
			session.main,
			...[...session.agents.values()].filter((agent) => agent.lastAt > 0)
		]);
		const helpers = all.filter((agent) => agent.name !== '');
		const atWork = helpers.filter((agent) => !agent.done && Date.now() - agent.lastAt < GONE_MS);
		const open = all
			.filter((agent) => agent.name === '' || atWork.includes(agent))
			.flatMap(({ name, open: calls }) => [...calls.values()].map((call) => ({ agent: name, ...call })))
			.filter((call) => !call.quiet)
			.sort((a, b) => a.at.localeCompare(b.at))
			.at(-1);
		return {
			lines: this.lines,
			agents: helpers.length,
			working: atWork.length,
			lastAt: new Date(this.lastAt).toISOString(),
			...(open ? { now: { agent: open.agent, text: open.text, at: open.at } } : {}),
			// A main agent that stopped is waiting for its helpers while one is at work.
			...(this.asks && atWork.length === 0 ? { asks: this.asks } : {})
		};
	}

	private async readOn(): Promise<boolean> {
		let moved = false;
		if (!this.started || this.looks++ % LOOK_AGAIN === 0) {
			moved = await this.look();
		}
		for (const session of this.sessions.values()) {
			moved = this.take(session, session.main, await session.main.tail.read()) || moved;
			for (const agent of await this.helpers(session)) {
				moved = this.take(session, agent, await agent.tail.read()) || moved;
			}
		}
		return moved;
	}

	/** Looks for a session that was given the request. */
	private async look(): Promise<boolean> {
		const { projects, root, sentence, since } = this.options;
		// The agent names the folder by its real path, which a link can hide.
		this.folders ??= [...new Set([root, await realpath(root).catch(() => root)])].map((folder) =>
			path.join(projects, projectFolder(folder))
		);
		let found = false;
		for (const folder of this.folders) {
			for (const name of await readdir(folder).catch(() => [])) {
				const file = path.join(folder, name);
				if (!name.endsWith('.jsonl') || this.sessions.has(file)) {
					continue;
				}
				const written = await stat(file).then((about) => about.mtimeMs, () => 0);
				if (written < since - ROUNDED_MS) {
					continue;
				}
				const tail = this.candidates.get(file) ?? new LineTail(file, MOST_BYTES);
				this.candidates.set(file, tail);
				const lines = await tail.read();
				const at = lines.findIndex((line) => line.includes(sentence) && isRequest(parse(line), sentence));
				if (at < 0) {
					continue;
				}
				const session: Session = {
					main: newAgent(tail, ''),
					folder: path.join(file.replace(/\.jsonl$/, ''), 'subagents'),
					agents: new Map(),
					startedAt: String(parse(lines[at]).timestamp ?? '')
				};
				this.sessions.set(file, session);
				this.candidates.delete(file);
				this.take(session, session.main, lines.slice(at + 1));
				this.lastAt = Math.max(this.lastAt, Date.parse(session.startedAt) || written);
				found = true;
			}
		}
		return found;
	}

	private async helpers(session: Session): Promise<Agent[]> {
		for (const name of await readdir(session.folder).catch(() => [])) {
			const id = /^agent-(.+)\.jsonl$/.exec(name)?.[1];
			if (id && !session.agents.has(id)) {
				const about = parse(
					await readFile(path.join(session.folder, `agent-${id}.meta.json`), 'utf8').catch(() => '')
				);
				const label = clean(about.description, 60) || `agent ${session.agents.size + 1}`;
				session.agents.set(id, newAgent(new LineTail(path.join(session.folder, name), MOST_BYTES), label));
			}
		}
		return [...session.agents.values()];
	}

	private take(session: Session, agent: Agent, lines: readonly string[]): boolean {
		let moved = false;
		for (const line of lines) {
			// Most of a session is bookkeeping, and some of it is long.
			if (!/"type":\s*"(user|assistant)"/.test(line)) {
				continue;
			}
			const entry = parse(line);
			const at = String(entry.timestamp ?? '');
			if ((entry.type !== 'user' && entry.type !== 'assistant') || at < session.startedAt) {
				continue;
			}
			moved = true;
			agent.lastAt = Date.parse(at) || Date.now();
			this.lastAt = Math.max(this.lastAt, agent.lastAt);
			if (agent.name === '') {
				this.asks = undefined;
			}
			this.lines.push(...this.linesOf(agent, entry, at));
		}
		if (this.lines.length > MAX_LINES || moved) {
			// Files are read one after another, and their steps happened at once.
			this.lines = [...this.lines].sort((a, b) => a.at.localeCompare(b.at)).slice(-MAX_LINES);
		}
		return moved;
	}

	private linesOf(agent: Agent, entry: Json, at: string): AgentLine[] {
		const message = object(entry.message);
		const blocks = Array.isArray(message.content) ? message.content.map(object) : [];
		const line = (kind: AgentLine['kind'], text: string): AgentLine[] =>
			text ? [{ at, agent: agent.name, kind, text }] : [];

		if (entry.type === 'user') {
			agent.done = false;
			if (textOf(message.content).startsWith('[Request interrupted by user')) {
				agent.done = true;
				agent.open.clear();
				this.asks = agent.name === '' ? 'You interrupted it.' : this.asks;
				return line('fails', 'Interrupted');
			}
			return blocks.flatMap((block) => {
				const call = agent.open.get(String(block.tool_use_id));
				agent.open.delete(String(block.tool_use_id));
				// An attack answers with its exit code, which is no failure of the agent's.
				return block.is_error === true && call && !call.text.startsWith('Sandbox')
					? line('fails', clean(textOf(block.content), MAX_TEXT))
					: [];
			});
		}

		// A limit that was reached, or a request that failed: it does not go on by itself.
		const failed = entry.isApiErrorMessage === true;
		agent.done = failed || message.stop_reason === 'end_turn';
		return blocks.flatMap((block) => {
			if (block.type === 'text') {
				if (agent.name === '' && agent.done) {
					this.asks = clean(block.text, MAX_ASKS, true) || undefined;
				}
				return line(failed ? 'fails' : 'says', clean(block.text, MAX_TEXT));
			}
			if (block.type !== 'tool_use') {
				return [];
			}
			const name = String(block.name ?? '');
			const input = object(block.input);
			const spawns = SPAWNS.test(name);
			const quiet = spawns || SILENT.test(name);
			const text = spawns ? clean(input.description, MAX_TEXT) || 'an agent' : this.callText(name, input);
			agent.open.set(String(block.id), { text, at, quiet });
			if (name === 'AskUserQuestion' && agent.name === '') {
				this.asks = text;
			}
			return SILENT.test(name) ? [] : line(spawns ? 'starts' : name === 'AskUserQuestion' ? 'says' : 'does', text);
		});
	}

	/** One call as a person would say it: `Read src/auth.ts`. */
	private callText(name: string, input: Json): string {
		if (name === 'AskUserQuestion') {
			const questions = Array.isArray(input.questions) ? input.questions.map(object) : [];
			return clean(questions.map((entry) => entry.question).join('\n'), MAX_ASKS, true) || 'A question for you';
		}
		if (name === 'Bash') {
			const command = String(input.command ?? '');
			const sandbox = /sandbox\.cjs['"]?\s+\S+\s+(\w+)(?:\s+(?!--)(\S+))?/.exec(command);
			return sandbox
				? clean(`Sandbox: ${sandbox[1]} ${sandbox[2] ?? ''}`, MAX_TEXT)
				: clean(input.description || command, MAX_TEXT);
		}
		const detail = ['file_path', 'pattern', 'path', 'query', 'url', 'description', 'skill']
			.map((key) => input[key])
			.find((value) => typeof value === 'string' && value.trim() !== '');
		const short = String(detail ?? '').split(this.options.target + path.sep).join('');
		return clean(`${name.replace(/^mcp__.+__/, '')} ${short}`, MAX_TEXT);
	}
}

const newAgent = (tail: LineTail, name: string): Agent => ({
	tail,
	name,
	open: new Map(),
	done: false,
	lastAt: 0
});

/** Whether a person sent this with the sentence in it. What a tool read does not count. */
function isRequest(entry: Json, sentence: string): boolean {
	return entry.type === 'user' && entry.isMeta !== true && textOf(object(entry.message).content).includes(sentence);
}

/** The text of a message or of a tool's answer. */
function textOf(content: unknown): string {
	return typeof content === 'string'
		? content
		: (Array.isArray(content) ? content.map(object) : [])
				.map((block) => (typeof block.text === 'string' ? block.text : ''))
				.filter(Boolean)
				.join('\n');
}

/** One line of it, or all its lines, without control characters. */
function clean(value: unknown, most: number, lines = false): string {
	const text = plainText(typeof value === 'string' ? value : '').trim();
	const shown = lines ? text : text.replace(/\s+/g, ' ');
	return shown.length > most ? `${shown.slice(0, most - 1)}…` : shown;
}

function parse(text: string): Json {
	try {
		return object(JSON.parse(text));
	} catch {
		return {};
	}
}

function object(value: unknown): Json {
	return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Json) : {};
}
