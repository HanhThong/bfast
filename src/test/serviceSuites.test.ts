// A service's whole suite — docs/tests/services.md §Running and where results
// go. Driven against `FakeProcessRunner`, a scripted master stack and a results
// store that remembers what it was handed, so none of it needs a VS Code window.
//
// "A suite changes no ticket" has no test of its own because it cannot: the
// runner is never handed a ticket store.

import * as assert from 'assert';
import { mkdirSync, rmSync, writeFileSync } from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { TestRunRecord } from '../data/types';
import { MasterStackError, NO_MASTER_MESSAGE, type MasterStack } from '../environments/masterStack';
import type { WritableTicketStore } from '../data/ticketStore';
import { ProcessError } from '../platform/runProcess';
import { sharedLimiter } from '../platform/semaphore';
import type { SuiteKind } from '../settings/testServices';
import type { TestsSettings } from '../settings/testsSettings';
import { suiteSentence, type SuiteProgress } from '../testing/serviceReport';
import {
	createServiceSuites,
	type ServiceSuiteDeps,
	type ServiceSuites,
	type SuiteStart
} from '../testing/serviceSuites';
import type { NewTestRun } from '../testing/testRunFile';
import { runTests } from '../testing/testRunner';
import type { TestResultsStore } from '../testing/testResultsStore';
import { FakeProcessRunner } from './fakeProcessRunner';

const ROOT = path.join(os.tmpdir(), `bfast-test-suites-${process.pid}`);

const SETTINGS: TestsSettings = {
	idleTimeout: 60,
	services: [
		{
			id: 'api',
			name: 'API',
			folder: 'services/api',
			unit: { command: 'pnpm test' },
			e2e: { command: 'pnpm e2e', compose: ['api', 'postgres'] }
		},
		{ id: 'web', folder: 'services/web', unit: { command: 'pnpm test' } },
		{ id: 'gone', folder: 'services/gone', unit: { command: 'pnpm test' }, e2e: { command: 'x' } },
		{ id: 'aux', folder: 'services/web', unit: { command: 'pnpm test' } }
	]
};

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
async function until(condition: () => boolean): Promise<void> {
	for (let attempt = 0; attempt < 200 && !condition(); attempt++) {
		await tick();
	}
	assert.ok(condition(), 'the condition never held');
}

/** The run as the store would read it back. */
function record(run: NewTestRun): TestRunRecord {
	return {
		id: run.startedAt.replace(/:/g, '-'),
		startedAt: run.startedAt,
		outcome: run.outcome,
		files: [],
		hasOutput: true
	};
}

interface Harness {
	suites: ServiceSuites;
	fake: FakeProcessRunner;
	filed: { service: string; kind: SuiteKind; run: NewTestRun }[];
	events: { key: string; event: SuiteProgress }[];
	composed: string[][];
}

function harness(
	fake = new FakeProcessRunner(),
	extra: Partial<ServiceSuiteDeps> = {},
	stack: Partial<MasterStack> = {}
): Harness {
	const filed: Harness['filed'] = [];
	const events: Harness['events'] = [];
	const composed: string[][] = [];
	const suites = createServiceSuites({
		results: {
			addServiceRun: async (service, kind, run) => {
				filed.push({ service, kind, run });
				return record(run);
			}
		},
		runner: fake.runner,
		settings: () => SETTINGS,
		workspaceRoot: () => ROOT,
		slots: sharedLimiter(() => 1),
		stack: {
			stackEnvironment: async () => ({ API_PORT: '41001' }),
			check: async () => undefined,
			composeUp: async (services) => {
				composed.push([...services]);
			},
			...stack
		},
		...extra
	});
	suites.onDidProgress((ref, event) => events.push({ key: `${ref.serviceId}:${ref.suite}`, event }));
	return { suites, fake, filed, events, composed };
}

async function started(start: Promise<SuiteStart>) {
	const answer = await start;
	assert.strictEqual(answer.kind, 'started', answer.kind === 'refused' ? answer.message : '');
	return (answer as Extract<SuiteStart, { kind: 'started' }>).completed;
}

/** The rendered line, unwrapped from the platform shell's quoting. */
const lineOf = (request: { args: string[] }) => request.args[request.args.length - 1].replace(/^"|"$/g, '');

suite('Service suites', () => {
	setup(() => {
		mkdirSync(path.join(ROOT, 'services', 'api'), { recursive: true });
		mkdirSync(path.join(ROOT, 'services', 'web'), { recursive: true });
	});
	suiteTeardown(() => rmSync(ROOT, { recursive: true, force: true }));

	test('a unit suite runs its command in the service’s folder and files a passed run', async () => {
		const { suites, fake, filed, composed, events } = harness(
			new FakeProcessRunner({ results: [{ stdout: '\x1b[32m12 passed\x1b[0m\n' }] })
		);
		const result = await started(suites.start('api', 'unit')).then((completed) => completed);

		assert.strictEqual(result.outcome, 'passed');
		assert.strictEqual(lineOf(fake.requests[0]), 'pnpm test');
		assert.strictEqual(fake.requests[0].cwd, path.join(ROOT, 'services', 'api'));
		assert.strictEqual(fake.requests[0].env?.API_PORT, '41001', 'the master’s variables reach it');
		assert.strictEqual(fake.requests[0].idleTimeoutMs, 60_000);
		assert.strictEqual(fake.requests[0].killTree, true);
		assert.deepStrictEqual(composed, [], 'a unit suite brings nothing up');

		assert.strictEqual(filed.length, 1);
		assert.deepStrictEqual([filed[0].service, filed[0].kind], ['api', 'unit']);
		assert.strictEqual(filed[0].run.output, '12 passed\n', 'colour is stripped');
		assert.deepStrictEqual(
			events.map(({ event }) => (event.kind === 'state' ? event.state.status : event.kind)),
			['waiting', 'waiting', 'running', 'output', 'ended']
		);
		assert.deepStrictEqual(suites.snapshot('api', 'unit'), {}, 'nothing is left in memory');
	});

	test('an e2e suite brings its compose services up first, before it takes a slot', async () => {
		const slots = sharedLimiter(() => 1);
		const release = await slots.acquire({});
		const { suites, fake, composed } = harness(undefined, { slots });
		const completed = started(suites.start('api', 'e2e'));
		await until(() => suites.snapshot('api', 'e2e').live?.status === 'waiting');
		assert.deepStrictEqual(composed, [['api', 'postgres']], 'up while another run holds the slot');
		assert.strictEqual(fake.requests.length, 0);

		release();
		assert.strictEqual((await completed).outcome, 'passed');
		assert.strictEqual(lineOf(fake.requests[0]), 'pnpm e2e');
	});

	test('a failure and a silence are filed with their outcome', async () => {
		const failing = harness(new FakeProcessRunner({ failAt: [0], stderr: '1 failed' }));
		const failed = await started(failing.suites.start('web', 'unit'));
		assert.strictEqual(failed.outcome, 'failed');
		assert.strictEqual(failed.exitCode, 1);
		assert.strictEqual(failing.filed[0].run.outcome, 'failed');
		assert.strictEqual(failing.filed[0].run.output, '1 failed');

		const quiet = harness(new FakeProcessRunner({ hangFrom: 0 }));
		const completed = started(quiet.suites.start('web', 'unit'));
		await until(() => quiet.fake.hanging.length === 1);
		quiet.fake.hanging[0].rejectNow(new ProcessError('timeout', 'quiet'));
		assert.strictEqual((await completed).outcome, 'timeout');
		assert.strictEqual(quiet.filed[0].run.outcome, 'timeout');
	});

	suite('Stop', () => {
		const stopped = async (h: Harness, completed: Promise<{ outcome: string }>, suiteKind: SuiteKind) => {
			h.suites.cancel('api', suiteKind);
			assert.strictEqual((await completed).outcome, 'stopped');
			assert.deepStrictEqual(h.filed, [], 'a stopped suite files nothing');
			const { live, notice } = h.suites.snapshot('api', suiteKind);
			assert.strictEqual(live, undefined);
			assert.strictEqual(notice?.kind, 'stopped');
			const last = h.events.at(-1)?.event;
			assert.ok(last?.kind === 'ended' && last.notice?.kind === 'stopped', 'the last event says so');
		};

		test('as it starts, and while its services come up', async () => {
			let cancelled = 0;
			const h = harness(undefined, {}, {
				composeUp: (_services, run) =>
					new Promise((_resolve, reject) =>
						run.onCancel(() => {
							cancelled++;
							reject(new Error('cancelled'));
						})
					)
			});
			const completed = started(h.suites.start('api', 'e2e'));
			await until(() => h.suites.snapshot('api', 'e2e').live?.status === 'preparing');
			await stopped(h, completed, 'e2e');
			assert.strictEqual(cancelled, 1);
			assert.strictEqual(h.fake.requests.length, 0);

			// Pressed before the first await has even returned.
			const early = h.suites.start('api', 'e2e');
			h.suites.cancel('api', 'e2e');
			assert.strictEqual((await started(early)).outcome, 'stopped');
		});

		test('while it waits for a slot, without waiting for the slot', async () => {
			const slots = sharedLimiter(() => 1);
			const release = await slots.acquire({});
			const h = harness(undefined, { slots });
			const completed = started(h.suites.start('api', 'unit'));
			await until(() => h.suites.snapshot('api', 'unit').live !== undefined);
			await tick();
			await stopped(h, completed, 'unit');
			assert.strictEqual(h.fake.requests.length, 0);
			release();
		});

		test('while the command runs, and the slot comes back', async () => {
			const slots = sharedLimiter(() => 1);
			const h = harness(new FakeProcessRunner({ hangFrom: 0 }), { slots });
			const completed = started(h.suites.start('api', 'unit'));
			await until(() => h.fake.hanging.length === 1);
			await stopped(h, completed, 'unit');
			assert.strictEqual(h.fake.cancelled, 1);
			(await slots.acquire({}))();
		});
	});

	test('what cannot run says why, from memory, until the suite next starts', async () => {
		const h = harness(undefined, {}, {
			composeUp: async () => {
				throw new Error('port is already allocated');
			}
		});
		const missing = await started(h.suites.start('gone', 'unit'));
		assert.strictEqual(missing.outcome, 'error');
		assert.match(missing.message ?? '', /`services\/gone`.*does not exist/);

		const down = await started(h.suites.start('api', 'e2e'));
		assert.match(down.message ?? '', /did not come up: port is already allocated/);
		assert.strictEqual(h.suites.snapshot('api', 'e2e').notice?.kind, 'error');
		assert.deepStrictEqual(h.filed, []);
		assert.strictEqual(h.fake.requests.length, 0);

		// The unit suite's own memory is untouched by the e2e one's.
		assert.deepStrictEqual(h.suites.snapshot('api', 'unit'), {});
		const again = h.suites.start('api', 'e2e');
		await until(() => h.events.filter(({ key }) => key === 'api:e2e').length > 2);
		await started(again);

		const shell = harness(new FakeProcessRunner({ missingAt: [0] }));
		assert.strictEqual((await started(shell.suites.start('web', 'unit'))).outcome, 'error');
		assert.deepStrictEqual(shell.filed, []);
	});

	test('a notice goes as the suite starts again, not when it ends', async () => {
		const fake = new FakeProcessRunner({ hangFrom: 0 });
		const h = harness(fake);
		const first = started(h.suites.start('web', 'unit'));
		await until(() => fake.hanging.length === 1);
		h.suites.cancel('web', 'unit');
		await first;
		assert.ok(h.suites.snapshot('web', 'unit').notice);

		const second = started(h.suites.start('web', 'unit'));
		await until(() => fake.hanging.length === 2);
		assert.strictEqual(h.suites.snapshot('web', 'unit').notice, undefined);
		assert.strictEqual(h.suites.snapshot('web', 'unit').live?.status, 'running');
		fake.hanging[1].resolveNow({ code: 0, stdout: '', stderr: '' });
		await second;
		assert.deepStrictEqual(h.suites.snapshot('web', 'unit'), {});
	});

	test('a run that could not be filed says so beside its outcome', async () => {
		const h = harness(undefined, {
			results: {
				addServiceRun: async () => {
					throw new Error('disk full');
				}
			}
		});
		const result = await started(h.suites.start('web', 'unit'));
		assert.strictEqual(result.outcome, 'passed');
		assert.match(result.message ?? '', /could not be recorded: disk full/);
		assert.match(h.suites.snapshot('web', 'unit').notice?.message ?? '', /It passed.*disk full/);
	});

	test('a suite’s coverage is taken with its run, and a missing report is a warning on it', async () => {
		const api = path.join(ROOT, 'services', 'api');
		const settings: TestsSettings = {
			concurrency: 2,
			services: [
				{ id: 'api', folder: 'services/api', unit: { command: 'pnpm test', coverage: 'coverage/lcov.info' } }
			]
		};
		mkdirSync(path.join(api, 'coverage'), { recursive: true });
		mkdirSync(path.join(api, 'src'), { recursive: true });
		writeFileSync(path.join(api, 'src', 'a.ts'), 'one\ntwo\n');
		const writing = harness(
			new FakeProcessRunner({
				respond: () => {
					writeFileSync(
						path.join(api, 'coverage', 'lcov.info'),
						'SF:src/a.ts\nDA:1,3\nDA:2,0\nend_of_record\n'
					);
					return undefined;
				}
			}),
			{ settings: () => settings }
		);
		await started(writing.suites.start('api', 'unit'));
		const { coverage, warnings } = writing.filed[0].run;
		assert.deepStrictEqual(coverage?.totals, {
			lines: { found: 2, hit: 1 },
			branches: { found: 0, hit: 0 }
		});
		assert.match(coverage?.lcov ?? '', /^SF:services\/api\/src\/a\.ts$/m);
		assert.strictEqual(warnings, undefined);
		assert.ok(
			writing.events.some(({ event }) => event.kind === 'output' && /tests\.concurrency is 2/.test(event.text)),
			'two runs could write the same file'
		);

		rmSync(path.join(api, 'coverage'), { recursive: true });
		const silent = harness(undefined, { settings: () => settings });
		assert.strictEqual((await started(silent.suites.start('api', 'unit'))).outcome, 'passed');
		assert.match(silent.filed[0].run.warnings?.[0] ?? '', /the run wrote no coverage\/lcov\.info/);
		assert.strictEqual(silent.filed[0].run.coverage, undefined);

		const failing = harness(new FakeProcessRunner({ failAt: [0] }), { settings: () => settings });
		await started(failing.suites.start('api', 'unit'));
		assert.strictEqual(failing.filed[0].run.warnings, undefined, 'a failed run may well write none');
	});

	test('a suite’s tests are read from the report it names, whether it passed or failed', async () => {
		const api = path.join(ROOT, 'services', 'api');
		const settings: TestsSettings = {
			services: [{ id: 'api', folder: 'services/api', unit: { command: 'pnpm test', report: 'junit.xml' } }]
		};
		const red = new FakeProcessRunner({ failAt: [0] });
		const failing = harness(red, {
			settings: () => settings,
			runner: (request) => {
				writeFileSync(
					path.join(api, 'junit.xml'),
					'<testsuite name="src/a.test.ts"><testcase name="adds" time="0.1"/>' +
						'<testcase name="breaks"><failure message="boom"/></testcase></testsuite>'
				);
				return red.runner(request);
			}
		});
		assert.strictEqual((await started(failing.suites.start('api', 'unit'))).outcome, 'failed');
		assert.deepStrictEqual(failing.filed[0].run.tests, [
			{
				path: 'src/a.test.ts',
				tests: [
					{ name: 'adds', outcome: 'passed', ms: 100 },
					{ name: 'breaks', outcome: 'failed', message: 'boom' }
				]
			}
		]);
		assert.strictEqual(failing.filed[0].run.warnings, undefined);

		// The report of a moment ago is still there when the next run writes none.
		const again = harness(undefined, { settings: () => settings });
		await started(again.suites.start('api', 'unit'));
		assert.strictEqual(again.filed[0].run.tests, undefined);
		assert.match(again.filed[0].run.warnings?.[0] ?? '', /junit\.xml was not written by this run/);

		rmSync(path.join(api, 'junit.xml'));
		const silent = harness(undefined, { settings: () => settings });
		assert.strictEqual((await started(silent.suites.start('api', 'unit'))).outcome, 'passed');
		assert.strictEqual(silent.filed[0].run.tests, undefined);
		assert.match(silent.filed[0].run.warnings?.[0] ?? '', /Test report: the run wrote no junit\.xml/);
	});

	test('refusals carry a reason, and start nothing', async () => {
		const refusal = async (h: Harness, service: string, kind: SuiteKind) => {
			const answer = await h.suites.start(service, kind);
			assert.strictEqual(answer.kind, 'refused');
			return answer as Extract<SuiteStart, { kind: 'refused' }>;
		};
		const h = harness();
		assert.strictEqual((await refusal(h, 'nope', 'unit')).reason, 'unknown-service');
		assert.strictEqual((await refusal(h, 'web', 'e2e')).reason, 'unconfigured');
		assert.match((await refusal(h, 'aux', 'unit')).message, /Windows reserves the name/);
		assert.strictEqual(
			(await refusal(harness(undefined, { workspaceRoot: () => undefined }), 'web', 'unit')).reason,
			'no-workspace'
		);

		// At the click, before anything waits — and the claim is given back.
		const noMaster = harness(undefined, {}, {
			check: async () => new MasterStackError('no-master', NO_MASTER_MESSAGE)
		});
		const answer = await refusal(noMaster, 'api', 'e2e');
		assert.deepStrictEqual([answer.reason, answer.message], ['no-master', NO_MASTER_MESSAGE]);
		assert.deepStrictEqual(noMaster.suites.snapshot('api', 'e2e'), {});
		// Only what needs the stack asks for it.
		assert.strictEqual((await started(noMaster.suites.start('api', 'unit'))).outcome, 'passed');
		assert.deepStrictEqual(h.events, []);
	});

	test('a start that may still be refused is not shown as running', async () => {
		let answer: (refusal: MasterStackError | undefined) => void = () => undefined;
		const h = harness(undefined, {}, {
			check: () => new Promise((resolve) => (answer = resolve))
		});
		// A board that reads its report here would show Stop, and no event would take it down.
		const refused = h.suites.start('api', 'e2e');
		assert.deepStrictEqual(h.suites.snapshot('api', 'e2e'), {});
		assert.strictEqual((await h.suites.start('api', 'e2e')).kind, 'refused', 'but it holds its place');
		answer(new MasterStackError('no-master', NO_MASTER_MESSAGE));
		assert.strictEqual((await refused).kind, 'refused');
		assert.deepStrictEqual(h.events, []);

		const seen: (string | undefined)[] = [];
		h.suites.onDidProgress(() => seen.push(h.suites.snapshot('api', 'e2e').live?.status));
		const going = h.suites.start('api', 'e2e');
		answer(undefined);
		await started(going);
		assert.strictEqual(seen[0], 'preparing', 'from its first event on');
	});

	test('the same suite cannot run twice, however close the presses; its other suite can', async () => {
		const h = harness(new FakeProcessRunner({ hangFrom: 0 }), { slots: sharedLimiter(() => 2) });
		const [first, second] = await Promise.all([h.suites.start('api', 'e2e'), h.suites.start('api', 'e2e')]);
		assert.deepStrictEqual([first.kind, second.kind], ['started', 'refused']);
		assert.strictEqual(second.kind === 'refused' && second.reason, 'running');

		const unit = started(h.suites.start('api', 'unit'));
		await until(() => h.fake.hanging.length === 2);
		for (const process of h.fake.hanging) {
			process.resolveNow({ code: 0, stdout: '', stderr: '' });
		}
		await unit;
		await (first as Extract<SuiteStart, { kind: 'started' }>).completed;
		assert.deepStrictEqual(h.filed.map(({ kind }) => kind).sort(), ['e2e', 'unit']);
	});

	test('a suite and a Run Tests batch share the window’s one slot', async () => {
		const fake = new FakeProcessRunner({ hangFrom: 0 });
		const slots = sharedLimiter(() => 1);
		const h = harness(fake, { slots });
		const testCase = { id: 'TC-1.1', key: 'TC-1', type: 'testcase', title: 'T', status: 'todo' };
		const batch = runTests(
			{
				store: {
					listSummaries: async () => [testCase],
					getDetail: async () => testCase,
					updateStatus: async () => undefined
				} as unknown as WritableTicketStore,
				results: { addRun: async (_id: string, run: NewTestRun) => record(run) } as unknown as TestResultsStore,
				runner: fake.runner,
				settings: () => ({ command: 'run {{id}}' }),
				workspaceRoot: () => ROOT,
				slots
			},
			'TC-1.1'
		);
		await until(() => fake.hanging.length === 1);
		const completed = started(h.suites.start('web', 'unit'));
		await until(() => h.suites.snapshot('web', 'unit').live?.status === 'waiting');
		await tick();
		assert.strictEqual(fake.requests.length, 1, 'the suite waits for the batch’s command');

		fake.hanging[0].resolveNow({ code: 0, stdout: '', stderr: '' });
		await batch;
		await until(() => fake.hanging.length === 2);
		fake.hanging[1].resolveNow({ code: 0, stdout: '', stderr: '' });
		assert.strictEqual((await completed).outcome, 'passed');
	});

	test('the end sentence says what happened, and why when it did not run', () => {
		assert.strictEqual(suiteSentence('API unit tests', { outcome: 'passed' }), 'API unit tests passed.');
		assert.strictEqual(
			suiteSentence('API unit tests', { outcome: 'failed', exitCode: 2 }),
			'API unit tests failed (exit 2).'
		);
		assert.strictEqual(suiteSentence('API e2e tests', { outcome: 'stopped' }), 'API e2e tests were stopped.');
		assert.strictEqual(
			suiteSentence('API e2e tests', { outcome: 'error', message: 'No folder.' }),
			'API e2e tests did not run. No folder.'
		);
	});
});
