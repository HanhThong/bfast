// "Run Service Tests…" — the `vscode` half of a service's suites, as
// `testCommands.ts` is of a Run Tests batch. docs/tests/services.md is the spec.
//
// Every decision lives in `serviceSuites.ts`; this file turns its events into
// what the window shows — the "BFAST Tests" channel, one cancellable
// notification per suite and the closing message — whichever surface started
// it, and turns the palette's gesture into `suites.start`. The tickets tree is
// never refreshed from here: a suite changes no ticket.

import * as vscode from 'vscode';
import {
	serviceLabel,
	suiteCommand,
	SUITE_KINDS,
	testServices,
	type SuiteKind
} from '../settings/testServices';
import type { TestsSettings } from '../settings/testsSettings';
import { suiteSentence, type SuiteState } from './serviceReport';
import type { ServiceSuites, SuiteRefusal } from './serviceSuites';

export interface SuiteCommandServices {
	suites: ServiceSuites;
	/** Read at call time, so the pick lists what the settings say now. */
	tests: () => TestsSettings | undefined;
	/** The "BFAST Tests" channel, shared with Run Tests. */
	output: vscode.OutputChannel;
}

export interface SuiteChoice {
	serviceId: string;
	suite: SuiteKind;
	label: string;
	/** The command, and where it runs. */
	description: string;
}

/** Each service and suite that has a command, in the settings' order. */
export function suiteChoices(tests: TestsSettings | undefined): SuiteChoice[] {
	return testServices(tests).flatMap((service) =>
		SUITE_KINDS.flatMap((suite) => {
			const command = suiteCommand(service, suite);
			return command === undefined
				? []
				: [
						{
							serviceId: service.id,
							suite,
							label: `${serviceLabel(service)} — ${suite} tests`,
							description: `${command} (in ${service.folder})`
						}
					];
		})
	);
}

/** What the notification says while a suite is live. */
export function suiteStateText(state: SuiteState): string {
	switch (state.status) {
		case 'preparing':
			return 'bringing its compose services up…';
		case 'waiting':
			return 'waiting for another test run to finish…';
		case 'running':
			return 'running…';
	}
}

export function registerSuiteCommands(services: SuiteCommandServices): vscode.Disposable[] {
	const { suites, output } = services;

	const notifications = new Map<string, { report: (message: string) => void; close: () => void }>();

	const subscription = suites.onDidProgress((ref, event) => {
		const key = `${ref.serviceId}:${ref.suite}`;
		switch (event.kind) {
			case 'state':
				if (!notifications.has(key)) {
					output.appendLine(`— ${ref.label}`);
					notify(ref.label, () => suites.cancel(ref.serviceId, ref.suite), (handle) =>
						notifications.set(key, handle)
					);
				}
				if (event.line) {
					output.appendLine(`— ${ref.label} started: ${event.line}`);
				}
				notifications.get(key)?.report(suiteStateText(event.state));
				break;
			case 'output':
				output.append(event.text);
				break;
			case 'ended': {
				const message = suiteSentence(ref.label, event.result);
				output.appendLine(`— ${message}`);
				notifications.get(key)?.close();
				notifications.delete(key);
				const { outcome } = event.result;
				if (outcome === 'stopped') {
					// The person who pressed Stop knows; the log has the line.
					break;
				}
				const show =
					outcome === 'passed'
						? vscode.window.showInformationMessage
						: outcome === 'error'
							? vscode.window.showErrorMessage
							: vscode.window.showWarningMessage;
				void show(message, 'Show Log').then((choice) => {
					if (choice === 'Show Log') {
						output.show(true);
					}
				});
				break;
			}
		}
	});

	return [
		{ dispose: subscription },
		vscode.commands.registerCommand('bfast.runServiceTests', async () => {
			const choices = suiteChoices(services.tests());
			if (choices.length === 0) {
				await offer(
					vscode.window.showWarningMessage,
					'No service has a unit or e2e command yet. Add one in the BFAST settings, on the Tests tab.',
					'Open Settings',
					'bfast.openSettings'
				);
				return;
			}
			const picked = await vscode.window.showQuickPick(choices, {
				title: 'BFAST — run a service’s tests',
				placeHolder: 'Which suite?',
				matchOnDescription: true
			});
			if (!picked) {
				return;
			}
			const started = await suites.start(picked.serviceId, picked.suite);
			if (started.kind === 'refused') {
				await showRefusal(started.reason, started.message);
			}
		})
	];
}

/** A refusal, with the one thing to do about it as a button where there is one. */
async function showRefusal(reason: SuiteRefusal, message: string): Promise<void> {
	switch (reason) {
		case 'no-master':
			await offer(
				vscode.window.showErrorMessage,
				message,
				'Create Master Environment',
				'bfast.createMasterEnvironment'
			);
			break;
		case 'unconfigured':
		case 'unknown-service':
		case 'reserved-id':
		case 'not-compose':
			await offer(vscode.window.showErrorMessage, message, 'Open Settings', 'bfast.openSettings');
			break;
		case 'running':
		case 'no-workspace':
			void vscode.window.showWarningMessage(message);
			break;
	}
}

async function offer(
	show: (message: string, ...items: string[]) => Thenable<string | undefined>,
	message: string,
	action: string,
	command: string
): Promise<void> {
	if ((await show(message, action)) === action) {
		void vscode.commands.executeCommand(command);
	}
}

/** One cancellable notification; its × is the same Stop the board has. */
function notify(
	label: string,
	cancel: () => void,
	register: (handle: { report: (message: string) => void; close: () => void }) => void
): void {
	void vscode.window.withProgress(
		{ location: vscode.ProgressLocation.Notification, title: `BFAST: ${label}`, cancellable: true },
		(progress, token) =>
			new Promise<void>((resolve) => {
				token.onCancellationRequested(cancel);
				register({ report: (message) => progress.report({ message }), close: resolve });
			})
	);
}
