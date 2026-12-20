// A board's service tabs from both sides of the bridge: what the host posts and
// refuses, and what the webview's panel makes of it.

import * as assert from 'assert';
import type { BoardHost } from '../board/boardHost';
import { ServicesController, type ServiceBoardServices } from '../board/servicesController';
import type { TestRunRecord } from '../data/types';
import type { HostToBoard, HostToServices, ServicesToHost } from '../shared/protocol';
import {
	EMPTY_SERVICES,
	isSuiteLive,
	pressRun,
	reduceServices,
	suiteRunKey,
	type ServicesPanel
} from '../shared/servicesPanel';
import type { SuiteKind } from '../settings/testServices';
import type { TestsSettings } from '../settings/testsSettings';
import type { SuiteTestFile } from '../shared/suiteTests';
import type { SuiteProgress } from '../testing/serviceReport';
import type { ServiceSuites, SuiteListener, SuiteStart } from '../testing/serviceSuites';

const RUN: TestRunRecord = {
	id: '2026-12-19T10-00-00.000Z',
	startedAt: '2026-12-19T10:00:00.000Z',
	outcome: 'passed',
	files: [],
	hasOutput: true
};

const SETTINGS: TestsSettings = {
	services: [
		{
			id: 'api',
			name: 'API',
			folder: 'services/api',
			unit: { command: 'pnpm test', report: 'junit.xml' },
			e2e: { command: 'pnpm e2e', compose: ['postgres'] }
		}
	]
};

const TESTS: SuiteTestFile[] = [{ path: 'src/a.test.ts', tests: [{ name: 'adds', outcome: 'passed' }] }];

const TYPES: Record<string, string> = { 'EP-1': 'epic', 'ST-1.1': 'story', 'AC-1.1.1': 'ac', 'TC-1.1.1.1': 'testcase' };

function harness(ticket = 'ST-1.1') {
	const posted: HostToServices[] = [];
	const asked: string[] = [];
	let listener: SuiteListener = () => undefined;
	let answer: SuiteStart = { kind: 'started', completed: Promise.resolve({ outcome: 'passed' }) };
	let live: ReturnType<ServiceSuites['snapshot']> = {};
	let current = ticket;
	let runs: TestRunRecord[] = [];
	let onList: (() => void) | undefined;

	const services: ServiceBoardServices = {
		suites: {
			start: async (service, suite) => {
				asked.push(`start ${service}:${suite}`);
				return answer;
			},
			cancel: (service, suite) => asked.push(`cancel ${service}:${suite}`),
			snapshot: (_service, suite) => (suite === 'unit' ? live : {}),
			onDidProgress: (next) => {
				listener = next;
				return () => undefined;
			}
		},
		results: {
			listServiceRuns: async (_service, suite) => {
				onList?.();
				const found = suite === 'unit' ? runs : [];
				return { runs: found, total: found.length };
			},
			readServiceOutput: async (service, suite, run) => {
				asked.push(`output ${service}:${suite}/${run}`);
				return { text: 'ok', truncated: false };
			},
			readServiceTests: async (service, suite, run) => {
				asked.push(`tests ${service}:${suite}/${run}`);
				return TESTS;
			}
		},
		settings: () => SETTINGS,
		openSuiteRun: async (service, suite, run, what) => {
			asked.push(`open ${what} of ${service}:${suite}/${run}`);
		},
		openSuiteSource: async (folder, file, line) => {
			asked.push(`open ${folder}/${file}:${line}`);
		}
	};
	const host = {
		store: { getSummary: async (id: string) => (TYPES[id] ? { id, type: TYPES[id] } : undefined) },
		post: (message: HostToBoard) => posted.push(message as HostToServices),
		ticketId: () => current,
		isDisposed: () => false,
		pin: async () => {
			asked.push('pin');
		}
	} as unknown as BoardHost;
	return {
		controller: new ServicesController(host, services),
		posted,
		asked,
		emit: (event: SuiteProgress, suite: SuiteKind = 'unit') =>
			listener({ serviceId: 'api', suite, label: 'API unit tests' }, event),
		set: (next: {
			answer?: SuiteStart;
			live?: typeof live;
			ticket?: string;
			runs?: TestRunRecord[];
			onList?: () => void;
		}) => {
			answer = next.answer ?? answer;
			live = next.live ?? live;
			current = next.ticket ?? current;
			runs = next.runs ?? runs;
			onList = next.onList;
		}
	};
}

suite('Board service tabs', () => {
	test('every board but a test case’s gets the services', async () => {
		for (const id of ['EP-1', 'ST-1.1', 'AC-1.1.1']) {
			const h = harness(id);
			h.set({ runs: [RUN] });
			await h.controller.postReport(id);
			assert.strictEqual(h.posted.length, 1, id);
			const [report] = h.posted;
			assert.ok(report.type === 'servicesReport');
			assert.deepStrictEqual(report.services, [
				{
					id: 'api',
					label: 'API',
					folder: 'services/api',
					compose: ['postgres'],
					suites: {
						unit: { command: 'pnpm test', report: true, latest: RUN, runCount: 1 },
						e2e: { command: 'pnpm e2e', report: false, runCount: 0 }
					}
				}
			]);
		}
		for (const id of ['TC-1.1.1.1', 'ST-9']) {
			const h = harness(id);
			await h.controller.postReport(id);
			assert.strictEqual(h.posted.length, 0, id);
		}
	});

	test('a board opened mid-run shows the run; output never crosses the bridge', async () => {
		const h = harness();
		const running = { status: 'running' as const, startedAt: RUN.startedAt! };
		h.emit({ kind: 'state', state: running });
		assert.strictEqual(h.posted.length, 0, 'nothing before the tab has asked for a report');

		h.set({ live: { live: running } });
		await h.controller.postReport('ST-1.1');
		assert.ok(h.posted[0].type === 'servicesReport');
		assert.deepStrictEqual(h.posted[0].services[0].suites.unit.live, running);

		h.emit({ kind: 'output', text: 'a lot of it' });
		h.emit({ kind: 'ended', result: { outcome: 'passed', run: RUN } });
		assert.deepStrictEqual(h.posted.slice(1), [
			{ type: 'servicesProgress', id: 'ST-1.1', service: 'api', suite: 'unit', latest: RUN }
		]);

		// The board moved on: its next ticket has not asked yet.
		h.set({ ticket: 'EP-1' });
		h.controller.onTicketChanged();
		h.emit({ kind: 'state', state: running });
		assert.strictEqual(h.posted.length, 2);
	});

	test('a suite that ends while the report is being read is in the report', async () => {
		const h = harness();
		let reads = 0;
		h.set({
			onList: () => {
				if (reads++ === 0) {
					h.set({ runs: [RUN] });
					h.emit({ kind: 'ended', result: { outcome: 'passed', run: RUN } });
				}
			}
		});
		await h.controller.postReport('ST-1.1');
		const report = h.posted.at(-1);
		assert.ok(report?.type === 'servicesReport');
		assert.strictEqual(report.services[0].suites.unit.latest?.id, RUN.id);
	});

	test('Run, Stop and the output name a suite the host checks', async () => {
		const h = harness();
		const send = (message: object) =>
			h.controller.handle({ id: 'ST-1.1', ...message } as ServicesToHost);

		await send({ type: 'servicesRun', service: 'api', suite: 'e2e' });
		assert.deepStrictEqual(h.asked.splice(0), ['pin', 'start api:e2e']);
		assert.strictEqual(h.posted.length, 0, 'the events say the rest');
		await send({ type: 'servicesCancel', service: 'api', suite: 'e2e' });
		assert.deepStrictEqual(h.asked.splice(0), ['cancel api:e2e']);

		h.set({ answer: { kind: 'refused', reason: 'no-master', message: 'There is no Master.' } });
		await send({ type: 'servicesRun', service: 'api', suite: 'e2e' });
		assert.deepStrictEqual(h.posted.splice(0), [
			{ type: 'servicesError', id: 'ST-1.1', service: 'api', suite: 'e2e', message: 'There is no Master.' }
		]);
		h.asked.splice(0);

		for (const bad of [
			{ service: 'nope', suite: 'unit' },
			{ service: 'api', suite: 'command' },
			{ id: 'ST-2', service: 'api', suite: 'unit' }
		]) {
			await send({ type: 'servicesRun', ...bad });
			assert.deepStrictEqual(h.asked.splice(0), ['pin'], JSON.stringify(bad));
			assert.strictEqual(h.posted.splice(0)[0].type, 'servicesError');
		}

		await send({ type: 'servicesOutput', service: 'api', suite: 'unit', run: RUN.id });
		assert.deepStrictEqual(h.asked.splice(0), [`output api:unit/${RUN.id}`]);
		await send({ type: 'servicesOutput', service: 'api', suite: 'unit', run: '../../etc' });
		await send({ type: 'servicesOutput', service: 'nope', suite: 'unit', run: RUN.id });
		assert.strictEqual(h.asked.length, 0, 'an unsafe run id or an unknown service reads nothing');
		assert.deepStrictEqual(
			h.posted.map((message) => message.type === 'servicesOutput' && message.text),
			['ok', '', '']
		);
	});

	test('a run’s history, tests, log and source are read only for a suite the settings have', async () => {
		const h = harness();
		h.set({ runs: [RUN] });
		const send = (message: object) =>
			h.controller.handle({ id: 'ST-1.1', service: 'api', suite: 'unit', run: RUN.id, ...message } as ServicesToHost);

		await send({ type: 'servicesRuns' });
		await send({ type: 'servicesTests' });
		assert.deepStrictEqual(h.posted.splice(0), [
			{ type: 'servicesRuns', id: 'ST-1.1', service: 'api', suite: 'unit', runs: [RUN], total: 1 },
			{ type: 'servicesTests', id: 'ST-1.1', service: 'api', suite: 'unit', run: RUN.id, files: TESTS }
		]);
		await send({ type: 'servicesOpenRun', what: 'log' });
		await send({ type: 'servicesSource', file: 'src/a.test.ts', line: 3 });
		assert.deepStrictEqual(h.asked.splice(0), [
			`tests api:unit/${RUN.id}`,
			`open log of api:unit/${RUN.id}`,
			'open services/api/src/a.test.ts:3'
		]);

		for (const bad of [{ service: 'nope' }, { suite: 'command' }, { id: 'ST-2' }, { run: '../../etc' }]) {
			await send({ type: 'servicesTests', ...bad });
			await send({ type: 'servicesOpenRun', what: 'folder', ...bad });
			if (!('run' in bad)) {
				await send({ type: 'servicesSource', file: 'src/a.test.ts', ...bad });
				await send({ type: 'servicesRuns', ...bad });
			}
		}
		assert.deepStrictEqual(h.asked, []);
		assert.ok(
			h.posted.every((message) =>
				message.type === 'servicesTests' ? message.files.length === 0 : message.type === 'servicesRuns' && message.total === 0
			)
		);
	});

	suite('panel', () => {
		const id = 'ST-1.1';
		const ROW = { command: 'pnpm test', report: true, runCount: 1 };
		const report = (unit = {}): HostToServices => ({
			type: 'servicesReport',
			id,
			services: [
				{
					id: 'api',
					label: 'API',
					folder: 'services/api',
					compose: [],
					suites: { unit: { ...ROW, ...unit }, e2e: { report: false, runCount: 0 } }
				}
			]
		});
		const progress = (extra: object): HostToServices => ({
			type: 'servicesProgress',
			id,
			service: 'api',
			suite: 'unit',
			...extra
		});
		const live = (state: ServicesPanel) => isSuiteLive(state, 'api', 'unit');

		test('Stop is up from the press until the suite ends or is refused', () => {
			let state = reduceServices(EMPTY_SERVICES, report());
			assert.strictEqual(live(state), false);
			state = pressRun(state, 'api', 'unit');
			assert.strictEqual(live(state), true);
			// A report that raced the press does not take Stop away.
			assert.strictEqual(live(reduceServices(state, report())), true);

			const refused = reduceServices(state, {
				type: 'servicesError', id, service: 'api', suite: 'unit', message: 'No.'
			});
			assert.strictEqual(live(refused), false);
			assert.strictEqual(refused.errors['api:unit'], 'No.');
			assert.deepStrictEqual(pressRun(refused, 'api', 'unit').errors, {}, 'a press clears it');

			state = reduceServices(state, progress({ live: { status: 'waiting' } }));
			assert.deepStrictEqual(state.starting, []);
			assert.strictEqual(live(state), true);
			state = reduceServices(state, progress({ latest: RUN }));
			assert.strictEqual(live(state), false);
			assert.strictEqual(state.services?.[0].suites.unit.latest?.id, RUN.id);
		});

		test('a stopped suite keeps its last run and says it was stopped', () => {
			let state = reduceServices(EMPTY_SERVICES, report({ latest: RUN }));
			state = reduceServices(state, progress({ live: { status: 'waiting' } }));
			assert.strictEqual(state.services?.[0].suites.unit.latest?.id, RUN.id);
			const notice = { kind: 'stopped', message: 'Stopped.', at: RUN.startedAt };
			state = reduceServices(state, progress({ notice }));
			assert.deepStrictEqual(state.services?.[0].suites.unit, { ...ROW, latest: RUN, notice });
		});

		test('what a run left is kept by run; the list of runs goes when there is a newer one', () => {
			const about = { id, service: 'api', suite: 'unit' as const };
			let state = reduceServices(EMPTY_SERVICES, report({ latest: RUN }));
			state = reduceServices(state, { type: 'servicesRuns', ...about, runs: [RUN], total: 1 });
			state = reduceServices(state, { type: 'servicesTests', ...about, run: RUN.id, files: TESTS });
			state = reduceServices(state, { type: 'servicesOutput', ...about, run: RUN.id, text: 'x', truncated: false });
			assert.deepStrictEqual(state.runs['api:unit'].runs, [RUN]);

			state = reduceServices(state, progress({ live: { status: 'waiting' } }));
			assert.ok(state.runs['api:unit'], 'nothing new yet');
			state = reduceServices(state, progress({ latest: { ...RUN, id: 'next' } }));
			assert.deepStrictEqual(state.runs, {});
			assert.strictEqual(state.services?.[0].suites.unit.runCount, 2);
			assert.deepStrictEqual(state.tests[suiteRunKey('api', 'unit', RUN.id)], TESTS);
			assert.strictEqual(state.output[suiteRunKey('api', 'unit', RUN.id)].text, 'x');
		});
	});
});
