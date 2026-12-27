// `tests.services` — docs/tests/services.md is the spec. The settings half,
// the compose command lines it reaches for, and the master-environment glue,
// none of which needs a VS Code window.

import * as assert from 'assert';
import {
	composeConfigServicesArgs,
	composeUpServicesArgs,
	parseComposeServices
} from '../environments/composeCommand';
import {
	EnvironmentError,
	type EnvironmentDescriptor,
	type EnvironmentHandle
} from '../environments/environmentProvider';
import {
	masterStack,
	MasterStackError,
	NO_MASTER_MESSAGE,
	type MasterEnvironmentAccess
} from '../environments/masterStack';
import {
	findService,
	parseTestServices,
	suggestServiceId,
	unknownServicePlaceholders,
	unknownSuitePlaceholders,
	validateTestServices,
	type TestService
} from '../settings/testServices';
import {
	normalizeTestsSettings,
	parseTestsSettings,
	testsConfigured,
	testsCoverage,
	testsCoverageProperty,
	validateTestsSettings
} from '../settings/testsSettings';
import { FakeProcessRunner } from './fakeProcessRunner';

suite('Test services settings', () => {
	test('reading keeps every usable row and its suites, normalised', () => {
		assert.deepStrictEqual(
			parseTestServices([
				{
					id: 'orders',
					name: ' Orders ',
					folder: './services\\orders/',
					unit: { command: ' npm test ', coverage: 'coverage/lcov.info', report: './out\\junit.xml' },
					e2e: {
						command: 'npm run e2e',
						testCommand: 'npm run e2e -- --grep {{id}}',
						coverage: 'coverage/e2e/lcov.info',
						compose: ['orders', ' postgres ', 'orders']
					}
				}
			]),
			[
				{
					id: 'orders',
					name: 'Orders',
					folder: 'services/orders',
					unit: { command: 'npm test', coverage: 'coverage/lcov.info', report: 'out/junit.xml' },
					e2e: {
						command: 'npm run e2e',
						testCommand: 'npm run e2e -- --grep {{id}}',
						coverage: 'coverage/e2e/lcov.info',
						compose: ['orders', 'postgres']
					}
				}
			]
		);
	});

	test('reading is forgiving: a bad row is dropped, the first of two ids wins, nothing left is absent', () => {
		const parsed = parseTestServices([
			'nonsense',
			{ id: 'Orders', folder: 'a' },
			{ id: 'orders', folder: '/abs' },
			{ id: 'orders', folder: '../out' },
			{ id: 'orders' },
			{ id: 'orders', folder: 'services/orders', unit: {}, e2e: { compose: ['bad name!'] } },
			{ id: 'orders', folder: 'services/other' }
		]);
		assert.deepStrictEqual(parsed, [{ id: 'orders', folder: 'services/orders' }]);
		assert.strictEqual(parseTestServices([]), undefined);
		assert.strictEqual(parseTestServices({ id: 'x' }), undefined);
	});

	test('writing is strict, and a card left blank is skipped', () => {
		const row = (patch: Partial<TestService>): TestService => ({ id: 'orders', folder: 'services/orders', ...patch });
		assert.strictEqual(validateTestServices([row({})]), undefined);
		assert.strictEqual(validateTestServices([{ id: '', folder: '' }]), undefined);
		assert.match(validateTestServices([row({ id: '' })]) ?? '', /needs an id/);
		assert.match(validateTestServices([row({ id: 'Orders' })]) ?? '', /lower-case letters/);
		assert.match(validateTestServices([row({}), row({ folder: 'x' })]) ?? '', /share the id “orders”/);
		assert.match(validateTestServices([row({ folder: '' })]) ?? '', /needs a folder/);
		assert.match(validateTestServices([row({ folder: '../x' })]) ?? '', /stay inside the workspace/);
		assert.match(validateTestServices([row({ folder: '.tracker/x' })], '.tracker') ?? '', /inside the tracker/);
		assert.match(
			validateTestServices([row({ unit: { coverage: '/tmp/lcov.info' } })]) ?? '',
			/unit coverage file must be relative/
		);
		assert.match(
			validateTestServices([row({ e2e: { report: '../junit.xml' } })]) ?? '',
			/e2e test report must stay inside/
		);
		assert.match(
			validateTestServices([row({ e2e: { compose: ['ok', 'not ok'] } })]) ?? '',
			/“not ok” is not a compose service name/
		);
	});

	test('an id Windows reserves is refused on save, kept on read and never proposed', () => {
		const row = (id: string): TestService => ({ id, folder: 'services/x' });
		for (const id of ['aux', 'con', 'prn', 'nul', 'com1', 'lpt9']) {
			assert.match(validateTestServices([row(id)]) ?? '', /Windows reserves the name/, id);
			// Dropping it here would lose the service at the next save.
			assert.deepStrictEqual(parseTestServices([row(id)]), [row(id)]);
		}
		for (const id of ['auxiliary', 'com10', 'console', 'api']) {
			assert.strictEqual(validateTestServices([row(id)]), undefined, id);
		}
		assert.strictEqual(suggestServiceId('services/Aux'), 'aux-service');
	});

	test('the tests block carries services and the project coverage file, omitted when empty', () => {
		const tests = parseTestsSettings({
			coverage: './coverage/e2e/lcov.info',
			services: [{ id: 'orders', folder: 'services/orders' }]
		});
		assert.deepStrictEqual(tests, {
			coverage: 'coverage/e2e/lcov.info',
			services: [{ id: 'orders', folder: 'services/orders' }]
		});
		assert.strictEqual(testsCoverage(tests), 'coverage/e2e/lcov.info');
		assert.strictEqual(normalizeTestsSettings({ services: [{ id: '', folder: '' }] }), undefined);
		assert.match(
			validateTestsSettings({ services: [{ id: 'x', folder: '' }] }) ?? '',
			/needs a folder/
		);
		assert.match(validateTestsSettings({ coverage: '../lcov.info' }) ?? '', /project coverage file/);
	});

	test('the coverage property is a plain property name BFAST does not own', () => {
		assert.strictEqual(testsCoverageProperty(undefined), 'sonar.javascript.lcov.reportPaths');
		const rust = { coverageProperty: ' sonar.rust.lcov.reportPaths ' };
		assert.deepStrictEqual(parseTestsSettings(rust), { coverageProperty: 'sonar.rust.lcov.reportPaths' });
		assert.strictEqual(validateTestsSettings(rust), undefined);
		assert.strictEqual(testsCoverageProperty(rust), 'sonar.rust.lcov.reportPaths');
		for (const coverageProperty of ['sonar.token', 'sonar.projectKey', 'a b', 'x=y', '-Dsonar.x']) {
			assert.match(validateTestsSettings({ coverageProperty }) ?? '', /coverage property/, coverageProperty);
			// A hand-edited file still scans, under the default.
			assert.strictEqual(testsCoverageProperty({ coverageProperty }), 'sonar.javascript.lcov.reportPaths');
		}
	});

	test('Run Tests is configured by a project command or by one service test case command', () => {
		assert.strictEqual(testsConfigured(undefined), false);
		assert.strictEqual(testsConfigured({ command: 'run' }), true);
		assert.strictEqual(testsConfigured({ services: [{ id: 'a', folder: 'a', unit: { command: 'x' } }] }), false);
		assert.strictEqual(
			testsConfigured({ services: [{ id: 'a', folder: 'a', e2e: { testCommand: 'x {{id}}' } }] }),
			true
		);
	});

	test('helpers: lookup, a proposed id, the placeholder hint', () => {
		const tests = { services: [{ id: 'orders', folder: 'o' }] };
		assert.strictEqual(findService(tests, 'orders')?.folder, 'o');
		assert.strictEqual(findService(tests, 'billing'), undefined);
		assert.strictEqual(findService(tests, undefined), undefined);
		assert.strictEqual(suggestServiceId('services/Orders API'), 'orders-api');
		assert.strictEqual(suggestServiceId('apps\\web\\'), 'web');
		assert.strictEqual(suggestServiceId('.'), '');
		assert.deepStrictEqual(unknownServicePlaceholders('e2e {{id}} {{title}}'), ['title']);
		assert.deepStrictEqual(unknownSuitePlaceholders('pnpm test {{id}}'), ['id']);
	});
});

suite('Compose command lines for services', () => {
	test('bring up named services, waiting for health, no rebuild', () => {
		assert.deepStrictEqual(
			composeUpServicesArgs('bfast-master-shop', ['docker-compose.yml', 'e2e.yml'], ['orders', 'postgres']),
			[
				'compose',
				'-p',
				'bfast-master-shop',
				'--file',
				'docker-compose.yml',
				'--file',
				'e2e.yml',
				'up',
				'-d',
				'--wait',
				'orders',
				'postgres'
			]
		);
	});

	test('list the services the files declare, and read the answer forgivingly', () => {
		assert.deepStrictEqual(composeConfigServicesArgs(['a.yml', 'b.yml']), [
			'compose',
			'--file',
			'a.yml',
			'--file',
			'b.yml',
			'config',
			'--services'
		]);
		assert.deepStrictEqual(
			parseComposeServices('orders\r\npostgres\n\nWARN[0000] something\norders\n'),
			['orders', 'postgres']
		);
	});
});

suite('Master stack for Run Tests', () => {
	const master: EnvironmentHandle = {
		id: 'master',
		scope: 'master',
		kind: 'docker-compose',
		branch: 'main',
		worktreePath: '/repo',
		projectName: 'bfast-master-shop',
		ports: { ORDERS_PORT: 41001 },
		createdAt: '2026-11-01T00:00:00.000Z',
		status: 'running'
	} as EnvironmentHandle;

	/** The environment store's two methods, with a master or without; `gate` holds the queue. */
	const access = (
		handle: EnvironmentHandle | undefined,
		gate: Promise<void> = Promise.resolve()
	): MasterEnvironmentAccess => ({
		find: async (id) => (id === 'master' ? handle : undefined),
		runExclusive: async <T>(
			_id: string,
			work: (
				env: EnvironmentDescriptor,
				track: (child: { cancel(reason?: string): void }) => void
			) => Promise<T>,
			signal?: AbortSignal
		): Promise<T> => {
			await gate;
			if (signal?.aborted) {
				throw new Error('cancelled while queued');
			}
			if (!handle) {
				throw new EnvironmentError('not-configured', 'There is no master environment.');
			}
			return work(handle, (child) => signal?.addEventListener('abort', () => child.cancel()));
		}
	});

	test('the stack variables come from the master, and nothing without one', async () => {
		const withMaster = masterStack({
			environments: access(master),
			settings: () => undefined,
			runner: new FakeProcessRunner().runner,
			idleTimeoutMs: () => 1000
		});
		const env = await withMaster.stackEnvironment();
		assert.strictEqual(env?.ORDERS_PORT, '41001');
		assert.strictEqual(env?.BFAST_PROJECT_NAME, 'bfast-master-shop');

		const without = masterStack({
			environments: access(undefined),
			settings: () => undefined,
			runner: new FakeProcessRunner().runner,
			idleTimeoutMs: () => 1000
		});
		assert.strictEqual(await without.stackEnvironment(), undefined);
	});

	test('compose up runs in the master folder, under its project, with its variables', async () => {
		const fake = new FakeProcessRunner();
		const stack = masterStack({
			environments: access(master),
			settings: () => ({ composeOverrides: ['e2e.yml'] }),
			runner: fake.runner,
			addresses: async () => undefined,
			idleTimeoutMs: () => 5000
		});
		await stack.composeUp(['orders'], { onOutput: () => {}, onCancel: () => {} });

		const [request] = fake.requests;
		assert.strictEqual(request.executable, 'docker');
		assert.strictEqual(request.cwd, '/repo');
		assert.deepStrictEqual(request.args.slice(-4), ['up', '-d', '--wait', 'orders']);
		assert.ok(request.args.includes('bfast-master-shop'));
		assert.ok(request.args.includes('e2e.yml'));
		assert.strictEqual(request.env?.ORDERS_PORT, '41001');
		assert.strictEqual(request.idleTimeoutMs, 5000);
	});

	test('no master, or a provider that is not compose, is refused in words', async () => {
		const run = { onOutput: () => {}, onCancel: () => {} };
		const noMaster = masterStack({
			environments: access(undefined),
			settings: () => undefined,
			runner: new FakeProcessRunner().runner,
			idleTimeoutMs: () => 1000
		});
		await assert.rejects(
			noMaster.composeUp(['orders'], run),
			(error: unknown) =>
				error instanceof MasterStackError &&
				error.code === 'no-master' &&
				error.message === NO_MASTER_MESSAGE
		);
		// The same answer without starting anything, for a suite to refuse at the click.
		assert.strictEqual((await noMaster.check())?.code, 'no-master');

		const k8s = masterStack({
			environments: access(master),
			settings: () => ({ provider: 'k8s' }),
			runner: new FakeProcessRunner().runner,
			idleTimeoutMs: () => 1000
		});
		await assert.rejects(k8s.composeUp(['orders'], run), /docker-compose environment provider/);
		assert.strictEqual((await k8s.check())?.code, 'not-compose');
	});

	test('a Stop that lands before docker starts means docker never starts', async () => {
		const fake = new FakeProcessRunner();
		let open!: () => void;
		const stack = masterStack({
			environments: access(master, new Promise((resolve) => (open = resolve))),
			settings: () => undefined,
			runner: fake.runner,
			addresses: async () => undefined,
			idleTimeoutMs: () => 1000
		});
		let stop: (() => void) | undefined;
		const up = stack.composeUp(['orders'], {
			onOutput: () => {},
			onCancel: (cancel) => (stop = cancel)
		});
		// In hand already, with the queue still closed: that is the whole fix.
		assert.ok(stop, 'the cancel is handed over before the first await');
		stop();
		open();
		await assert.rejects(up);
		assert.strictEqual(fake.requests.length, 0);
	});

	test('a Stop while docker runs reaches it', async () => {
		const fake = new FakeProcessRunner({ hangFrom: 0 });
		const stack = masterStack({
			environments: access(master),
			settings: () => undefined,
			runner: fake.runner,
			addresses: async () => undefined,
			idleTimeoutMs: () => 1000
		});
		let stop: (() => void) | undefined;
		const up = stack.composeUp(['orders'], {
			onOutput: () => {},
			onCancel: (cancel) => (stop = cancel)
		});
		await new Promise((resolve) => setTimeout(resolve, 5));
		assert.strictEqual(fake.requests.length, 1);
		stop?.();
		await assert.rejects(up);
		assert.strictEqual(fake.cancelled, 1);
	});
});
