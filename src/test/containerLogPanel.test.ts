import * as assert from 'assert';
import * as vscode from 'vscode';
import type { EnvironmentContext } from '../environments/environmentContext';
import type { EnvironmentContainer, EnvironmentHandle } from '../environments/environmentProvider';
import { EnvironmentStore } from '../environments/environmentStore';
import { ContainerLogPanel } from '../environments/containerLogPanel';
import type { EnvironmentsSettings } from '../settings/environmentSettings';
import { FakeEnvironmentProvider } from './fakeEnvironmentProvider';
import { FakeProcessRunner } from './fakeProcessRunner';

/**
 * A log tab is a live stream, so opening a second container's log must not take
 * the first one's tab away — watching the gateway while the worker crashes is
 * the whole point of the list, and it needs two tabs.
 *
 * Note what this host can and cannot show: `createWebviewPanel` opens a
 * non-preview tab here, so the `isPreview` assertion cannot fail in this suite
 * today. It stays because it is the guarantee the feature owes — a workbench
 * that opens the panel as a preview tab (as a real window was observed to do)
 * must find it pinned by the time the stream starts.
 */
suite('Container log tabs', () => {
	const settings: EnvironmentsSettings = {};
	const context: EnvironmentContext = {
		repositoryRoot: () => '/repo',
		worktreesRoot: () => '/worktrees',
		settings: () => settings
	};

	const environments = new EnvironmentStore({
		context,
		provider: new FakeEnvironmentProvider(),
		runner: new FakeProcessRunner().runner,
		portProbe: async () => true
	});

	const env: EnvironmentHandle = {
		id: 'master',
		scope: 'master',
		kind: 'docker-compose',
		branch: 'master',
		worktreePath: '/repo',
		projectName: 'bfast-master-x',
		ports: {},
		createdAt: '',
		status: 'running'
	};

	const container = (service: string): EnvironmentContainer => ({
		id: service,
		name: `bfast-master-x-${service}-1`,
		service,
		state: 'running',
		status: 'Up 1 minute'
	});

	const opened: ContainerLogPanel[] = [];

	suiteTeardown(() => {
		// Tabs left behind would follow the other suites around.
		for (const panel of opened) {
			panel.dispose();
		}
	});

	const logTabs = () =>
		vscode.window.tabGroups.all
			.flatMap((group) => group.tabs)
			.filter((tab) => tab.label.startsWith('Log — '));

	test('a second container opens its own tab, and neither is left as a preview', async () => {
		const extensionUri = vscode.extensions.all.find((entry) =>
			entry.id.endsWith('.bfast')
		)?.extensionUri;
		assert.ok(extensionUri);

		opened.push(ContainerLogPanel.show(extensionUri, environments, env, container('map-api')));
		await settle();
		opened.push(ContainerLogPanel.show(extensionUri, environments, env, container('redis')));
		await settle();

		const tabs = logTabs();
		assert.deepStrictEqual(
			tabs.map((tab) => tab.label).sort(),
			['Log — Master map-api-1', 'Log — Master redis-1']
		);
		for (const tab of tabs) {
			assert.strictEqual(tab.isPreview, false, `${tab.label} must not be a preview tab`);
		}
	});

	test('the same container reuses its tab rather than doubling it', async () => {
		const extensionUri = vscode.extensions.all.find((entry) =>
			entry.id.endsWith('.bfast')
		)?.extensionUri;
		assert.ok(extensionUri);

		const before = logTabs().length;
		opened.push(ContainerLogPanel.show(extensionUri, environments, env, container('map-api')));
		await settle();

		assert.strictEqual(logTabs().length, before);
	});

	test('a restart ends the tab’s stream as “restarted”, then follows again from the engine’s start time', async () => {
		const extensionUri = vscode.extensions.all.find((entry) =>
			entry.id.endsWith('.bfast')
		)?.extensionUri;
		assert.ok(extensionUri);
		const provider = new FakeEnvironmentProvider();
		const store = new EnvironmentStore({
			context,
			provider,
			runner: new FakeProcessRunner().runner,
			portProbe: async () => true
		});
		const worker = container('worker');
		const panel = ContainerLogPanel.show(extensionUri, store, env, worker);
		opened.push(panel);

		// The webview's own handshake is not this test's subject: what the host
		// posts is, so the post is recorded and the tab marked ready by hand.
		const posted: { type: string; reason?: string }[] = [];
		const inside = panel as unknown as {
			post(message: { type: string; reason?: string }): void;
			ready: boolean;
			start(): void;
		};
		inside.post = (message) => posted.push(message);
		inside.ready = true;
		inside.start();
		// The real webview may also say it is ready and start a follow of its
		// own; whichever began it, exactly one is live and it is the last run.
		const live = () => provider.logRuns[provider.logRuns.length - 1];
		assert.ok(provider.logRuns.length >= 1);

		// The engine ends the follow as the container stops — before the
		// restart returns — and the tab says why.
		ContainerLogPanel.restarting(env, worker);
		live().operation.resolveNow();
		await settle();
		assert.deepStrictEqual(
			posted.filter((message) => message.type === 'containerLogEnded').map((message) => message.reason),
			['the container was restarted']
		);

		// Mark the webview as having nothing more to say, so only the resume starts a follow.
		inside.ready = true;
		const before = provider.logRuns.length;
		ContainerLogPanel.resume(env, worker, '2026-12-06T10:00:01.123456789Z');
		assert.strictEqual(provider.logRuns.length, before + 1);
		assert.strictEqual(provider.logSince[provider.logSince.length - 1], '2026-12-06T10:00:01.123456789Z');

		// With no restart under way, a stream that ends is a container that went.
		live().operation.resolveNow();
		await settle();
		// Every stream the restart ended says so — the webview may have begun a
		// follow of its own in between, which the resume then ends the same way —
		// and only the last, with no restart under way, is a container that went.
		const reasons = posted
			.filter((message) => message.type === 'containerLogEnded')
			.map((message) => message.reason);
		assert.strictEqual(reasons[reasons.length - 1], 'the container is gone');
		assert.ok(
			reasons.slice(0, -1).every((reason) => reason === 'the container was restarted'),
			JSON.stringify(reasons)
		);
		store.dispose();
	});
});

/** The tab list is updated over an event, so it lags the call that caused it. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 400));
