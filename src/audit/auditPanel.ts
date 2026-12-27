// The security audit tab: one run, from its setup to its results.
// docs/audit/full-audit.md §The screens is the spec.
//
// A window onto `AuditSession` and nothing more. The audit is not the tab's:
// closing it stops nothing, and opening it again shows where the run has got to.

import * as path from 'path';
import * as vscode from 'vscode';
import type { WritableTicketStore } from '../data/ticketStore';
import { openAtCommit } from '../host/codeAtCommit';
import { openReported } from '../host/openReported';
import { renderWebviewHtml } from '../host/webviewHtml';
import { errorMessage } from '../platform/errors';
import { unhandled } from '../platform/exhaustive';
import type { AuditToHost, HostToAudit } from '../shared/protocol';
import { ticketDescription } from './auditPrompt';
import type { AuditSession } from './auditSession';
import type { AuditStore } from './auditStore';
import type { AuditScreen } from './auditView';

export interface AuditPanelServices {
	session: AuditSession;
	audits: AuditStore;
	tickets: Pick<WritableTicketStore, 'listSummaries' | 'createTicket'>;
	/** The "BFAST Code Quality" channel. Never given a finding. */
	output: vscode.OutputChannel;
	/** After a ticket was made from a finding. */
	onDidCreateTicket(ticketId: string): void;
}

/** At most this often: Docker's lines come in bursts. */
const POST_EVERY_MS = 250;

export class AuditPanel {
	public static readonly viewType = 'bfast.securityAudit';

	/** By run, and the one setup screen under the empty string. */
	private static readonly panels = new Map<string, AuditPanel>();

	private readonly disposables: vscode.Disposable[] = [];
	private disposed = false;
	private ready = false;
	private screen: AuditScreen | undefined;
	private preview: AbortController | undefined;
	private timer: ReturnType<typeof setTimeout> | undefined;
	private posting = false;
	private again = false;
	private posted = '';

	/** Opens a run's tab, or the setup screen's; reveals the one that is open. */
	public static show(
		extensionUri: vscode.Uri,
		services: AuditPanelServices,
		runId: string | undefined
	): void {
		const column = vscode.window.activeTextEditor?.viewColumn ?? vscode.ViewColumn.One;
		const open = AuditPanel.panels.get(runId ?? '');
		if (open) {
			open.panel.reveal(column);
			return;
		}
		const panel = vscode.window.createWebviewPanel(
			AuditPanel.viewType,
			'Security Audit',
			column,
			AuditPanel.webviewOptions(extensionUri)
		);
		new AuditPanel(panel, extensionUri, services, runId ?? '');
	}

	/** The setup screen shows something that moved elsewhere. */
	public static refreshSetup(): void {
		AuditPanel.panels.get('')?.schedule(0);
	}

	/** Closes a run's tab, when it is open. */
	public static close(runId: string): void {
		AuditPanel.panels.get(runId)?.dispose();
	}

	public static revive(
		panel: vscode.WebviewPanel,
		extensionUri: vscode.Uri,
		services: AuditPanelServices,
		runId: string
	): void {
		panel.webview.options = AuditPanel.webviewOptions(extensionUri);
		new AuditPanel(panel, extensionUri, services, runId);
	}

	private static webviewOptions(
		extensionUri: vscode.Uri
	): vscode.WebviewOptions & vscode.WebviewPanelOptions {
		return {
			enableScripts: true,
			retainContextWhenHidden: true,
			localResourceRoots: [vscode.Uri.joinPath(extensionUri, 'out', 'webview')]
		};
	}

	private constructor(
		private readonly panel: vscode.WebviewPanel,
		private readonly extensionUri: vscode.Uri,
		private readonly services: AuditPanelServices,
		private runId: string
	) {
		AuditPanel.panels.set(runId, this);
		panel.iconPath = vscode.Uri.joinPath(extensionUri, 'media', 'shield.svg');
		panel.webview.html = renderWebviewHtml(
			panel.webview,
			extensionUri,
			'audit',
			'Security Audit'
		);
		this.disposables.push(
			panel.webview.onDidReceiveMessage((message: AuditToHost) => {
				this.handleMessage(message).catch((error: unknown) => this.complain(error));
			}),
			services.session.onDidChange(() => this.schedule()),
			// The setup screen describes files and settings that change while the tab is away.
			panel.onDidChangeViewState(() => {
				if (panel.active && this.runId === '') {
					this.schedule(0);
				}
			}),
			panel.onDidDispose(() => this.dispose())
		);
	}

	public dispose(): void {
		if (this.disposed) {
			return;
		}
		this.disposed = true;
		if (AuditPanel.panels.get(this.runId) === this) {
			AuditPanel.panels.delete(this.runId);
		}
		clearTimeout(this.timer);
		this.preview?.abort();
		if (this.runId === '') {
			this.services.session.leaveSetup();
		}
		this.panel.dispose();
		while (this.disposables.length > 0) {
			this.disposables.pop()?.dispose();
		}
	}

	private async handleMessage(message: AuditToHost): Promise<void> {
		const { session, audits } = this.services;
		const { runId } = this;
		switch (message.type) {
			case 'auditReady':
				this.ready = true;
				this.posted = '';
				await this.send();
				break;
			case 'auditPreview':
				await this.sendPreview(message.scopes, message.ref);
				break;
			case 'auditStart':
				try {
					this.become(await session.start(message.setup));
				} finally {
					// A refused start leaves the setup screen, whose button waits for an answer.
					this.posted = '';
					this.schedule(0);
				}
				break;
			case 'auditStop':
				session.stop(runId);
				break;
			case 'auditContinueWithout':
				await session.continueWithout(runId);
				break;
			case 'auditOpenAgent':
				await session.handOverAgain(runId);
				break;
			case 'auditCopy':
				if (this.screen?.kind === 'handover') {
					await vscode.env.clipboard.writeText(
						(message.what === 'sentence' ? this.screen.sentence : this.screen.command) ?? ''
					);
				}
				break;
			case 'auditEnd':
				await this.end();
				break;
			case 'auditOutput':
				this.post({ type: 'auditOutput', of: message.of, text: await session.output(runId, message.of) });
				break;
			case 'auditScript':
				await this.script(message.n, message.as);
				break;
			case 'auditReproduce':
				await session.reproduce(runId, [message.fingerprint]);
				break;
			case 'auditSkipReplay':
				session.skipReplay();
				break;
			case 'auditFix':
				await session.fix(runId, message.fingerprint);
				break;
			case 'auditCreateTicket':
				await this.createTicket(message.fingerprint);
				break;
			case 'auditOpenPlace': {
				const code = await session.codeFor(runId);
				await ('commit' in code
					? openAtCommit(code.commit, message.file, message.line)
					: openReported(code.folder, message.file, message.line, 'audited'));
				break;
			}
			case 'auditOpenReport':
				await vscode.commands.executeCommand(
					'markdown.showPreview',
					vscode.Uri.file(path.join(audits.folder(runId), 'REPORT.md'))
				);
				break;
			case 'auditOpenFolder':
				await vscode.commands.executeCommand(
					'revealFileInOS',
					vscode.Uri.file(path.join(audits.folder(runId), 'audit.json'))
				);
				break;
			case 'auditShowRun':
				AuditPanel.show(this.extensionUri, this.services, message.runId);
				break;
			case 'auditNew':
				AuditPanel.show(this.extensionUri, this.services, undefined);
				break;
			case 'auditShowLog':
				this.services.output.show(true);
				break;
			case 'auditSignIn':
				await vscode.commands.executeCommand('bfast.setVmApiKey');
				break;
			case 'auditSettings':
				await vscode.commands.executeCommand('bfast.openSettings', 'audit');
				break;
			default:
				unhandled(message);
		}
	}

	/** Makes the setup tab the run's, or the run's the setup screen again. */
	private become(runId: string): void {
		if (AuditPanel.panels.get(this.runId) === this) {
			AuditPanel.panels.delete(this.runId);
		}
		this.runId = runId;
		AuditPanel.panels.set(runId, this);
	}

	private schedule(ms = POST_EVERY_MS): void {
		if (this.disposed || !this.ready) {
			return;
		}
		if (ms === 0) {
			clearTimeout(this.timer);
			this.timer = undefined;
		}
		this.timer ??= setTimeout(() => {
			this.timer = undefined;
			this.send().catch((error: unknown) => this.complain(error));
		}, ms);
	}

	private async send(): Promise<void> {
		// One at a time, or an older screen could land after a newer one.
		if (this.posting) {
			this.again = true;
			return;
		}
		this.posting = true;
		try {
			do {
				this.again = false;
				await this.sendOnce();
			} while (this.again && !this.disposed);
		} finally {
			this.posting = false;
		}
	}

	private async sendOnce(): Promise<void> {
		const { session } = this.services;
		const asked = this.runId;
		let screen: AuditScreen | undefined = asked ? await session.screen(asked) : undefined;
		if (asked !== this.runId || this.disposed) {
			this.again = true;
			return;
		}
		if (!screen) {
			// Never made, stopped while it was prepared, or deleted by hand.
			if (asked) {
				if (AuditPanel.panels.has('')) {
					this.dispose();
					return;
				}
				this.become('');
			}
			screen = await session.setup();
		}
		this.screen = screen;
		this.panel.title =
			screen.kind === 'setup'
				? 'Security Audit'
				: `Security Audit — ${screen.record.label}`;
		const message: HostToAudit = {
			type: 'auditView',
			...(this.runId ? { runId: this.runId } : {}),
			screen,
			activity: this.runId && session.busyWith === this.runId ? session.log : [],
			...(screen.kind === 'setup' && session.failure ? { failure: session.failure } : {})
		};
		// Most ticks change nothing on this tab's screen.
		const text = JSON.stringify(message);
		if (text !== this.posted) {
			this.posted = text;
			this.post(message);
		}
	}

	private async sendPreview(scopes: string[], ref: string | undefined): Promise<void> {
		this.preview?.abort();
		const preview = new AbortController();
		this.preview = preview;
		let message: HostToAudit;
		try {
			message = {
				type: 'auditPreview',
				scopes,
				ref,
				preview: await this.services.session.preview(scopes, ref, preview.signal)
			};
		} catch (error) {
			message = { type: 'auditPreview', scopes, ref, error: errorMessage(error) };
		}
		if (!preview.signal.aborted) {
			this.post(message);
		}
	}

	private async end(): Promise<void> {
		// Hours of work can be behind it, and the sandbox does not come back.
		if (this.screen?.kind === 'running') {
			const answer = await vscode.window.showWarningMessage(
				`End the audit of ${this.screen.record.label}?`,
				{
					modal: true,
					detail:
						this.screen.record.mode === 'isolated-vm'
							? `BFAST removes the virtual machine, and ${this.screen.record.agent} with it. What it has written so far is kept.`
							: `BFAST removes the sandbox and stops watching. ${this.screen.record.agent} goes on until you stop it there.`
				},
				'End audit'
			);
			if (answer !== 'End audit') {
				return;
			}
		}
		await this.services.session.end(this.runId);
	}

	private async script(n: number, as: 'text' | 'copy' | 'open'): Promise<void> {
		const file = await this.services.session.scriptFile(this.runId, n);
		const document = file
			? await vscode.workspace.openTextDocument(vscode.Uri.file(file)).then(
					(found) => found,
					() => undefined
				)
			: undefined;
		if (as === 'text') {
			this.post({ type: 'auditScript', n, text: document?.getText() ?? 'The script is not there any more.' });
		} else if (!document) {
			throw new Error('The script is not there any more.');
		} else if (as === 'copy') {
			await vscode.env.clipboard.writeText(document.getText());
		} else {
			await vscode.languages.setTextDocumentLanguage(
				document,
				document.lineAt(0).text.includes('node') ? 'javascript' : 'shellscript'
			);
			await vscode.window.showTextDocument(document, { preview: false });
		}
	}

	/**
	 * A ticket is committed with the tracker, so it can publish a defect nobody
	 * has fixed yet: the question names where to.
	 */
	private async createTicket(fingerprint: string): Promise<void> {
		const { session, tickets } = this.services;
		const { record, finding } = await session.finding(this.runId, fingerprint);
		const remote = await session.remote();
		const answer = await vscode.window.showWarningMessage(
			'Create a ticket from this finding?',
			{
				modal: true,
				detail: `The ticket ${
					finding.verdict === 'confirmed'
						? 'says how to use this defect'
						: 'describes a weakness that may be real'
				}, and it is committed with your tracker. ${
					remote
						? `Everyone who can read ${remote} can read it then.`
						: 'Everyone you share this repository with can read it then.'
				}`
			},
			'Create ticket'
		);
		if (answer !== 'Create ticket') {
			return;
		}
		const epics = (await tickets.listSummaries()).filter((ticket) => ticket.type === 'epic');
		if (epics.length === 0) {
			throw new Error('A ticket needs an epic to sit under. Create one in the Tickets section first.');
		}
		const parent = await vscode.window.showQuickPick(
			epics.map((epic) => ({ label: epic.id, description: epic.title, id: epic.id })),
			{ title: 'Create the story under', matchOnDescription: true }
		);
		if (!parent) {
			return;
		}
		const created = await tickets.createTicket({
			type: 'story',
			parentId: parent.id,
			title: finding.title.replace(/\s+/g, ' ').slice(0, 200),
			description: ticketDescription(finding, record),
			comment: 'Created from a finding of a security audit.'
		});
		this.services.onDidCreateTicket(created.id);
	}

	private complain(error: unknown): void {
		if (!this.disposed) {
			void vscode.window.showErrorMessage(errorMessage(error));
		}
	}

	private post(message: HostToAudit): void {
		if (!this.disposed) {
			void this.panel.webview.postMessage(message);
		}
	}
}
