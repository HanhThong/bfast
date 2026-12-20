// What a service's suites look like to a surface: the state of a live one, how
// the last one ended, and what a service's tab on the board draws.
//
// Bundled into the board's webview, the `testReport.ts` rule: no `vscode`, no
// `node:` import, and no import of the runner that produces it.

import type { TestRunRecord } from '../data/types';
import type { SuiteKind } from '../settings/testServices';

/** Where a live suite has got to. */
export type SuiteState =
	/** Its compose services are coming up in the master environment. */
	| { status: 'preparing' }
	/** Ready, and waiting for one of the window's test slots. */
	| { status: 'waiting' }
	| { status: 'running'; startedAt: string };

/**
 * What a suite left in memory because it left nothing on disk: it was stopped,
 * or never ran. Kept until the suite next starts, so a suite whose stack did
 * not come up does not go on reading "passed 2h ago".
 */
export interface SuiteNotice {
	kind: 'stopped' | 'error';
	message: string;
	/** ISO 8601. */
	at: string;
}

/** How one suite run ended. `run` is absent when nothing was filed. */
export interface SuiteResult {
	outcome: 'passed' | 'failed' | 'timeout' | 'stopped' | 'error';
	exitCode?: number | null;
	run?: TestRunRecord;
	/** Why it did not run, or what could not be recorded. */
	message?: string;
}

export type SuiteProgress =
	| { kind: 'state'; state: SuiteState; line?: string }
	/** Colour already stripped. For the output channel; a board is never sent these. */
	| { kind: 'output'; text: string }
	| { kind: 'ended'; result: SuiteResult; notice?: SuiteNotice };

/** One suite of a service, as the board's row shows it. */
export interface SuiteRow {
	/** The command it runs, as the settings have it; absent when there is none. */
	command?: string;
	/** Whether the settings name a test report, without which its tests cannot be listed. */
	report: boolean;
	latest?: TestRunRecord;
	/** How many runs there are, so the board can ask for the earlier ones. */
	runCount: number;
	live?: SuiteState;
	notice?: SuiteNotice;
}

export interface ServiceRow {
	id: string;
	label: string;
	folder: string;
	/** The compose services its e2e suite brings up first. */
	compose: string[];
	suites: Record<SuiteKind, SuiteRow>;
}

/** The end-of-suite sentence every surface shows. */
export function suiteSentence(label: string, result: SuiteResult): string {
	const note = result.message ? ` ${result.message}` : '';
	switch (result.outcome) {
		case 'passed':
			return `${label} passed.${note}`;
		case 'failed':
			return `${label} failed (exit ${result.exitCode ?? 'unknown'}).${note}`;
		case 'timeout':
			return `${label} went quiet and were stopped.${note}`;
		case 'stopped':
			return `${label} were stopped.`;
		case 'error':
			return `${label} did not run.${note}`;
	}
}
