// What a service needs before anything of it can run: its folder on disk, and
// its compose services up in the master environment. Shared by a Run Tests
// batch (`testRunner.ts`, once per service) and a service's own suite
// (`serviceSuites.ts`), so both refuse in the same words.
//
// No `vscode` import.

import * as fs from 'fs/promises';
import { errorMessage } from '../platform/errors';
import { serviceLabel, type TestService } from '../settings/testServices';
import { stripAnsi } from './outputTail';

/** What a compose bring-up is handed: where its output goes, and how a Stop reaches it. */
export interface ServiceStackRun {
	onOutput: (text: string) => void;
	onCancel: (cancel: () => void) => void;
}

/** `MasterStack.composeUp`. Absent means there is no environments section to bring anything up in. */
export type ComposeUp = (services: readonly string[], run: ServiceStackRun) => Promise<void>;

/**
 * Readies a service's e2e tests, or answers the sentence its runs are told
 * with. Never rejects. A stopped bring-up answers one too; the caller knows it
 * was stopped, and says that instead.
 */
export async function readyService(
	service: TestService,
	cwd: string,
	run: ServiceStackRun & { composeUp?: ComposeUp }
): Promise<string | undefined> {
	const missing = await missingFolder(service, cwd);
	if (missing) {
		return missing;
	}
	const compose = service.e2e?.compose ?? [];
	if (compose.length === 0) {
		return undefined;
	}
	const label = serviceLabel(service);
	if (run.composeUp === undefined) {
		return `Service “${label}” needs compose services up, and BFAST cannot start them here.`;
	}
	run.onOutput(`— Bringing up ${compose.join(', ')} for ${label} in the Master environment\n`);
	try {
		await run.composeUp(compose, {
			onOutput: (text) => run.onOutput(stripAnsi(text)),
			onCancel: run.onCancel
		});
		return undefined;
	} catch (error) {
		return `The compose services of “${label}” did not come up: ${errorMessage(error)}`;
	}
}

/**
 * Checked because `spawn` reports a missing cwd as ENOENT on the executable,
 * which would be misdiagnosed as "cmd.exe is not installed".
 */
export async function missingFolder(service: TestService, cwd: string): Promise<string | undefined> {
	return (await isDirectory(cwd))
		? undefined
		: `The folder \`${service.folder}\` of service “${serviceLabel(service)}” does not exist in this workspace.`;
}

export async function isDirectory(target: string): Promise<boolean> {
	try {
		return (await fs.stat(target)).isDirectory();
	} catch {
		return false;
	}
}
