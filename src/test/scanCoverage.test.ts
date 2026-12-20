// What a scan is given of the test coverage, and what SonarQube's provider does
// with it. The scanner is a `FakeProcessRunner`; nothing here needs VS Code.

import * as assert from 'assert';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { planCoverage, type ScanCoverageAccess } from '../scan/scanCoverage';
import type { ScanContext } from '../scan/scanContext';
import type { ScanCoverageSource } from '../scan/scanProvider';
import { SonarQubeProvider } from '../scan/sonarqube/sonarQubeProvider';
import type { ScanSettings } from '../settings/scanSettings';
import { FakeProcessRunner } from './fakeProcessRunner';

const PROPERTY = 'sonar.javascript.lcov.reportPaths';

suite('Scan coverage', () => {
	const report = { lcov: 'SF:a.ts\nend_of_record\n', at: '2026-01-01T00:00:00.000Z', files: 3, leftOut: 1 };
	const access = (extra: Partial<ScanCoverageAccess> = {}): ScanCoverageAccess => ({
		property: () => PROPERTY,
		measured: async () => true,
		reportFor: async () => report,
		...extra
	});
	const from = (source: ScanCoverageSource) => ({ coverageSource: async () => source });
	const workspace = { directory: '/repo' };

	test('the report goes with a scan of the workspace, and the plan says how much of it', async () => {
		assert.deepStrictEqual(await planCoverage(access(), from('bfast'), workspace), {
			plan: { kind: 'report', at: report.at, files: 3, leftOut: 1 },
			coverage: { lcov: report.lcov, property: PROPERTY }
		});
		// Everything measured has changed since: said, and nothing sent.
		const stale = access({ reportFor: async () => ({ ...report, lcov: '', files: 0, leftOut: 4 }) });
		assert.deepStrictEqual(await planCoverage(stale, from('bfast'), workspace), {
			plan: { kind: 'report', at: report.at, files: 0, leftOut: 4 }
		});
	});

	test('a project that names its own, a user’s command and a ticket get a reason instead', async () => {
		for (const by of ['project-file', 'settings', 'command'] as const) {
			assert.deepStrictEqual(await planCoverage(access(), from(by), workspace), {
				plan: { kind: 'named', by, property: PROPERTY }
			});
		}
		assert.deepStrictEqual(
			await planCoverage(access(), from('bfast'), { ticketId: 'ST-1.1', directory: '/worktree' }),
			{ plan: { kind: 'ticket' } }
		);
	});

	test('nothing measured, nothing to say — and a failure costs the figure, not the scan', async () => {
		const provider = from('bfast');
		assert.deepStrictEqual(await planCoverage(undefined, provider, workspace), {});
		assert.deepStrictEqual(await planCoverage(access(), {}, workspace), {});
		assert.deepStrictEqual(await planCoverage(access(), provider, { directory: '' }), {});
		assert.deepStrictEqual(
			await planCoverage(access({ measured: async () => false }), provider, { ticketId: 'ST-1', directory: '/w' }),
			{}
		);
		assert.deepStrictEqual(
			await planCoverage(access({ reportFor: async () => undefined }), provider, workspace),
			{}
		);
		const broken = access({
			reportFor: async () => {
				throw new Error('unreadable');
			}
		});
		assert.deepStrictEqual(await planCoverage(broken, provider, workspace), {});
	});

	suite('SonarQube', () => {
		const ROOT = path.join(os.tmpdir(), `bfast-test-scancoverage-${process.pid}`);
		const REPO = path.join(ROOT, 'repo');
		const HOME = path.join(ROOT, 'home');
		setup(() => {
			rmSync(ROOT, { recursive: true, force: true });
			mkdirSync(REPO, { recursive: true });
		});
		suiteTeardown(() => rmSync(ROOT, { recursive: true, force: true }));

		const provider = (settings: ScanSettings = {}, fake = new FakeProcessRunner()) =>
			new SonarQubeProvider({
				context: {
					workspaceRoot: () => REPO,
					workspaceName: () => 'repo',
					workspaceSlug: () => 'repo',
					scanHome: () => HOME,
					settings: () => settings,
					credentials: async () => ({}),
					storeCredentials: async () => undefined,
					clearCredentials: async () => undefined
				} satisfies ScanContext,
				extensionRoot: ROOT,
				runner: fake.runner
			});

		test('where coverage comes from: the command, the settings, the project’s file, then BFAST', async () => {
			assert.strictEqual(await provider().coverageSource(REPO, PROPERTY), 'bfast');
			const set = { properties: [{ key: PROPERTY, value: 'mine.info' }] };
			assert.strictEqual(await provider(set).coverageSource(REPO, PROPERTY), 'settings');
			assert.strictEqual(
				await provider({ scannerMode: 'command', command: 'scan' }).coverageSource(REPO, PROPERTY),
				'command'
			);
			writeFileSync(path.join(REPO, 'sonar-project.properties'), `${PROPERTY}=a.info,b.info\n`);
			assert.strictEqual(await provider().coverageSource(REPO, PROPERTY), 'project-file');
			assert.strictEqual(await provider().coverageSource(REPO, 'sonar.rust.lcov.reportPaths'), 'bfast');
		});

		test('the report is written beside the cache, never in the repository, and mounted', async () => {
			const fake = new FakeProcessRunner();
			const scan = provider({}, fake).scan({
				directory: REPO,
				projectKey: 'repo',
				endpoint: { url: 'http://127.0.0.1:9' },
				credentials: {},
				idleTimeoutMs: 1000,
				coverage: { lcov: report.lcov, property: PROPERTY }
			});
			// The fake scanner writes no report-task.txt, so the analysis itself fails.
			await assert.rejects(scan.completed);
			const run = fake.requests.find(({ args }) => args[0] === 'run');
			const folder = path.join(HOME, 'scanner-coverage');
			assert.ok(run);
			assert.ok(run.args.includes(`${folder}:/tmp/bfast-coverage:ro`), run.args.join(' '));
			assert.ok(run.args.includes(`-D${PROPERTY}=/tmp/bfast-coverage/lcov.info`));
			assert.strictEqual(readFileSync(path.join(folder, 'lcov.info'), 'utf8'), report.lcov);
			assert.strictEqual(existsSync(path.join(REPO, 'scanner-coverage')), false);
		});
	});
});
