// The security review tab: one change, start to finish. docs/audit/review.md
// §The tab is the spec.
//
// A thin translator, like `ScanPanel`: every decision is `reviewRunner.ts`'s,
// and this turns each report into a message and each button into a call.
//
// Unlike a scan's, a finished review is on disk, so the tab can come back to
// one. It never comes back to a run, which was a child process.

import * as vscode from 'vscode';
import { describeProgress } from '../ai/generateChildren';
import type { AiProgress } from '../ai/aiProvider';
import { openReported } from '../host/openReported';
import { renderWebviewHtml } from '../host/webviewHtml';
import { errorMessage } from '../platform/errors';
import { unhandled } from '../platform/exhaustive';
import { DEFAULT_FAIL_ON, runsSecondCheck } from '../settings/auditSettings';
import type { HostToReview, ReviewToHost } from '../shared/protocol';
import { previewReview, runReview, type ReviewProgress } from './reviewRunner';
import type { ReviewServices } from './reviewServices';
import type { ReviewStep } from './reviewReport';
import type { StoredReview } from './reviewStore';
import { WORKSPACE_TARGET } from './reviewTarget';
import { lastReviewText, outcomeText } from './reviewText';

const STEP_LABEL: Record<ReviewStep, string> = {
	building: 'Collecting the change',
	waiting: 'Waiting for a free agent',
	reviewing: 'Reading it as an attacker would',
	checking: 'Checking what needs attention',
	deciding: 'Checking the answer'
};

export class ReviewPanel {
	public static readonly viewType = 'bfast.securityReview';

	/** One per target: `workspace`, or a ticket id. */
	private static readonly panels = new Map<string, ReviewPanel>();

	private readonly disposables: vscode.Disposable[] = [];
	private disposed = false;
	private ready = false;
	/** The live run's, and what makes "one review at a time" true. */
	private run: AbortController | undefined;
	private preview: AbortController | undefined;
	/** The checkout the findings on screen are about. */
	private checkout = '';
	/** Whether a report or an ending is up, rather than the setup screen. */
	private settled = false;

	/**
	 * Opens a target's tab, or reveals the one it has. `last` asks for its last
	 * finished review rather than for the setup screen; a run that is going is
	 * never pushed aside by either.
	 */
	public static show(
		extensionUri: vscode.Uri,
		services: ReviewServices,
		ticketId: string | undefined,
		options: { last?: boolean } = {}
	): ReviewPanel {
		const column = vscode.window.activeTextEditor?.viewColumn ?? vscode.ViewColumn.One;
		const open = ReviewPanel.panels.get(ticketId ?? WORKSPACE_TARGET);
		if (open) {
			open.panel.reveal(column);
			if (options.last) {
				void open.showLast();
			}
			return open;
		}
		const panel = vscode.window.createWebviewPanel(
			ReviewPanel.viewType,
			titleFor(ticketId),
			column,
			ReviewPanel.webviewOptions(extensionUri)
		);
		return new ReviewPanel(panel, extensionUri, services, ticketId, options.last === true);
	}

	/** After a window reload: the last finished review, or the setup screen when there is none. */
	public static revive(
		panel: vscode.WebviewPanel,
		extensionUri: vscode.Uri,
		services: ReviewServices,
		ticketId: string | undefined
	): void {
		panel.webview.options = ReviewPanel.webviewOptions(extensionUri);
		new ReviewPanel(panel, extensionUri, services, ticketId, true);
	}

	private static webviewOptions(
		extensionUri: vscode.Uri
	): vscode.WebviewOptions & vscode.WebviewPanelOptions {
		return {
			enableScripts: true,
			// The log is the only proof a run of minutes is alive.
			retainContextWhenHidden: true,
			localResourceRoots: [vscode.Uri.joinPath(extensionUri, 'out', 'webview')]
		};
	}

	private constructor(
		private readonly panel: vscode.WebviewPanel,
		extensionUri: vscode.Uri,
		private readonly services: ReviewServices,
		private readonly ticketId: string | undefined,
		private openOnLast: boolean
	) {
		ReviewPanel.panels.set(this.target, this);
		this.panel.iconPath = vscode.Uri.joinPath(extensionUri, 'media', 'shield.svg');
		this.panel.webview.html = renderWebviewHtml(
			this.panel.webview,
			extensionUri,
			'review',
			'Security Review'
		);
		this.panel.webview.onDidReceiveMessage(
			(message: ReviewToHost) => this.handleMessage(message),
			undefined,
			this.disposables
		);
		// The setup screen describes files that change while the tab is away.
		this.panel.onDidChangeViewState(
			() => {
				if (this.panel.active && this.ready && !this.run && !this.settled) {
					void this.sendSetup();
				}
			},
			undefined,
			this.disposables
		);
		this.panel.onDidDispose(() => this.dispose(), undefined, this.disposables);
	}

	private get target(): string {
		return this.ticketId ?? WORKSPACE_TARGET;
	}

	public dispose(): void {
		if (this.disposed) {
			return;
		}
		this.disposed = true;
		if (ReviewPanel.panels.get(this.target) === this) {
			ReviewPanel.panels.delete(this.target);
		}
		// Closing the tab is as clear a stop as pressing the button.
		this.run?.abort();
		this.preview?.abort();
		this.panel.dispose();
		while (this.disposables.length > 0) {
			this.disposables.pop()?.dispose();
		}
	}

	private async handleMessage(message: ReviewToHost): Promise<void> {
		switch (message.type) {
			case 'reviewReady':
				this.ready = true;
				if (this.openOnLast) {
					this.openOnLast = false;
					await this.showLast();
				} else {
					await this.sendSetup();
				}
				break;
			case 'reviewStart':
				await this.start();
				break;
			case 'reviewCancel':
				this.run?.abort();
				break;
			case 'openLastReview':
				await this.showLast();
				break;
			case 'openFinding':
				await openReported(this.checkout, message.file, message.line, 'reviewed');
				break;
			case 'showReviewLog':
				this.services.output.show(true);
				break;
			case 'openReviewSettings':
				await vscode.commands.executeCommand('bfast.openSettings', 'audit');
				break;
			default:
				unhandled(message);
		}
	}

	private async sendContext(): Promise<StoredReview | undefined> {
		const { run, reviews } = this.services;
		const [availability, title, [last]] = await Promise.all([
			run.provider.availability(),
			this.ticketId ? this.services.ticketTitle(this.ticketId) : undefined,
			reviews.list(this.target)
		]);
		this.post({
			type: 'reviewContext',
			...(this.ticketId ? { ticketId: this.ticketId } : {}),
			...(title ? { title } : {}),
			skill: run.skillCommit,
			available: availability.ok,
			...(availability.message ? { unavailable: availability.message } : {}),
			failOn: run.settings().cloudflare?.failOn ?? DEFAULT_FAIL_ON,
			...(last
				? {
						last: {
							outcome: last.outcome,
							finishedAt: last.finishedAt,
							text: lastReviewText(last.outcome, await reviews.report(last))
						}
					}
				: {})
		});
		return last;
	}

	private async sendSetup(): Promise<void> {
		this.preview?.abort();
		const preview = new AbortController();
		this.preview = preview;
		await this.sendContext();
		let message: HostToReview;
		try {
			message = {
				type: 'reviewPreview',
				preview: await previewReview(this.services.run, this.ticketId, preview.signal)
			};
		} catch (error) {
			message = {
				type: 'reviewPreview',
				error: errorMessage(error, 'BFAST could not read the change.')
			};
		}
		// Overtaken by a newer one, or by a run.
		if (!preview.signal.aborted) {
			this.post(message);
		}
	}

	/** The last finished review from disk, or the setup screen when there is none. */
	private async showLast(): Promise<void> {
		if (this.run || !this.ready) {
			// Not listening yet: `reviewReady` asks again.
			this.openOnLast = !this.ready;
			return;
		}
		const last = await this.sendContext();
		if (this.run) {
			return;
		}
		if (!last) {
			await this.sendSetup();
			return;
		}
		this.preview?.abort();
		this.settled = true;
		this.checkout = last.checkout;
		const { runId: _runId, folder: _folder, ...record } = last;
		this.post({ type: 'reviewReport', record, report: await this.services.reviews.report(last) });
	}

	private async start(): Promise<void> {
		if (this.run) {
			return;
		}
		const run = new AbortController();
		this.run = run;
		this.preview?.abort();
		this.settled = true;
		const { output } = this.services;
		output.appendLine(`— Security Review of ${this.target}`);
		try {
			const result = await runReview(
				{ ...this.services.run, onProgress: (event) => this.report(event) },
				this.ticketId,
				run.signal
			);
			this.checkout = result.target?.checkout ?? '';
			output.appendLine(`— ${outcomeText(result.outcome, result.report).headline}`);
			if (result.recordError) {
				output.appendLine(`The verdict could not be written onto the ticket: ${result.recordError}`);
			}
			if (result.record && result.report) {
				this.post({
					type: 'reviewReport',
					record: result.record,
					report: result.report,
					...(result.message ? { message: result.message } : {}),
					...(result.recordError ? { recordError: result.recordError } : {})
				});
			} else {
				this.post({
					type: 'reviewEnded',
					outcome: result.outcome,
					...(result.message ? { message: result.message } : {})
				});
			}
		} finally {
			this.run = undefined;
			this.services.refresh();
		}
	}

	private report(event: ReviewProgress): void {
		const { output } = this.services;
		switch (event.kind) {
			case 'target':
				output.appendLine(`Comparing ${event.target.checkout} with ${event.target.base}`);
				break;
			case 'step':
				output.appendLine(STEP_LABEL[event.step]);
				this.post({
					type: 'reviewStep',
					step: event.step,
					secondCheck: runsSecondCheck(this.services.run.settings().cloudflare)
				});
				break;
			case 'output':
				output.append(event.text);
				for (const line of event.text.split('\n').filter((text) => text.trim().length > 0)) {
					this.post({ type: 'reviewLog', line });
				}
				break;
			case 'agent':
				this.reportAgent(event.progress);
				break;
			default:
				unhandled(event);
		}
	}

	private reportAgent(progress: AiProgress): void {
		const line = agentLine(progress);
		if (!line) {
			return;
		}
		if (line.heartbeat) {
			this.post({ type: 'reviewNote', note: line.text });
			return;
		}
		if (line.toChannel) {
			this.services.output.appendLine(line.text);
		}
		this.post({ type: 'reviewLog', line: line.text });
	}

	private post(message: HostToReview): void {
		if (!this.disposed) {
			void this.panel.webview.postMessage(message);
		}
	}
}

/**
 * One event of the agent as a line, and where it may go. What the agent thinks
 * and writes can spell a finding out, so neither reaches the output channel:
 * people paste logs into issues.
 */
export function agentLine(
	progress: AiProgress
): { text: string; heartbeat: boolean; toChannel: boolean } | undefined {
	switch (progress.kind) {
		case 'text':
			return { text: 'Writing the answer…', heartbeat: true, toChannel: false };
		case 'turn':
			return undefined;
		case 'thinking': {
			const text = describeProgress(progress);
			return text ? { text, heartbeat: progress.tokens !== undefined, toChannel: false } : undefined;
		}
		default: {
			const text = describeProgress(progress);
			return text ? { text, heartbeat: false, toChannel: true } : undefined;
		}
	}
}

function titleFor(ticketId: string | undefined): string {
	return `Security Review — ${ticketId ?? WORKSPACE_TARGET}`;
}
