import * as assert from 'assert';
import type { ScanServerHandle } from '../scan/scanProvider';
import type { ScanServerStore } from '../scan/scanServerStore';
import { ScanTreeProvider } from '../scan/scanTreeProvider';

/**
 * The Code Quality section's timer polls rather than refreshes: a refresh drops
 * the server row and VS Code shows its progress bar for as long as the health
 * probe takes — every twenty seconds, and for good once a slow probe overlapped
 * the next tick. These hold the poll to "quiet unless something changed".
 */
suite('Code Quality section polling', () => {
	const handle = (patch: Partial<ScanServerHandle> = {}): ScanServerHandle => ({
		tool: 'sonarqube',
		mode: 'auto',
		projectName: 'bfast-sonar-repo',
		home: '/tmp/bfast-scan/repo',
		port: 9000,
		createdAt: '2026-09-20T00:00:00.000Z',
		status: 'running',
		credentialed: true,
		...patch
	});

	/** A store that answers from a field a test sets, counting what it was asked. */
	class FakeServers {
		server: ScanServerHandle = handle();
		gets = 0;
		runs = [];
		/** While set, `get` waits for it — a server that is slow to answer. */
		gate: Promise<void> | undefined;

		async get(): Promise<ScanServerHandle> {
			this.gets++;
			// What the server said when it was asked, however long it took to say it.
			const answer = { ...this.server };
			await this.gate;
			return answer;
		}
	}

	const setup = () => {
		const servers = new FakeServers();
		const tree = new ScanTreeProvider({
			servers: servers as unknown as ScanServerStore,
			toolLabel: () => 'SonarQube'
		});
		tree.setConfigured(true);
		let fired = 0;
		tree.onDidChangeTreeData(() => fired++);
		return { servers, tree, fired: () => fired };
	};

	const statusOf = async (tree: ScanTreeProvider) => {
		const [root] = await tree.getChildren();
		assert.strictEqual(root.kind, 'server');
		return root.kind === 'server' ? root.server.status : undefined;
	};

	test('a poll that finds nothing new repaints nothing', async () => {
		const { servers, tree, fired } = setup();
		await tree.getChildren();
		const before = fired();

		await tree.poll();
		assert.strictEqual(fired(), before, 'an unchanged section must not be repainted');

		const gets = servers.gets;
		await tree.getChildren();
		assert.strictEqual(servers.gets, gets, 'a paint after a poll is served from what is shown');
	});

	test('a poll that finds a change repaints once, from the row it read', async () => {
		const { servers, tree, fired } = setup();
		await tree.getChildren();
		const before = fired();

		servers.server = handle({ status: 'stopped' });
		await tree.poll();
		assert.strictEqual(fired(), before + 1);

		const gets = servers.gets;
		assert.strictEqual(await statusOf(tree), 'stopped');
		assert.strictEqual(servers.gets, gets, 'the repaint must not read the server again');
	});

	test('a tick that lands while the last read is still running is dropped', async () => {
		const { servers, tree } = setup();
		await tree.getChildren();
		let release!: () => void;
		servers.gate = new Promise((resolve) => (release = resolve));
		const gets = servers.gets;

		const first = tree.poll();
		const second = tree.poll();
		release();
		await Promise.all([first, second]);
		assert.strictEqual(servers.gets, gets + 1, 'overlapping polls must not stack reads');
	});

	test('a refresh reads afresh, and a poll begun before it cannot land after it', async () => {
		const { servers, tree } = setup();
		await tree.getChildren();

		// A poll starts and the server is slow to answer: it will say `running`.
		let release!: () => void;
		servers.gate = new Promise((resolve) => (release = resolve));
		const stale = tree.poll();

		// Meanwhile a gesture stops the server and refreshes.
		servers.gate = undefined;
		servers.server = handle({ status: 'stopped' });
		tree.refresh();
		assert.strictEqual(await statusOf(tree), 'stopped');

		release();
		await stale;
		assert.strictEqual(await statusOf(tree), 'stopped', 'the older read must not win');
	});

	test('an unconfigured section neither polls nor shows a row', async () => {
		const { servers, tree } = setup();
		tree.setConfigured(false);
		const gets = servers.gets;
		await tree.poll();
		assert.strictEqual(servers.gets, gets);
		assert.deepStrictEqual(await tree.getChildren(), []);
	});
});
