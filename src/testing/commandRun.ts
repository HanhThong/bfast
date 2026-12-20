// One command line, run the way every test command is run — the part that a
// test case (`testRunner.ts`) and a service's suite (`serviceSuites.ts`) share.
//
// The platform shell, the whole process tree on a stop, silence rather than
// age as the limit, and one interleaved, colour-stripped tail for `output.log`.
// What the outcome *means* — a status, a run folder, a batch that ends — is
// the caller's; here it is only told apart.
//
// No `vscode` import, and the process runner is injected.

import { ProcessError, type ProcessRunner } from '../platform/runProcess';
import { shellCommand } from '../platform/shellCommand';
import { OutputTail, stripAnsi } from './outputTail';
import { MAX_RUN_LOG_CHARS } from './testReport';

/**
 * Output retained per channel by the process runner for its own error
 * summary. The run's `output.log` is the interleaved tail below — a `timeout`
 * or a cancel carries no result object to read.
 */
const MAX_RETAINED_OUTPUT = 10_000;

export interface CommandRunRequest {
	/** The rendered shell line. */
	line: string;
	cwd: string;
	/** The master environment's variables, added to the process's own. */
	stackEnv?: Record<string, string>;
	/** Silence, never age. */
	idleTimeoutMs: number;
	/** Colour already stripped. */
	onOutput?: (text: string) => void;
}

export type CommandRunResult =
	| { kind: 'passed'; exitCode: number | null }
	| { kind: 'failed'; exitCode: number | null }
	| { kind: 'timeout' }
	| { kind: 'cancelled' }
	/** The shell itself would not start: a broken system, not a broken test. */
	| { kind: 'not-started'; message: string };

export interface CommandRun {
	/** Settles with what happened; rejects only on a programming error. */
	readonly completed: Promise<CommandRunResult>;
	/** What the command printed last, for `output.log`. */
	readonly tail: OutputTail;
	cancel(reason?: string): void;
}

export function runCommandLine(runner: ProcessRunner, request: CommandRunRequest): CommandRun {
	const tail = new OutputTail(MAX_RUN_LOG_CHARS);
	const shell = shellCommand(request.line, process.platform);
	const child = runner({
		executable: shell.executable,
		args: shell.args,
		...(shell.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
		cwd: request.cwd,
		...(request.stackEnv ? { env: { ...process.env, ...request.stackEnv } } : {}),
		idleTimeoutMs: request.idleTimeoutMs,
		maxBufferedOutput: MAX_RETAINED_OUTPUT,
		// The shell starts a test runner that starts browsers; a signal to the
		// shell alone leaves those recording on.
		killTree: true,
		onOutput: (text) => {
			const clean = stripAnsi(text);
			tail.append(clean);
			request.onOutput?.(clean);
		}
	});
	return {
		completed: child.completed.then(
			(result): CommandRunResult => ({ kind: 'passed', exitCode: result.code }),
			(error: unknown): CommandRunResult => {
				if (!(error instanceof ProcessError)) {
					throw error;
				}
				switch (error.code) {
					case 'cancelled':
						return { kind: 'cancelled' };
					case 'timeout':
						return { kind: 'timeout' };
					case 'failed':
						return error.result
							? { kind: 'failed', exitCode: error.result.code }
							: { kind: 'not-started', message: error.message };
					case 'not-installed':
						return { kind: 'not-started', message: error.message };
				}
			}
		),
		tail,
		cancel: (reason) => child.cancel(reason)
	};
}
