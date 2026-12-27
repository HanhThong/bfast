import * as assert from 'assert';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { ReviewRecord } from '../audit/reviewReport';
import { MAX_REVIEW_RUNS, ReviewStore } from '../audit/reviewStore';

const RECORD: ReviewRecord = {
	outcome: 'passed',
	finishedAt: '2026-12-19T09:41:07.000Z',
	checkout: '/worktrees/ST-1.2',
	head: '3f2c1ab',
	dirty: false,
	base: 'main',
	baseRule: 'environment',
	missing: [],
	details: 'Fake assistant',
	skill: 'abc'
};
const START = Date.parse('2026-12-19T09:00:00.000Z');

suite('BFAST security review store', () => {
	let repo: string;
	let store: ReviewStore;
	setup(() => {
		repo = mkdtempSync(path.join(os.tmpdir(), 'bfast-reviews-'));
		store = new ReviewStore(() => repo);
	});
	teardown(() => rmSync(repo, { recursive: true, force: true }));

	test('the folder ignores itself before a run writes into it', async () => {
		await store.begin('ST-1.2', new Date(START));
		assert.strictEqual(readFileSync(path.join(repo, '.bfast/security/.gitignore'), 'utf8'), '*\n');
	});

	test('a run is listed only once run.json is there, newest first', async () => {
		const first = await store.begin('ST-1.2', new Date(START));
		assert.strictEqual(first.runId, '2026-12-19T09-00-00.000Z');
		assert.deepStrictEqual(await store.list('ST-1.2'), []);
		await store.finish('ST-1.2', first.folder, RECORD);

		const second = await store.begin('ST-1.2', new Date(START + 1000));
		await store.finish('ST-1.2', second.folder, { ...RECORD, outcome: 'blocked' });
		const runs = await store.list('ST-1.2');
		assert.deepStrictEqual(runs.map((run) => run.outcome), ['blocked', 'passed']);
		assert.deepStrictEqual(runs[1], { ...RECORD, ...first });
		assert.deepStrictEqual(await store.targets(), ['ST-1.2']);
	});

	test('keeps the newest runs, drops a dead one and leaves a live one alone', async () => {
		const dead = await store.begin('ST-1', new Date(START - 48 * 3_600_000));
		const live = await store.begin('ST-1', new Date(START - 60_000));
		for (let n = 0; n < MAX_REVIEW_RUNS + 2; n++) {
			const at = new Date(START + n * 1000);
			const { folder } = await store.begin('ST-1', at);
			await store.finish('ST-1', folder, { ...RECORD, finishedAt: at.toISOString() });
		}
		const runs = await store.list('ST-1');
		assert.strictEqual(runs.length, MAX_REVIEW_RUNS);
		assert.strictEqual(runs.at(-1)?.runId, '2026-12-19T09-00-02.000Z');
		assert.ok(!existsSync(dead.folder));
		assert.ok(existsSync(live.folder));
	});

	test('a rank’s # is written _', async () => {
		const { folder } = await store.begin('EP-1#2', new Date(START));
		assert.strictEqual(path.basename(path.dirname(folder)), 'EP-1_2');
	});

	test('reads forgivingly: a damaged run is skipped, a missing result is an empty report', async () => {
		const { folder } = await store.begin('ST-1', new Date(START));
		for (const damaged of ['not json', '[]', 'null', '{"outcome":"splendid"}', '{"outcome":"cancelled"}']) {
			writeFileSync(path.join(folder, 'run.json'), damaged);
			assert.deepStrictEqual(await store.list('ST-1'), [], damaged);
		}
		writeFileSync(path.join(folder, 'run.json'), '{"outcome":"passed","missing":[null,{"path":1}]}');
		const [run] = await store.list('ST-1');
		assert.deepStrictEqual(run.missing, []);
		assert.deepStrictEqual((await store.report(run)).findings, []);
	});

	test('no workspace: nothing to list, and a run says so', async () => {
		const none = new ReviewStore(() => undefined);
		assert.deepStrictEqual(await none.list('ST-1'), []);
		assert.deepStrictEqual(await none.targets(), []);
		await assert.rejects(none.begin('ST-1', new Date()));
	});
});
