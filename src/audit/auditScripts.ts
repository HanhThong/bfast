// The two scripts of the shipped skill a review runs, and what their exit codes
// mean. docs/audit/skill.md §The scripts is the contract, checked against the
// real files by `bundledAuditSkill.test.ts`.
//
// The exit code and the JSON a script writes are what BFAST reads. What it
// prints goes to the output channel and is never parsed.

import { access, readFile, rm, writeFile } from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { ProcessError, summariseStderr, type ProcessRunner } from '../platform/runProcess';
import {
	DEFAULT_DIFF_BYTES,
	DEFAULT_FAIL_ON,
	DEFAULT_MIN_CONFIDENCE,
	type CloudflareAuditSettings
} from '../settings/auditSettings';
import { AUDIT_SKILLS } from './auditSkills';
import { gitLine, type ReviewTarget } from './reviewTarget';

/** Where the skill whose scripts these are sits inside the extension. */
export const SKILL_FOLDER = `${AUDIT_SKILLS.cloudflare.module}/${AUDIT_SKILLS.cloudflare.folder}`;

/**
 * How long a script may be silent. They print only at the end, so this bounds
 * the whole of one: generous for the diff of a large repository, and still an
 * end to a git that waits on a lock.
 */
const SCRIPT_IDLE_MS = 5 * 60_000;

/** The files of one run, all in its folder. */
export interface RunFiles {
	packet: string;
	meta: string;
	reply: string;
	check: string;
	verdicts: string;
	result: string;
	/** The ignore list git is handed while the packet is built. */
	excludes: string;
}

export function runFiles(folder: string): RunFiles {
	return {
		packet: path.join(folder, 'packet.md'),
		meta: path.join(folder, 'meta.json'),
		reply: path.join(folder, 'reply.txt'),
		check: path.join(folder, 'check.md'),
		verdicts: path.join(folder, 'verdicts.txt'),
		result: path.join(folder, 'result.json'),
		excludes: path.join(folder, 'excludes')
	};
}

export type BuildResult =
	| { kind: 'packet' }
	| { kind: 'nothing' }
	| { kind: 'failed'; message: string };

export type GateResult =
	| { kind: 'passed' }
	| { kind: 'blocked' }
	| { kind: 'not-completed'; message: string }
	/** Findings block and none is certain: the second check decides. */
	| { kind: 'check' }
	/** Nothing blocks, but the packet did not hold every changed line. */
	| { kind: 'partial' }
	| { kind: 'failed'; message: string };

export interface ScriptResult {
	/** `undefined` when there was none. */
	code: number | undefined;
	/** Its last line of complaint; empty after a success. */
	message: string;
	stdout: string;
	stderr: string;
}

export interface ScriptDeps {
	runner: ProcessRunner;
	/** Absolute path of `SKILL_FOLDER`. */
	skillFolder: string;
	/** Everything a script prints. */
	onOutput?: (text: string) => void;
}

export function packetArgs(
	target: Pick<ReviewTarget, 'checkout' | 'base'>,
	files: RunFiles,
	settings: CloudflareAuditSettings | undefined
): string[] {
	return [
		...['--repo', target.checkout],
		// Always named: left out, the script guesses from CI variables.
		...['--base', target.base],
		...['--head', 'WORKTREE'],
		...['--max-diff-bytes', String(settings?.maxDiffBytes ?? DEFAULT_DIFF_BYTES)],
		...['--out', files.packet],
		...['--meta', files.meta]
	];
}

/** `second` is which run of the gate this is, when the second check is on. */
export function gateArgs(
	target: Pick<ReviewTarget, 'checkout'>,
	files: RunFiles,
	settings: CloudflareAuditSettings | undefined,
	second?: 'ask' | 'answer'
): string[] {
	return [
		...['--input', files.reply],
		...['--meta', files.meta],
		...['--repo', target.checkout],
		...['--fail-on', settings?.failOn ?? DEFAULT_FAIL_ON],
		...['--min-confidence', settings?.minConfidence ?? DEFAULT_MIN_CONFIDENCE],
		...['--json', files.result],
		...(second === 'ask' ? ['--check-packet', files.check, '--packet', files.packet] : []),
		...(second === 'answer' ? ['--verdicts', files.verdicts] : [])
	];
}

export async function buildPacket(
	deps: ScriptDeps,
	target: ReviewTarget,
	files: RunFiles,
	settings: CloudflareAuditSettings | undefined,
	signal: AbortSignal
): Promise<BuildResult> {
	const { code, message } = await runScript(
		deps,
		'diff-review/build-packet.cjs',
		packetArgs(target, files, settings),
		target.checkout,
		signal,
		excludesEnvironment(files)
	);
	switch (code) {
		case 0:
			return { kind: 'packet' };
		case 10:
			return { kind: 'nothing' };
		default:
			return { kind: 'failed', message };
	}
}

export async function runGate(
	deps: ScriptDeps,
	target: ReviewTarget,
	files: RunFiles,
	settings: CloudflareAuditSettings | undefined,
	signal: AbortSignal,
	second?: 'ask' | 'answer'
): Promise<GateResult> {
	await rm(files.result, { force: true });
	const { code, message } = await runScript(
		deps,
		'diff-review/gate.cjs',
		gateArgs(target, files, settings, second),
		target.checkout,
		signal
	);
	// Node exits 1 for a script that crashed, which is also the gate's "blocked".
	// Only a gate that decided has written its result.
	if (code !== 2 && !(await exists(files.result))) {
		return { kind: 'failed', message };
	}
	switch (code) {
		case 0:
			return { kind: 'passed' };
		case 1:
			return { kind: 'blocked' };
		case 2:
			return { kind: 'not-completed', message };
		case 3:
			// Only an answer to `--check-packet`; from any other run it is a code
			// this version does not know.
			return second === 'ask' ? { kind: 'check' } : { kind: 'failed', message };
		case 4:
			return { kind: 'partial' };
		default:
			// Never a pass: an update that adds a code must not turn into a green tab.
			return { kind: 'failed', message };
	}
}

/**
 * Runs one script on the editor's own Node, falling back to the user's: the
 * scripts need Node 18, and only the editor's version is known.
 *
 * Answers the exit code, `undefined` when there was none. Rejects only when it
 * was stopped.
 */
export async function runScript(
	deps: ScriptDeps,
	script: string,
	args: string[],
	cwd: string,
	signal: AbortSignal,
	env: NodeJS.ProcessEnv = {}
): Promise<ScriptResult> {
	const runtimes = [
		{ executable: process.execPath, env: { ...process.env, ...env, ELECTRON_RUN_AS_NODE: '1' } },
		{ executable: 'node', env: { ...process.env, ...env } }
	];
	let message = '';
	for (const runtime of runtimes) {
		signal.throwIfAborted();
		const running = deps.runner({
			...runtime,
			args: [path.join(deps.skillFolder, ...script.split('/')), ...args],
			cwd,
			idleTimeoutMs: SCRIPT_IDLE_MS,
			onOutput: (text) => deps.onOutput?.(text)
		});
		const stop = (): void => running.cancel();
		signal.addEventListener('abort', stop, { once: true });
		try {
			const result = await running.completed;
			return { code: result.code ?? undefined, message: '', ...output(result) };
		} catch (error) {
			if (!(error instanceof ProcessError) || error.code === 'cancelled') {
				throw error;
			}
			message = error.result?.stderr ? summariseStderr(error.result.stderr) : error.message;
			if (error.code !== 'not-installed') {
				return { code: error.result?.code ?? undefined, message, ...output(error.result) };
			}
		} finally {
			signal.removeEventListener('abort', stop);
		}
	}
	return { code: undefined, message, ...output() };
}

function output(result?: { stdout: string; stderr: string }): { stdout: string; stderr: string } {
	return { stdout: result?.stdout ?? '', stderr: result?.stderr ?? '' };
}

/**
 * Leaves BFAST's own untracked files out of the change through git's ignore
 * rules, the only way upstream's builder has.
 *
 * Naming `core.excludesFile` replaces the user's global ignore file, so its
 * content goes in first; without it every file they ignore globally would turn
 * up in the review.
 */
export async function writeExcludes(
	runner: ProcessRunner,
	target: ReviewTarget,
	files: RunFiles,
	signal: AbortSignal
): Promise<void> {
	const configured = await gitLine(
		runner,
		target.checkout,
		['config', '--type=path', '--get', 'core.excludesFile'],
		signal
	);
	const config = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
	const global = configured
		? path.resolve(target.checkout, configured)
		: path.join(config, 'git', 'ignore');
	let theirs = '';
	try {
		theirs = await readFile(global, 'utf8');
	} catch {
		// Most people have none.
	}
	const ours = target.ownFolders.map((folder) => `/${escapePattern(folder)}`);
	await writeFile(files.excludes, `${[theirs.trimEnd(), ...ours].filter(Boolean).join('\n')}\n`);
}

/**
 * The variables that point git at `writeExcludes`' file, for a child of ours
 * only. Added after any the user already has: a container often marks its
 * folders safe this way, and git refuses the repository without that.
 */
export function excludesEnvironment(files: Pick<RunFiles, 'excludes'>): NodeJS.ProcessEnv {
	const theirs = Number.parseInt(process.env.GIT_CONFIG_COUNT ?? '', 10);
	const n = theirs > 0 ? theirs : 0;
	return {
		GIT_CONFIG_COUNT: String(n + 1),
		[`GIT_CONFIG_KEY_${n}`]: 'core.excludesFile',
		[`GIT_CONFIG_VALUE_${n}`]: files.excludes
	};
}

async function exists(file: string): Promise<boolean> {
	try {
		await access(file);
		return true;
	} catch {
		return false;
	}
}

function escapePattern(folder: string): string {
	return folder.replace(/[\\*?[\] !#]/g, '\\$&');
}
