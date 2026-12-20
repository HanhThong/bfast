// A board's services as the webview holds them, and what each message and each
// press does to them.
//
// Out of `app.tsx` for the reason `aiPanel.ts` is: the webview has no DOM test
// runner, so the rules live where `servicesController.test.ts` can hold them.
// No `vscode` and no `node:` import.

import type { TestRunRecord } from '../data/types';
import type { SuiteKind } from '../settings/testServices';
import type { ServiceRow, SuiteRow } from '../testing/serviceReport';
import type { HostToServices } from './protocol/services';
import type { SuiteTestFile } from './suiteTests';

export interface ServicesPanel {
	/** Absent until the first report: a test case's board never gets one. */
	services?: ServiceRow[];
	/**
	 * Suites whose Run was pressed and the host has not answered for yet. Stop is
	 * up already: the first answer may be a docker call away.
	 */
	starting: readonly string[];
	/** Why the last start was refused, by suite. */
	errors: Readonly<Record<string, string>>;
	/** The runs read so far, by suite. Dropped whenever there may be a newer one. */
	runs: Readonly<Record<string, { runs: TestRunRecord[]; total: number }>>;
	/** By suite and run, as the tests are: what a run left behind never changes. */
	output: Readonly<Record<string, { text: string; truncated: boolean }>>;
	tests: Readonly<Record<string, SuiteTestFile[]>>;
}

export const EMPTY_SERVICES: ServicesPanel = {
	starting: [],
	errors: {},
	runs: {},
	output: {},
	tests: {}
};

export const suiteKey = (service: string, suite: SuiteKind): string => `${service}:${suite}`;
export const suiteRunKey = (service: string, suite: SuiteKind, run: string): string =>
	`${service}:${suite}/${run}`;

/** Whether the suite is going, or about to: what decides between Run and Stop. */
export function isSuiteLive(state: ServicesPanel, service: string, suite: SuiteKind): boolean {
	return (
		state.starting.includes(suiteKey(service, suite)) ||
		state.services?.find((row) => row.id === service)?.suites[suite].live !== undefined
	);
}

/** Run was pressed. */
export function pressRun(state: ServicesPanel, service: string, suite: SuiteKind): ServicesPanel {
	const key = suiteKey(service, suite);
	return {
		...state,
		starting: [...without(state.starting, key), key],
		errors: omit(state.errors, key)
	};
}

export function reduceServices(state: ServicesPanel, message: HostToServices): ServicesPanel {
	switch (message.type) {
		case 'servicesReport':
			return {
				...state,
				services: message.services,
				runs: {},
				// The host reports a suite as live once its start went through, so one
				// that is has been answered for.
				starting: state.starting.filter(
					(key) =>
						!message.services.some((row) =>
							(['unit', 'e2e'] as const).some(
								(suite) => suiteKey(row.id, suite) === key && row.suites[suite].live !== undefined
							)
						)
				)
			};

		case 'servicesProgress': {
			const key = suiteKey(message.service, message.suite);
			return {
				...state,
				starting: without(state.starting, key),
				errors: omit(state.errors, key),
				runs: message.latest ? omit(state.runs, key) : state.runs,
				services: state.services?.map((row) =>
					row.id === message.service
						? {
								...row,
								suites: {
									...row.suites,
									[message.suite]: nextRow(row.suites[message.suite], message)
								}
							}
						: row
				)
			};
		}

		case 'servicesError': {
			const key = suiteKey(message.service, message.suite);
			return {
				...state,
				starting: without(state.starting, key),
				errors: { ...state.errors, [key]: message.message }
			};
		}

		case 'servicesRuns':
			return {
				...state,
				runs: {
					...state.runs,
					[suiteKey(message.service, message.suite)]: { runs: message.runs, total: message.total }
				}
			};

		case 'servicesOutput':
			return {
				...state,
				output: {
					...state.output,
					[suiteRunKey(message.service, message.suite, message.run)]: {
						text: message.text,
						truncated: message.truncated
					}
				}
			};

		case 'servicesTests':
			return {
				...state,
				tests: {
					...state.tests,
					[suiteRunKey(message.service, message.suite, message.run)]: message.files
				}
			};
	}
}

/** A live state leaves the last run on the row; an end replaces what it has news of. */
function nextRow(
	row: SuiteRow,
	message: Extract<HostToServices, { type: 'servicesProgress' }>
): SuiteRow {
	const { live: _live, notice: _notice, ...rest } = row;
	return {
		...rest,
		...(message.latest ? { latest: message.latest, runCount: row.runCount + 1 } : {}),
		...(message.live ? { live: message.live } : {}),
		...(message.notice ? { notice: message.notice } : {})
	};
}

const without = (keys: readonly string[], key: string): string[] =>
	keys.filter((candidate) => candidate !== key);

function omit<T>(record: Readonly<Record<string, T>>, key: string): Record<string, T> {
	return Object.fromEntries(Object.entries(record).filter(([name]) => name !== key));
}
