// The security review tab's host half, against the shipped scripts, a scratch
// repository and a scripted agent. The webview is a recorder.

import * as assert from 'assert';
import * as path from 'path';
import * as vscode from 'vscode';
import { agentLine, ReviewPanel } from '../audit/reviewPanel';
import type { ReviewServices } from '../audit/reviewServices';
import { ReviewStore } from '../audit/reviewStore';
import { runProcess } from '../platform/runProcess';
import { sharedLimiter } from '../platform/semaphore';
import type { HostToReview, ReviewToHost } from '../shared/protocol';
import { DEFECT, reply, scratchRepository, type Scratch, SKILL } from './auditScratch';
import { FakeAiProvider, type FakeAiOptions } from './fakeAiProvider';

type Sent<T extends HostToReview['type']> = Extract<HostToReview, { type: T }>;

suite('BFAST security review tab', () => {
	let scratch: Scratch;
	let open: { dispose(): void }[];
	setup(() => {
		scratch = scratchRepository();
		scratch.write(scratch.worktree, 'src/quiz.js', DEFECT);
		open = [];
	});
	teardown(() => {
		open.forEach((tab) => tab.dispose());
		scratch.dispose();
	});

	function services(options: FakeAiOptions = {}) {
		const ai = new FakeAiProvider(options);
		const reviews = new ReviewStore(() => scratch.repo);
		const channel: string[] = [];
		const value: ReviewServices = {
			run: {
				provider: ai,
				slots: sharedLimiter(() => 1),
				store: { recordNote: () => Promise.resolve({} as never) },
				reviews,
				skillFolder: SKILL,
				skillCommit: 'abc',
				runner: runProcess,
				settings: () => ({ trackerFolder: '.tracker' }),
				workspaceRoot: () => scratch.repo,
				sourceRepository: () => scratch.repo,
				resolveEnvironment: async (id) =>
					id === 'ST-1' ? { worktreePath: scratch.worktree, baseRef: 'main' } : undefined
			},
			reviews,
			output: {
				append: (text: string) => channel.push(text),
				appendLine: (text: string) => channel.push(text),
				show: () => undefined
			} as unknown as vscode.OutputChannel,
			refresh: () => undefined,
			ticketTitle: async () => 'Share a quiz'
		};
		return { value, ai, channel };
	}

	/** Revives a tab on a recorder, which is also how a reloaded window opens one. */
	function tab(value: ReviewServices, ticketId: string | undefined = 'ST-1') {
		const sent: HostToReview[] = [];
		const waiting: (() => void)[] = [];
		let receive: (message: ReviewToHost) => unknown = () => undefined;
		let disposed: () => void = () => undefined;
		const nothing = { dispose: () => undefined };
		const panel = {
			active: true,
			webview: {
				options: {},
				html: '',
				cspSource: '',
				asWebviewUri: (uri: vscode.Uri) => uri,
				postMessage: (message: HostToReview) => {
					sent.push(message);
					waiting.splice(0).forEach((wake) => wake());
				},
				onDidReceiveMessage: (handler: typeof receive) => {
					receive = handler;
					return nothing;
				}
			},
			onDidChangeViewState: () => nothing,
			onDidDispose: (handler: () => void) => {
				disposed = handler;
				return nothing;
			},
			reveal: () => undefined,
			dispose: () => undefined
		};
		ReviewPanel.revive(
			panel as unknown as vscode.WebviewPanel,
			vscode.Uri.file(path.join(SKILL, '..', '..', '..')),
			value,
			ticketId
		);
		open.push({ dispose: () => disposed() });
		const last = async <T extends HostToReview['type']>(type: T): Promise<Sent<T>> => {
			for (;;) {
				const found = sent.filter((message): message is Sent<T> => message.type === type).at(-1);
				if (found) {
					return found;
				}
				await new Promise<void>((wake) => waiting.push(wake));
			}
		};
		return { sent, last, send: (message: ReviewToHost) => receive(message), close: () => disposed() };
	}

	test('with no review yet it opens on the setup screen', async () => {
		const view = tab(services().value);
		await view.send({ type: 'reviewReady' });
		const context = await view.last('reviewContext');
		assert.strictEqual(context.ticketId, 'ST-1');
		assert.strictEqual(context.title, 'Share a quiz');
		assert.strictEqual(context.skill, 'abc');
		assert.strictEqual(context.failOn, 'high');
		assert.strictEqual(context.last, undefined);
		const { preview } = await view.last('reviewPreview');
		assert.deepStrictEqual(preview, {
			branch: 'story/ST-1',
			files: 1,
			base: 'main',
			baseRule: 'environment',
			missing: []
		});
	});

	test('a ticket with no environment is refused before Review can be pressed', async () => {
		const view = tab(services().value, 'ST-7');
		await view.send({ type: 'reviewReady' });
		assert.match((await view.last('reviewPreview')).error ?? '', /ST-7 has no environment/);
	});

	test('a missing assistant is said on the setup screen', async () => {
		const { value } = services({ availability: { ok: false, message: 'Install Claude Code.' } });
		const view = tab(value);
		await view.send({ type: 'reviewReady' });
		const context = await view.last('reviewContext');
		assert.strictEqual(context.available, false);
		assert.strictEqual(context.unavailable, 'Install Claude Code.');
	});

	test('a run reports its findings to the tab and never to the output channel', async () => {
		const { value, channel } = services({
			answer: reply(),
			progress: [
				{ kind: 'tool', name: 'Read', detail: 'src/quiz.js' },
				{ kind: 'thinking', text: 'The SQL injection is in the lookup' },
				{ kind: 'text', text: reply() }
			]
		});
		const view = tab(value);
		await view.send({ type: 'reviewStart' });
		const report = await view.last('reviewReport');
		assert.strictEqual(report.record.outcome, 'blocked');
		assert.strictEqual(report.report.findings[0].title, 'SQL injection in the quiz lookup');

		const log = view.sent.flatMap((message) => (message.type === 'reviewLog' ? [message.line] : []));
		assert.ok(log.includes('Read src/quiz.js'));
		assert.ok(log.includes('The SQL injection is in the lookup'));
		assert.ok(channel.includes('Read src/quiz.js'));
		assert.ok(!/injection|unescaped/i.test(channel.join('\n')), channel.join('\n'));
	});

	test('a reloaded window comes back to the last finished review', async () => {
		const { value } = services({ answer: reply() });
		const first = tab(value);
		await first.send({ type: 'reviewStart' });
		first.close();

		const second = tab(value);
		await second.send({ type: 'reviewReady' });
		const report = await second.last('reviewReport');
		assert.strictEqual(report.report.findings.length, 1);
		assert.strictEqual(report.record.checkout, scratch.worktree);
		assert.ok(!('folder' in report.record), 'where it is kept is the host’s to know');
		assert.ok(second.sent.every((message) => message.type !== 'reviewStep'));
	});

	test('a second start is ignored, and Stop ends the one that is going', async () => {
		const { value, ai } = services({ hang: true });
		const view = tab(value);
		const run = view.send({ type: 'reviewStart' });
		await view.send({ type: 'reviewStart' });
		while (ai.requests.length === 0) {
			await new Promise((wake) => setTimeout(wake, 10));
		}
		await view.send({ type: 'reviewCancel' });
		await run;
		assert.strictEqual(ai.requests.length, 1);
		assert.strictEqual((await view.last('reviewEnded')).outcome, 'cancelled');
	});

	test('closing the tab stops the run', async () => {
		const { value, ai } = services({ hang: true });
		const view = tab(value);
		const run = view.send({ type: 'reviewStart' });
		while (ai.requests.length === 0) {
			await new Promise((wake) => setTimeout(wake, 10));
		}
		view.close();
		await run;
		assert.deepStrictEqual(await value.reviews.list('ST-1'), []);
	});

	test('a finding opens inside the checkout and nowhere else', async () => {
		const { value } = services({ answer: reply() });
		const view = tab(value);
		await view.send({ type: 'reviewStart' });
		// Outside, and really there: only the refusal can keep it shut.
		scratch.write(scratch.root, 'secret.txt', 'secret');
		// Not awaited: the refusal's message waits for somebody to dismiss it.
		void view.send({ type: 'openFinding', file: '../../secret.txt', line: 1 });
		await view.send({ type: 'openFinding', file: 'src/quiz.js', line: 3 });
		const editor = vscode.window.activeTextEditor;
		assert.strictEqual(editor?.document.uri.fsPath, path.join(scratch.worktree, 'src', 'quiz.js'));
		assert.strictEqual(editor?.selection.active.line, 2);
		assert.ok(!vscode.workspace.textDocuments.some((one) => one.uri.fsPath.endsWith('secret.txt')));
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
	});

	test('only tool calls may reach the channel', () => {
		assert.strictEqual(agentLine({ kind: 'tool', name: 'Read', detail: 'a.js' })?.toChannel, true);
		for (const progress of [
			{ kind: 'text', text: '{"findings"' },
			{ kind: 'thinking', text: 'a hole' },
			{ kind: 'thinking', tokens: 1200 }
		] as const) {
			assert.strictEqual(agentLine(progress)?.toChannel, false);
		}
		assert.ok(!agentLine({ kind: 'text', text: '{"findings"' })?.text.includes('findings'));
	});
});
