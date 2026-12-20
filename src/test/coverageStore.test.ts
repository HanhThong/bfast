// The project's figure: which reports count, and the files and answers made of
// them. docs/tests/services.md §Merged coverage. No VS Code needed.

import * as assert from 'assert';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { parseLcov, totalsOf, type CoverageTotals } from '../shared/coverage';
import { CoverageMerge, type CoverageGroupFigures, type CoverageReport } from '../shared/coverageMerge';
import type { TestsSettings } from '../settings/testsSettings';
import { sourceHash } from '../testing/coverageFile';
import { createCoverageStore, type CoverageStore } from '../testing/coverageStore';
import type { CoverageOwner, StoredCoverage } from '../testing/testResultsStore';

const lcov = (file: string, hits: number[]) =>
	`SF:${file}\n${hits.map((hit, index) => `DA:${index + 1},${hit}\n`).join('')}end_of_record\n`;

const report = (
	group: string,
	startedAt: string | undefined,
	file: string,
	hits: number[],
	hash?: string
): CoverageReport => ({
	group,
	...(startedAt ? { startedAt } : {}),
	files: parseLcov(lcov(file, hits)).files,
	hashes: hash ? { [file]: hash } : {}
});

suite('Coverage merge', () => {
	const merged = (...reports: CoverageReport[]) => {
		const merge = new CoverageMerge();
		for (const entry of reports) {
			merge.add(entry);
		}
		return merge;
	};

	test('reports on the same code add up; a line either hit is covered', () => {
		const merge = merged(
			report('unit:api', '2026-01-01', 'a.ts', [1, 0, 0], 'h1'),
			report('e2e:api', '2026-01-02', 'a.ts', [0, 2, 0], 'h1')
		);
		assert.deepStrictEqual(merge.totals().lines, { found: 3, hit: 2 });
		assert.strictEqual(merge.leftOut('unit:api') + merge.leftOut('e2e:api'), 0);
	});

	test('a file changed between two reports counts only the newer, whichever is read first', () => {
		const old = report('e2e:api', '2026-01-01', 'a.ts', [1, 1, 1, 1], 'before');
		const recent = report('unit:api', '2026-01-02', 'a.ts', [1, 0], 'after');
		for (const merge of [merged(old, recent), merged(recent, old)]) {
			assert.deepStrictEqual(merge.totals().lines, { found: 2, hit: 1 });
			assert.strictEqual(merge.leftOut('e2e:api'), 1);
			assert.strictEqual(merge.leftOut('unit:api'), 0);
		}
	});

	test('a file put back as it was counts both reports on that code, in any order', () => {
		const first = report('unit:api', '2026-01-01', 'a.ts', [1, 0], 'h1');
		const between = report('e2e:api', '2026-01-02', 'a.ts', [0, 0, 0], 'h2');
		const last = report('testcases', '2026-01-03', 'a.ts', [0, 1], 'h1');
		for (const order of [[first, between, last], [last, between, first], [between, last, first]]) {
			const merge = merged(...order);
			assert.deepStrictEqual(merge.totals().lines, { found: 2, hit: 2 });
			assert.strictEqual(merge.leftOut('e2e:api'), 1);
		}
	});

	test('a report with no hash matches nothing, and no time is the oldest', () => {
		const merge = merged(
			report('testcases', undefined, 'a.ts', [1, 1], undefined),
			report('unit:api', '2026-01-01', 'a.ts', [1, 0], undefined)
		);
		assert.deepStrictEqual(merge.totals().lines, { found: 2, hit: 1 });
		assert.strictEqual(merge.leftOut('testcases'), 1);
	});

	test('a group is left out of a file only when none of its reports count', () => {
		const merge = merged(
			report('testcases', '2026-01-01', 'a.ts', [1], 'old'),
			report('testcases', '2026-01-02', 'a.ts', [1], 'new')
		);
		assert.strictEqual(merge.leftOut('testcases'), 0);
	});
});

suite('Coverage store', () => {
	const ROOT = path.join(os.tmpdir(), `bfast-test-coveragestore-${process.pid}`);
	const RESULTS = path.join(ROOT, 'results');
	const FOLDER = path.join(RESULTS, 'coverage');
	const ownerKey = (owner: CoverageOwner) =>
		'testCase' in owner ? owner.testCase : `${owner.suite}:${owner.service}`;

	let stored: Record<string, { run: string; text: string; hashes: Record<string, string> }>;
	let settings: TestsSettings;
	let testCases: { id: string; service?: string }[];
	let reads: string[];
	let listed: number;

	const put = (key: string, run: string, file: string, hits: number[], hash = 'h') => {
		stored[key] = { run, text: lcov(file, hits), hashes: { [file]: hash } };
	};
	const open = (): CoverageStore =>
		createCoverageStore({
			results: {
				latestCoverage: async (owner): Promise<StoredCoverage | undefined> => {
					const key = ownerKey(owner);
					const found = stored[key];
					return found && {
						run: found.run,
						startedAt: found.run,
						read: async () => {
							reads.push(key);
							return { lcov: found.text, hashes: found.hashes };
						}
					};
				}
			},
			resultsFolder: () => RESULTS,
			workspaceRoot: () => ROOT,
			settings: () => settings,
			testCases: async () => {
				listed++;
				return testCases;
			}
		});

	/** What is on disk: the figures have no other reader yet. */
	const summary = () =>
		JSON.parse(readFileSync(path.join(FOLDER, 'summary.json'), 'utf8')) as {
			totals: CoverageTotals;
			groups: CoverageGroupFigures[];
			files: { path: string }[];
		};

	setup(() => {
		rmSync(ROOT, { recursive: true, force: true });
		mkdirSync(path.join(ROOT, 'api', 'src'), { recursive: true });
		writeFileSync(path.join(ROOT, 'api', 'src', 'main.ts'), 'x');
		stored = {};
		reads = [];
		listed = 0;
		settings = {
			command: 'run {{id}}',
			coverage: 'lcov.info',
			services: [
				{
					id: 'api',
					folder: 'api',
					unit: { command: 'x', coverage: 'lcov.info' },
					e2e: { testCommand: 'y {{id}}', coverage: 'lcov.info' }
				},
				{ id: 'web', folder: 'web', unit: { command: 'x', coverage: 'lcov.info' } }
			]
		};
		testCases = [{ id: 'TC-1' }, { id: 'TC-2', service: 'api' }, { id: 'TC-3', service: 'web' }];
	});
	suiteTeardown(() => rmSync(ROOT, { recursive: true, force: true }));

	test('every source’s latest report becomes one report, one summary and a figure per group', async () => {
		put('unit:api', '2026-01-01', 'api/src/main.ts', [1, 0]);
		// The same path inside another service is another file.
		put('unit:web', '2026-01-01', 'web/src/main.ts', [0, 0]);
		put('TC-1', '2026-01-02', 'api/src/main.ts', [0, 1]);
		put('TC-2', '2026-01-02', 'api/src/other.ts', [1, 1]);
		// Assigned to a service whose e2e suite measures nothing: not a source.
		put('TC-3', '2026-01-02', 'web/src/main.ts', [1, 1]);
		const store = open();
		await store.refresh();

		const figures = summary();
		assert.deepStrictEqual(figures.totals.lines, { found: 6, hit: 4 });
		assert.strictEqual(figures.files.length, 3);
		assert.deepStrictEqual(
			figures.groups.map(({ group, lines, leftOut }) => [group, lines.hit, lines.found, leftOut]),
			[
				['unit:api', 1, 2, 0],
				['unit:web', 0, 2, 0],
				['testcases', 1, 2, 0],
				['testcases:api', 2, 2, 0]
			]
		);

		const file = await store.mergedReport();
		assert.strictEqual(file, path.join(FOLDER, 'lcov.info'));
		assert.deepStrictEqual(totalsOf(parseLcov(readFileSync(file, 'utf8')).files), figures.totals);
		assert.strictEqual(readFileSync(path.join(FOLDER, '.gitignore'), 'utf8'), '*\n');
	});

	test('a look that finds the same runs reads no report, in this window or the next', async () => {
		put('unit:api', '2026-01-01', 'api/src/main.ts', [1, 0]);
		const store = open();
		await store.refresh();
		assert.deepStrictEqual(reads.splice(0), ['unit:api']);
		await store.refresh();
		assert.deepStrictEqual(reads, []);

		const next = open();
		await next.refresh();
		assert.deepStrictEqual(reads, []);

		put('unit:api', '2026-01-02', 'api/src/main.ts', [1, 1]);
		next.invalidate();
		// A scan is what asks, and it looks first.
		await next.reportFor(ROOT);
		assert.deepStrictEqual(summary().totals.lines, { found: 2, hit: 2 });
	});

	test('whether anything was measured is asked of the runs, not of a summary that may not be there', async () => {
		// After a `git pull`: runs with reports, and no merged one, since git ignores it.
		put('unit:api', '2026-01-01', 'api/src/main.ts', [1]);
		const store = open();
		assert.strictEqual(await store.mergedReport(), path.join(FOLDER, 'lcov.info'));
		assert.ok(existsSync(path.join(FOLDER, 'summary.json')));

		// The setting is cleared, and put back.
		const before = settings;
		settings = { command: 'run' };
		store.invalidate();
		assert.strictEqual(await store.mergedReport(), undefined);
		settings = before;
		store.invalidate();
		assert.ok(await store.mergedReport());
	});

	test('a source that is gone drops out, and with the last one the files go', async () => {
		put('unit:api', '2026-01-01', 'api/src/main.ts', [1]);
		put('unit:web', '2026-01-01', 'web/src/main.ts', [0]);
		put('TC-1', '2026-01-01', 'api/src/tc.ts', [0]);
		const store = open();
		await store.refresh();
		assert.strictEqual(summary().files.length, 3);

		testCases = [];
		settings = { ...settings, services: settings.services!.filter(({ id }) => id !== 'web') };
		await store.refresh();
		assert.strictEqual(summary().files.length, 1);

		settings = { command: 'run' };
		store.invalidate();
		assert.strictEqual(await store.mergedReport(), undefined);
		assert.strictEqual(existsSync(path.join(FOLDER, 'summary.json')), false);
	});

	test('a workspace that measures nothing costs no tracker scan and writes nothing', async () => {
		settings = { command: 'run {{id}}', services: [{ id: 'api', folder: 'api', unit: { command: 'x' } }] };
		const store = open();
		await store.refresh();
		assert.strictEqual(listed, 0);
		assert.strictEqual(existsSync(RESULTS), false);
	});

	test('asks made during a look end in one more', async () => {
		put('unit:api', '2026-01-01', 'api/src/main.ts', [1]);
		const store = open();
		const first = store.refresh();
		put('unit:api', '2026-01-02', 'api/src/main.ts', [0]);
		await Promise.all([first, store.refresh(), store.refresh(), store.refresh()]);
		assert.deepStrictEqual(summary().totals.lines, { found: 1, hit: 0 });
		assert.ok(listed <= 2, `${listed} looks`);
	});

	test('a scan gets its own folder’s files, under that folder’s paths, and none that changed since', async () => {
		const hash = async (file: string) => (await sourceHash(ROOT, file))!;
		const write = (file: string, text: string) => {
			mkdirSync(path.dirname(path.join(ROOT, file)), { recursive: true });
			writeFileSync(path.join(ROOT, file), text);
		};
		write('web/src/main.ts', 'w');
		write('api/src/old.ts', 'before');
		const measured = ['api/src/main.ts', 'api/src/old.ts', 'web/src/main.ts'];
		stored['unit:api'] = {
			run: '2026-01-01',
			text: measured.map((file) => lcov(file, [1, 0])).join(''),
			hashes: Object.fromEntries(await Promise.all(measured.map(async (file) => [file, await hash(file)])))
		};
		const store = open();
		write('api/src/old.ts', 'after');

		// Nobody looked yet: the ask does.
		const api = await store.reportFor(path.join(ROOT, 'api'));
		assert.deepStrictEqual([api?.files, api?.leftOut], [1, 1]);
		assert.deepStrictEqual(parseLcov(api!.lcov).files.map((file) => file.path), ['src/main.ts']);

		const whole = await store.reportFor(ROOT);
		assert.deepStrictEqual(
			parseLcov(whole!.lcov).files.map((file) => file.path),
			['api/src/main.ts', 'web/src/main.ts']
		);
		assert.strictEqual(await store.reportFor(path.join(ROOT, 'docs')), undefined);
		// The merged report itself is as it was measured.
		assert.strictEqual(summary().files.length, 3);
	});
});
