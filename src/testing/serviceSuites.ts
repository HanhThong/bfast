// A service's whole unit or e2e suite: who is running, and how one runs.
// docs/tests/services.md §Running and where results go is the spec.
//
// The `testBatches.ts` shape — a Map, a listener Set, no class, no `dispose` —
// and not the same factory: a batch's root is a ticket and every event of one
// carries ticket summaries, where a suite belongs to no ticket and changes
// none. What the two share is the window's slots, the command runner and the
// bring-up, so `tests.concurrency` caps them together.
//
// No `vscode` import. The channel, the notification and the board all read
// `onDidProgress`; a board that opens mid-run takes `snapshot`.

import * as path from 'path';
import type { MasterStack } from '../environments/masterStack';
import { errorMessage } from '../platform/errors';
import { runProcess, type ProcessRunner } from '../platform/runProcess';
import type { SharedLimiter } from '../platform/semaphore';
import {
	findService,
	reservedServiceIdError,
	serviceLabel,
	suiteCommand,
	suiteLabel,
	type SuiteKind,
	type TestService
} from '../settings/testServices';
import { testsConcurrency, testsIdleTimeoutMs, type TestsSettings } from '../settings/testsSettings';
import { runCommandLine } from './commandRun';
import { coverageOverlapWarning, takeCoverage } from './coverageFile';
import { takeSuiteTests } from './suiteTestsFile';
import type { SuiteNotice, SuiteProgress, SuiteResult, SuiteState } from './serviceReport';
import { missingFolder, readyService } from './serviceStack';
import type { TestResultsStore } from './testResultsStore';
import { stampFile } from './writtenFile';

export type SuiteRefusal =
	| 'no-workspace'
	| 'unknown-service'
	| 'reserved-id'
	| 'unconfigured'
	| 'running'
	| 'no-master'
	| 'not-compose';

export type SuiteStart =
	| { kind: 'started'; completed: Promise<SuiteResult> }
	| { kind: 'refused'; reason: SuiteRefusal; message: string };

/** Which suite an event is about. `label` is what a person calls it: “API unit tests”. */
export interface SuiteRef {
	serviceId: string;
	suite: SuiteKind;
	label: string;
}

export type SuiteListener = (ref: SuiteRef, event: SuiteProgress) => void;

export interface ServiceSuites {
	/** Starts a suite, or says why not. `completed` settles after the `ended` event. */
	start(serviceId: string, suite: SuiteKind): Promise<SuiteStart>;
	/** Safe at any moment from `start` on, and after the end. */
	cancel(serviceId: string, suite: SuiteKind): void;
	/** Where a suite has got to, or what its last run left in memory. */
	snapshot(serviceId: string, suite: SuiteKind): { live?: SuiteState; notice?: SuiteNotice };
	/** Every event of every suite. Returns the unsubscribe. */
	onDidProgress(listener: SuiteListener): () => void;
}

export interface ServiceSuiteDeps {
	results: Pick<TestResultsStore, 'addServiceRun'>;
	/** Injection seam; defaults to `runProcess`. */
	runner?: ProcessRunner;
	/** Read once, as a suite starts: a save mid-run does not change it. */
	settings: () => TestsSettings | undefined;
	workspaceRoot: () => string | undefined;
	/** The window's test slots, shared with every Run Tests batch. */
	slots: SharedLimiter;
	/** The master environment. Absent means no suite with compose services can run here. */
	stack?: MasterStack;
}

interface LiveSuite {
	ref: SuiteRef;
	state: SuiteState;
	/**
	 * Its first event has gone out. Until then it only holds the key, and
	 * `snapshot` says nothing of it: a start may still be refused, which no event
	 * reports, and a board that had read it as live would show Stop for ever.
	 */
	announced: boolean;
	stop: AbortController;
}

const keyOf = (serviceId: string, suite: SuiteKind): string => `${serviceId}:${suite}`;

export function createServiceSuites(deps: ServiceSuiteDeps): ServiceSuites {
	const live = new Map<string, LiveSuite>();
	const notices = new Map<string, SuiteNotice>();
	const listeners = new Set<SuiteListener>();

	const emit = (ref: SuiteRef, event: SuiteProgress): void => {
		for (const listener of listeners) {
			try {
				listener(ref, event);
			} catch {
				// One surface's bug must not stop the suite or the other surfaces.
			}
		}
	};

	const enter = (current: LiveSuite, state: SuiteState, line?: string): void => {
		current.state = state;
		current.announced = true;
		emit(current.ref, { kind: 'state', state, ...(line ? { line } : {}) });
	};

	/** The suite itself, from its folder to its record. */
	const execute = async (
		current: LiveSuite,
		service: TestService,
		settings: TestsSettings | undefined,
		root: string,
		line: string
	): Promise<SuiteResult> => {
		const { signal } = current.stop;
		const cwd = path.join(root, service.folder);
		const onOutput = (text: string): void => emit(current.ref, { kind: 'output', text });

		// Up before the slot is taken, the order a batch has: an image build can
		// take minutes, and it holds back nothing but this suite.
		const problem =
			current.ref.suite === 'e2e'
				? await readyService(service, cwd, {
						composeUp: deps.stack?.composeUp,
						onOutput,
						onCancel: (cancel) => onAbort(signal, cancel)
					})
				: await missingFolder(service, cwd);
		if (signal.aborted) {
			return { outcome: 'stopped' };
		}
		if (problem !== undefined) {
			return { outcome: 'error', message: problem };
		}

		const coverageFile = service[current.ref.suite]?.coverage;
		const concurrency = testsConcurrency(settings);
		if (coverageFile !== undefined && concurrency > 1) {
			onOutput(coverageOverlapWarning(concurrency));
		}

		enter(current, { status: 'waiting' });
		const release = await deps.slots.acquire({}, signal);
		if (!release) {
			return { outcome: 'stopped' };
		}
		try {
			let stackEnv: Record<string, string> | undefined;
			try {
				stackEnv = await deps.stack?.stackEnvironment();
			} catch {
				// No variables is what a workspace with no master has anyway.
			}
			const reportFile = service[current.ref.suite]?.report;
			const coverageBefore = await stampFile(cwd, coverageFile);
			const reportBefore = await stampFile(cwd, reportFile);
			if (signal.aborted) {
				return { outcome: 'stopped' };
			}

			const startedAt = new Date().toISOString();
			enter(current, { status: 'running', startedAt }, line);
			const run = runCommandLine(deps.runner ?? runProcess, {
				line,
				cwd,
				...(stackEnv ? { stackEnv } : {}),
				idleTimeoutMs: testsIdleTimeoutMs(settings),
				onOutput
			});
			onAbort(signal, () => run.cancel('The test run was cancelled.'));

			const ended = await run.completed;
			if (ended.kind === 'cancelled') {
				return { outcome: 'stopped' };
			}
			if (ended.kind === 'not-started') {
				return { outcome: 'error', message: ended.message };
			}

			// Filed before the slot is released, as a test case's run is: the next
			// command may clear a folder this one has not been read from yet.
			const exitCode = ended.kind === 'timeout' ? undefined : ended.exitCode;
			const result: SuiteResult = { outcome: ended.kind, exitCode };
			const { coverage, warnings } =
				coverageFile === undefined
					? { coverage: undefined, warnings: [] }
					: await takeCoverage({
							workspaceRoot: root,
							cwd,
							file: coverageFile,
							before: coverageBefore,
							// Many tools write no report when a test fails.
							optional: ended.kind !== 'passed'
						});
			const { tests, warnings: unread } =
				reportFile === undefined
					? { tests: undefined, warnings: [] }
					: await takeSuiteTests({ cwd, file: reportFile, before: reportBefore });
			warnings.push(...unread);
			for (const warning of warnings) {
				onOutput(`⚠ ${warning}\n`);
			}
			try {
				const record = await deps.results.addServiceRun(service.id, current.ref.suite, {
					startedAt,
					finishedAt: new Date().toISOString(),
					outcome: ended.kind,
					exitCode,
					command: line,
					output: run.tail.text,
					...(run.tail.truncated ? { outputTruncated: true } : {}),
					files: [],
					...(warnings.length > 0 ? { warnings } : {}),
					...(coverage ? { coverage } : {}),
					...(tests ? { tests } : {})
				});
				return { ...result, run: record };
			} catch (error) {
				return { ...result, message: `The run could not be recorded: ${errorMessage(error)}` };
			}
		} finally {
			release();
		}
	};

	const run = async (
		key: string,
		current: LiveSuite,
		work: () => Promise<SuiteResult>
	): Promise<SuiteResult> => {
		let result: SuiteResult;
		try {
			result = await work();
		} catch (error) {
			// A programming error still ends the suite: a surface showing Stop must
			// be told, or it shows one for ever.
			result = { outcome: 'error', message: errorMessage(error, 'It failed unexpectedly.') };
		}
		const notice = noticeOf(result);
		if (notice) {
			notices.set(key, notice);
		}
		// Gone before `ended` goes out, so a listener taking a snapshot sees the end.
		live.delete(key);
		emit(current.ref, { kind: 'ended', result, ...(notice ? { notice } : {}) });
		return result;
	};

	return {
		async start(serviceId, suite) {
			const refuse = (reason: SuiteRefusal, message: string): SuiteStart => ({
				kind: 'refused',
				reason,
				message
			});
			const settings = deps.settings();
			const root = deps.workspaceRoot();
			if (root === undefined) {
				return refuse('no-workspace', 'Open a workspace folder to run tests.');
			}
			const service = findService(settings, serviceId);
			if (service === undefined) {
				return refuse('unknown-service', `“${serviceId}” is not a service in the Tests settings.`);
			}
			const reserved = reservedServiceIdError(service.id);
			if (reserved) {
				return refuse('reserved-id', reserved);
			}
			const label = suiteLabel(service, suite);
			const line = suiteCommand(service, suite);
			if (line === undefined) {
				return refuse(
					'unconfigured',
					`${serviceLabel(service)} has no ${suite} command. Set one in the BFAST settings, on the Tests tab.`
				);
			}
			const key = keyOf(serviceId, suite);
			if (live.has(key)) {
				return refuse('running', `${label} are already running. Wait for them to finish.`);
			}

			// Claimed before the first await, so two presses cannot both pass.
			const compose = suite === 'e2e' && (service.e2e?.compose ?? []).length > 0;
			const current: LiveSuite = {
				ref: { serviceId, suite, label },
				state: { status: compose ? 'preparing' : 'waiting' },
				announced: false,
				stop: new AbortController()
			};
			live.set(key, current);

			if (compose) {
				// Asked now, not when its turn comes: a missing Master environment is
				// something to create at the click, not to hear of after a wait.
				let refusal: Awaited<ReturnType<MasterStack['check']>>;
				try {
					refusal = await deps.stack?.check();
				} catch {
					// Environments could not be read; the bring-up says why in its turn.
				}
				if (refusal) {
					live.delete(key);
					return refuse(refusal.code, refusal.message);
				}
			}

			notices.delete(key);
			enter(current, current.state);
			return {
				kind: 'started',
				completed: run(key, current, () => execute(current, service, settings, root, line))
			};
		},

		cancel(serviceId, suite) {
			live.get(keyOf(serviceId, suite))?.stop.abort();
		},

		snapshot(serviceId, suite) {
			const key = keyOf(serviceId, suite);
			const current = live.get(key);
			if (current?.announced) {
				return { live: current.state };
			}
			const notice = notices.get(key);
			return notice ? { notice } : {};
		},

		onDidProgress(listener) {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		}
	};
}

/** Now, when it has already fired: a press can land before there is anything to cancel. */
function onAbort(signal: AbortSignal, cancel: () => void): void {
	if (signal.aborted) {
		cancel();
	} else {
		signal.addEventListener('abort', () => cancel(), { once: true });
	}
}

/** What a result leaves in memory: nothing, when the run on disk says it all. */
function noticeOf(result: SuiteResult): SuiteNotice | undefined {
	const at = new Date().toISOString();
	if (result.outcome === 'stopped') {
		return { kind: 'stopped', message: 'Stopped.', at };
	}
	if (result.outcome === 'error') {
		return { kind: 'error', message: result.message ?? 'It did not run.', at };
	}
	// It ran, and there is no record of it to show.
	return result.run === undefined
		? { kind: 'error', message: `It ${result.outcome === 'timeout' ? 'went quiet' : result.outcome}. ${result.message ?? ''}`.trim(), at }
		: undefined;
}
