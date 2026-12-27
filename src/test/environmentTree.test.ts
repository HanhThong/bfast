import * as assert from 'assert';
import * as vscode from 'vscode';
import type { EnvironmentContext } from '../environments/environmentContext';
import type {
	EnvironmentContainer,
	EnvironmentHandle,
	EnvironmentProvider
} from '../environments/environmentProvider';
import { EnvironmentStore } from '../environments/environmentStore';
import type { AuditCopy } from '../environments/auditCopy';
import { K8sProvider } from '../environments/k8sProvider';
import type { EnvironmentsSettings } from '../settings/environmentSettings';
import { EnvironmentTreeProvider } from '../environments/environmentTreeProvider';
import { FakeEnvironmentProvider } from './fakeEnvironmentProvider';
import { FakeProcessRunner } from './fakeProcessRunner';
import { MockTicketStore } from './mockTicketStore';

/**
 * A port row has two ways to open now — an editor tab and the operating
 * system's browser — so what a row and its menu are *called* is the feature,
 * not decoration: a name that does not say where the page lands leaves the
 * user to find out by clicking.
 */
suite('Environment port rows', () => {
	const settings: EnvironmentsSettings = { portVariables: ['WEB_PORT'] };
	const context: EnvironmentContext = {
		repositoryRoot: () => '/repo',
		worktreesRoot: () => '/worktrees',
		settings: () => settings
	};

	/** A port row renders from the node alone; neither dep is read for one. */
	const provider = new EnvironmentTreeProvider({
		environments: new EnvironmentStore({
			context,
			provider: new FakeEnvironmentProvider(),
			runner: new FakeProcessRunner().runner,
			portProbe: async () => true
		}),
		tickets: new MockTicketStore()
	});

	test('a click opens the port in VS Code, and the row says so', () => {
		const item = provider.getTreeItem({ kind: 'port', name: 'WEB_PORT', port: 5173, main: true });

		// The click is the route the user already had; it must not have moved
		// to the browser under them.
		assert.strictEqual(item.command?.command, 'bfast.openEnvironmentPort');
		assert.strictEqual(item.command?.title, 'Open Port in VS Code');

		const tooltip = String(item.tooltip);
		assert.ok(tooltip.includes('http://localhost:5173'), tooltip);
		assert.ok(tooltip.includes('VS Code'), tooltip);
		assert.ok(tooltip.includes('browser'), tooltip);
	});

	test('the right-click menu offers both ways, each named after where it opens', () => {
		const extension = vscode.extensions.all.find((candidate) => candidate.id.endsWith('.bfast'));
		assert.ok(extension);

		const { commands, menus } = extension.packageJSON.contributes as {
			commands: { command: string; title: string }[];
			menus: Record<string, { command: string; when?: string; group?: string }[]>;
		};
		const titleOf = (id: string) => commands.find((entry) => entry.command === id)?.title;

		assert.strictEqual(titleOf('bfast.openEnvironmentPort'), 'Open Port in VS Code');
		assert.strictEqual(titleOf('bfast.openEnvironmentPortInBrowser'), 'Open Port in Browser');

		// Both sit on the port row's context menu — the one surface the browser
		// route has, since the row keeps its single inline button.
		const onPortRow = menus['view/item/context']
			.filter((entry) => entry.when?.includes('viewItem == environmentPort'))
			.filter((entry) => entry.group !== 'inline@1')
			.map((entry) => entry.command);
		assert.ok(onPortRow.includes('bfast.openEnvironmentPort'), onPortRow.join(', '));
		assert.ok(onPortRow.includes('bfast.openEnvironmentPortInBrowser'), onPortRow.join(', '));
	});
});

/**
 * The container rows and the three ways there can be none.
 *
 * docs/environments/container-logs.md is the spec: an empty list is a fact
 * about the stack and a failed query is a fact about the machine, and the
 * second rendered as the first would tell someone whose Docker is not running
 * that their environment has nothing in it.
 */
suite('Environment container rows', () => {
	const settings: EnvironmentsSettings = { portVariables: ['WEB_PORT'] };
	const context: EnvironmentContext = {
		repositoryRoot: () => '/repo',
		worktreesRoot: () => '/worktrees',
		settings: () => settings
	};

	const handle: EnvironmentHandle = {
		id: 'ST-1.2',
		scope: 'ticket',
		ticketId: 'ST-1.2',
		kind: 'docker-compose',
		branch: 'story/ST-1.2',
		worktreePath: '/worktrees/ST-1.2',
		projectName: 'bfast-st-1-2',
		ports: { WEB_PORT: 20000 },
		mainPort: 'WEB_PORT',
		createdAt: '2026-09-20T00:00:00.000Z',
		status: 'error'
	};

	const container = (patch: Partial<EnvironmentContainer>): EnvironmentContainer => ({
		id: 'aaa',
		name: 'bfast-st-1-2-web-1',
		service: 'web',
		state: 'running',
		status: 'Up 3 minutes (healthy)',
		...patch
	});

	const treeFor = (provider: EnvironmentProvider) =>
		new EnvironmentTreeProvider({
			environments: new EnvironmentStore({
				context,
				provider,
				runner: new FakeProcessRunner().runner,
				portProbe: async () => true
			}),
			tickets: new MockTicketStore()
		});

	test('the ports come first, then a row per container that answers the click', async () => {
		const provider = treeFor(
			new FakeEnvironmentProvider({
				containers: {
					'ST-1.2': [
						container({}),
						container({
							id: 'bbb',
							name: 'bfast-st-1-2-api-1',
							service: 'api',
							state: 'exited',
							status: 'Exited (1) 12 seconds ago',
							exitCode: 1
						})
					]
				}
			})
		);

		const children = await provider.getChildren({ kind: 'environment', environment: handle });
		assert.deepStrictEqual(
			children.map((node) => node.kind),
			['port', 'container', 'container']
		);

		const web = provider.getTreeItem(children[1]);
		assert.strictEqual(web.label, 'web');
		// The backend's own sentence, not a BFAST paraphrase of it.
		assert.strictEqual(web.description, 'Up 3 minutes (healthy)');
		assert.strictEqual(web.contextValue, 'environmentContainer');
		// A log tab is cheap and closable, so the row answers the click — unlike
		// the environment row, where a click spawning a window was an accident
		// waiting to happen.
		assert.strictEqual(web.command?.command, 'bfast.openContainerLog');
		assert.strictEqual((web.iconPath as vscode.ThemeIcon).id, 'circle-filled');
	});

	test('a container that died wears the error icon — that is the culprit, at a glance', async () => {
		const provider = treeFor(
			new FakeEnvironmentProvider({
				containers: {
					'ST-1.2': [
						container({ service: 'api', state: 'exited', status: 'Exited (1)', exitCode: 1 }),
						container({
							id: 'ccc',
							name: 'bfast-st-1-2-seed-1',
							service: 'seed',
							state: 'exited',
							status: 'Exited (0)',
							exitCode: 0
						})
					]
				}
			})
		);

		const children = await provider.getChildren({ kind: 'environment', environment: handle });
		const [failed, cleanly] = children
			.filter((node) => node.kind === 'container')
			.map((node) => provider.getTreeItem(node));

		assert.strictEqual((failed.iconPath as vscode.ThemeIcon).id, 'error');
		// A job that ran and exited 0 did its job; only a non-zero exit is red.
		assert.strictEqual((cleanly.iconPath as vscode.ThemeIcon).id, 'circle-outline');
	});

	test('an empty listing says the environment is not running, and is not a warning', async () => {
		const provider = treeFor(new FakeEnvironmentProvider());

		const children = await provider.getChildren({ kind: 'environment', environment: handle });
		const note = children.find((node) => node.kind === 'note');
		assert.ok(note && note.kind === 'note');
		assert.strictEqual(note.warning, false);
		assert.match(note.text, /not running/);

		const item = provider.getTreeItem(note);
		assert.strictEqual((item.iconPath as vscode.ThemeIcon).id, 'info');
		// Its own context value, so no container or port menu entry lands on it.
		assert.strictEqual(item.contextValue, 'environmentNote');
	});

	test('a backend that could not be asked says so, rather than showing nothing', async () => {
		const provider = treeFor(
			new FakeEnvironmentProvider({
				containersFail: { 'ST-1.2': 'Cannot connect to the Docker daemon.' }
			})
		);

		const children = await provider.getChildren({ kind: 'environment', environment: handle });
		const note = children.find((node) => node.kind === 'note');
		assert.ok(note && note.kind === 'note');
		assert.strictEqual(note.warning, true);
		assert.match(note.text, /^Could not list containers: Cannot connect to the Docker daemon\.$/);
		assert.strictEqual(
			(provider.getTreeItem(note).iconPath as vscode.ThemeIcon).id,
			'warning'
		);
	});

	test('a provider that does not implement this says exactly that, unprefixed', async () => {
		// The k8s stub's answer is already a whole sentence; wrapping it in
		// "Could not list containers:" would read as a failure rather than as a
		// feature that has not shipped.
		const provider = treeFor(new K8sProvider());

		const children = await provider.getChildren({ kind: 'environment', environment: handle });
		const note = children.find((node) => node.kind === 'note');
		assert.ok(note && note.kind === 'note');
		assert.strictEqual(note.text, 'Kubernetes environments are not implemented yet.');
		assert.strictEqual(note.warning, true);
	});

	test('an environment with no ports is still expandable — its containers are under it too', () => {
		const provider = treeFor(new FakeEnvironmentProvider());
		const item = provider.getTreeItem({
			kind: 'environment',
			environment: { ...handle, ports: {}, mainPort: undefined }
		});

		assert.strictEqual(item.collapsibleState, vscode.TreeItemCollapsibleState.Collapsed);
	});
});

/**
 * The timer polls, a gesture refreshes. A refresh drops the rows and VS Code
 * draws its progress bar while they are read again; every read is a `docker
 * compose` call, which takes seconds once Docker Desktop has been idle. So a
 * timer that refreshed flashed that bar every ten seconds — and kept it up for
 * good once a slow read overlapped the next tick. A poll reads in the
 * background and repaints only when something changed.
 */
suite('Environment section polling', () => {
	const handle = (patch: Partial<EnvironmentHandle> = {}): EnvironmentHandle => ({
		id: 'master',
		scope: 'master',
		kind: 'docker-compose',
		branch: 'main',
		worktreePath: '/repo',
		projectName: 'bfast-master-repo',
		ports: { WEB_PORT: 20000 },
		mainPort: 'WEB_PORT',
		createdAt: '2026-09-20T00:00:00.000Z',
		status: 'running',
		...patch
	});
	const web = (status: string): EnvironmentContainer => ({
		id: 'aaa',
		name: 'bfast-master-repo-web-1',
		service: 'web',
		state: 'running',
		status
	});

	/** A store that answers from fields a test sets, counting what it was asked. */
	class FakeStore {
		environments: EnvironmentHandle[] = [handle()];
		containerStatus = 'Up 7 minutes (healthy)';
		lists = 0;
		containerCalls = 0;
		/** While set, `list` waits for it — a Docker that is slow to answer. */
		gate: Promise<void> | undefined;

		async list(): Promise<EnvironmentHandle[]> {
			this.lists++;
			// What Docker said when it was asked, however long it took to say it.
			const answer = this.environments.map((environment) => ({ ...environment }));
			await this.gate;
			return answer;
		}

		async containers(): Promise<EnvironmentContainer[]> {
			this.containerCalls++;
			return [web(this.containerStatus)];
		}
	}

	const setup = () => {
		const store = new FakeStore();
		const tree = new EnvironmentTreeProvider({
			environments: store as unknown as EnvironmentStore,
			tickets: new MockTicketStore()
		});
		tree.setConfigured(true);
		let fired = 0;
		tree.onDidChangeTreeData(() => fired++);
		return { store, tree, fired: () => fired };
	};

	/** What VS Code does on a paint with the master row open: the roots, then its children. */
	const paint = async (tree: EnvironmentTreeProvider) => {
		const roots = await tree.getChildren();
		const children = await tree.getChildren(roots[0]);
		return { roots, children };
	};

	test('a poll that finds nothing new repaints nothing and asks Docker nothing more', async () => {
		const { store, tree, fired } = setup();
		await paint(tree);
		const before = fired();

		await tree.poll();
		assert.strictEqual(fired(), before, 'an unchanged section must not be repainted');

		// Even when VS Code asks again, the rows it already has are served.
		const lists = store.lists;
		const calls = store.containerCalls;
		await paint(tree);
		assert.strictEqual(store.lists, lists);
		assert.strictEqual(store.containerCalls, calls);
	});

	test('a poll that finds a change repaints once, with the rows it already read', async () => {
		const { store, tree, fired } = setup();
		await paint(tree);
		const before = fired();

		store.containerStatus = 'Up 8 minutes (healthy)';
		await tree.poll();
		assert.strictEqual(fired(), before + 1);

		const lists = store.lists;
		const { children } = await paint(tree);
		assert.strictEqual(store.lists, lists, 'the repaint must not read Docker a second time');
		const row = children.find((node) => node.kind === 'container');
		assert.ok(row && row.kind === 'container');
		assert.strictEqual(row.container.status, 'Up 8 minutes (healthy)');
	});

	test('a tick that lands while Docker is still answering the last one is dropped', async () => {
		const { store, tree } = setup();
		await paint(tree);

		let release!: () => void;
		store.gate = new Promise((resolve) => (release = resolve));
		const lists = store.lists;
		const first = tree.poll();
		await tree.poll();
		await tree.poll();
		release();
		await first;
		assert.strictEqual(store.lists, lists + 1, 'polls must never pile up behind a slow Docker');
	});

	test('a refresh reads afresh, and a poll that started before it never lands after it', async () => {
		const { store, tree, fired } = setup();
		await paint(tree);

		let release!: () => void;
		store.gate = new Promise((resolve) => (release = resolve));
		const stale = tree.poll();
		store.gate = undefined;

		store.environments = [handle({ status: 'stopped' })];
		tree.refresh();
		const firedAfterRefresh = fired();
		const { roots } = await paint(tree);
		assert.ok(roots[0].kind === 'environment' && roots[0].environment.status === 'stopped');

		release();
		await stale;
		assert.strictEqual(fired(), firedAfterRefresh, 'the older read must not repaint over the newer one');
	});

	test('the copy an audit attacks has a row, with logs to read and nothing to start or stop', async () => {
		const store = new FakeStore();
		let copies: AuditCopy[] | Error = [];
		const tree = new EnvironmentTreeProvider({
			environments: store as unknown as EnvironmentStore,
			tickets: new MockTicketStore(),
			auditCopies: async () => {
				if (copies instanceof Error) {
					throw copies;
				}
				return copies;
			}
		});
		tree.setConfigured(true);
		let fired = 0;
		tree.onDidChangeTreeData(() => fired++);
		await tree.getChildren();

		const copy: AuditCopy = {
			projectName: 'bfast-audit-1f-2',
			runId: 'r1',
			label: 'app',
			createdAt: '2026-12-24T15:11:47.492Z',
			branch: 'feat/login',
			state: 'running',
			about: 'Running · under attack'
		};
		copies = [copy];
		await tree.poll();
		assert.strictEqual(fired, 1, 'it shows up by itself');
		const [, row] = await tree.getChildren();
		const item = tree.getTreeItem(row);
		assert.deepStrictEqual([item.label, item.description], ['Audit of app', 'Running · under attack']);
		assert.strictEqual(item.contextValue, 'auditCopy:running');
		assert.strictEqual(item.command?.command, 'bfast.openSecurityAudit');
		assert.strictEqual((item.command?.arguments?.[0] as { runId: string }).runId, 'r1');

		const [container] = await tree.getChildren(row);
		assert.ok(container.kind === 'container');
		assert.strictEqual(container.environment.projectName, 'bfast-audit-1f-2');
		const inside = tree.getTreeItem(container);
		assert.strictEqual(inside.contextValue, 'auditContainer');
		assert.strictEqual(inside.command?.command, 'bfast.openContainerLog');

		const calls = store.containerCalls;
		await tree.poll();
		assert.strictEqual(store.containerCalls, calls + 1, 'an open row is kept up to date');

		copies = [{ ...copy, projectName: 'bfast-audit-1f-3', vm: true }];
		tree.refresh();
		const [, machine] = await tree.getChildren();
		const asked = store.containerCalls;
		assert.deepStrictEqual((await tree.getChildren(machine)).map((node) => node.kind), ['note']);
		assert.strictEqual(store.containerCalls, asked, 'its containers are not this Docker’s to list');

		copies = new Error('no Docker');
		await tree.poll();
		assert.strictEqual((await tree.getChildren()).length, 1, 'the environments are there without it');
	});

	test('no gesture of an environment reaches a copy but reading a log', () => {
		const extension = vscode.extensions.all.find((candidate) => candidate.id.endsWith('.bfast'));
		const menu = (
			extension?.packageJSON.contributes.menus as Record<string, { command: string; when: string }[]>
		)['view/item/context'].filter(({ when }) => when.includes('bfast.environments'));
		const offered = (viewItem: string): string[] =>
			[
				...new Set(
					menu
						.filter(({ when }) => {
							const pattern = /viewItem =~ \/(.+)\/$/.exec(when)?.[1];
							return pattern ? new RegExp(pattern).test(viewItem) : when.endsWith(`viewItem == ${viewItem}`);
						})
						.map(({ command }) => command)
				)
			].sort();
		assert.deepStrictEqual(offered('auditCopy:running'), ['bfast.openSecurityAudit']);
		assert.deepStrictEqual(offered('auditCopy:preparing'), ['bfast.openSecurityAudit']);
		assert.deepStrictEqual(offered('auditCopy:left'), ['bfast.openSecurityAudit', 'bfast.removeAuditSandbox']);
		assert.deepStrictEqual(offered('auditContainer'), ['bfast.openContainerLog']);
		assert.deepStrictEqual(offered('environmentContainer'), ['bfast.openContainerLog', 'bfast.restartContainer']);
	});

	test('a collapsed environment costs no container listing per poll', async () => {
		const { store, tree } = setup();
		const { roots } = await paint(tree);
		tree.setExpanded(roots[0], false);

		const calls = store.containerCalls;
		await tree.poll();
		assert.strictEqual(store.containerCalls, calls);
	});
});
