// What ran in an audit's sandbox: the journal `audit/sandbox.cjs` keeps, as
// types, a forgiving reader, and the attack list the tab draws from it.
// docs/audit/attacks.md §What the script writes down is the format.
//
// Node-free, because the audit tab bundles it.

/** How long the script lets a command run. The script's own constant, held together by a test. */
export const COMMAND_LIMIT_MS = 120_000;

/** Past its limit by this much with no end, a command's agent is gone. */
const GONE_MS = 30_000;

/** What an attack's exit code says. Anything but these two is not an answer. */
export const EXIT_SHOWN = 10;
export const EXIT_NOT_SHOWN = 11;

export type AttackResult = 'shown' | 'not-shown' | 'broke';

export function attackResult(code: number | null | undefined): AttackResult {
	return code === EXIT_SHOWN ? 'shown' : code === EXIT_NOT_SHOWN ? 'not-shown' : 'broke';
}

export interface JournalCommand {
	/** Its number, which names its output: `log/0041.txt`. */
	n: number;
	at: string;
	/** `attack`, `run`, `logs` or `restart`. */
	kind: string;
	agent: string;
	/** What the agent said it was for. */
	about?: string;
	/** An attack's finding, the attempt, and the script's first comment. */
	fingerprint?: string;
	attempt?: number;
	/** The kept file, relative to the journal. */
	script?: string;
	title?: string;
	/** Everything but an attack: what was run. */
	command?: string;
	ended: boolean;
	code?: number;
	ms?: number;
}

/** `running` and `stopped` are a command with no end yet, and one that will not get one. */
export type AttackState = AttackResult | 'running' | 'stopped';

export interface Attack {
	fingerprint: string;
	title: string;
	/** The latest attempt's. */
	state: AttackState;
	agent: string;
	tries: number;
	last: JournalCommand;
	/** The latest attempt that answered *shown*, which is the one a replay runs. */
	shown?: JournalCommand;
}

/** The commands so far, by number. Fed whole lines; the reader holds back a cut one. */
export class Journal {
	private readonly byNumber = new Map<number, JournalCommand>();

	/** Whether anything changed. A line that is not an event is skipped. */
	add(lines: readonly string[]): boolean {
		let changed = false;
		for (const line of lines) {
			changed = this.addLine(line) || changed;
		}
		return changed;
	}

	get commands(): JournalCommand[] {
		return [...this.byNumber.values()].sort((a, b) => a.n - b.n);
	}

	private addLine(line: string): boolean {
		let raw: Record<string, unknown>;
		try {
			raw = JSON.parse(line) as Record<string, unknown>;
		} catch {
			return false;
		}
		if (typeof raw !== 'object' || raw === null || !isNumber(raw.n)) {
			return false;
		}
		if (raw.event === 'start') {
			this.byNumber.set(raw.n, {
				n: raw.n,
				at: text(raw.at),
				kind: text(raw.kind),
				agent: text(raw.agent),
				...(text(raw.for) ? { about: text(raw.for) } : {}),
				...(text(raw.fingerprint) ? { fingerprint: text(raw.fingerprint) } : {}),
				...(isNumber(raw.attempt) ? { attempt: raw.attempt } : {}),
				...(text(raw.script) ? { script: text(raw.script) } : {}),
				...(text(raw.title) ? { title: text(raw.title) } : {}),
				...(text(raw.command) ? { command: text(raw.command) } : {}),
				ended: false
			});
			return true;
		}
		const started = this.byNumber.get(raw.n);
		if (raw.event !== 'end' || !started) {
			return false;
		}
		this.byNumber.set(raw.n, {
			...started,
			ended: true,
			...(isNumber(raw.code) ? { code: raw.code } : {}),
			...(isNumber(raw.ms) ? { ms: raw.ms } : {})
		});
		return true;
	}
}

export function commandState(command: JournalCommand, now: number): AttackState {
	if (command.ended) {
		return attackResult(command.code);
	}
	const started = Date.parse(command.at);
	return now - started > COMMAND_LIMIT_MS + GONE_MS ? 'stopped' : 'running';
}

/** A row per finding under test, the one that moved last on top. */
export function attacks(commands: readonly JournalCommand[], now: number): Attack[] {
	const rows = new Map<string, Attack>();
	for (const command of commands) {
		if (command.kind !== 'attack' || !command.fingerprint) {
			continue;
		}
		const before = rows.get(command.fingerprint);
		const state = commandState(command, now);
		const shown = state === 'shown' ? command : before?.shown;
		rows.set(command.fingerprint, {
			fingerprint: command.fingerprint,
			title: command.title ?? before?.title ?? command.fingerprint,
			state,
			agent: command.agent,
			tries: (before?.tries ?? 0) + 1,
			last: command,
			...(shown ? { shown } : {})
		});
	}
	return [...rows.values()].sort((a, b) => b.last.n - a.last.n);
}

/** How many of the newest finished attacks broke in a row: an app that went down looks like that. */
export function brokeInARow(commands: readonly JournalCommand[]): number {
	const ended = commands.filter((command) => command.kind === 'attack' && command.ended);
	const lastAnswer = ended.map((command) => attackResult(command.code) !== 'broke').lastIndexOf(true);
	return ended.length - 1 - lastAnswer;
}

/** `log/0041.txt`, relative to the journal. */
export function logName(n: number): string {
	return `log/${String(n).padStart(4, '0')}.txt`;
}

function text(value: unknown): string {
	return typeof value === 'string' ? value : '';
}

function isNumber(value: unknown): value is number {
	return typeof value === 'number' && Number.isFinite(value);
}
