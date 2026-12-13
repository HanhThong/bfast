// A screenshot of a running environment, for a UI design run to look at.
//
// Taken by the **workspace's own** Playwright (`playwright screenshot`), the
// trace viewer's route: BFAST ships no browser and adds no dependency, and a
// workspace that tests its UI with Playwright already has one. Best-effort by
// design — every failure is a sentence the run logs, never a failed run, since
// a screenshot only ever helps.
//
// The agent is never handed a browser or a network tool for this: the host
// takes the picture, and the agent `Read`s a PNG. `vscode`-free, so a test
// hands in a fake runner.

import { findPlaywrightCli } from '../testing/traceViewerLauncher';
import { ProcessError, type ProcessRunner } from '../platform/runProcess';
import { errorMessage } from '../platform/errors';

/** A page that has not settled in this long is shot as it is. */
export const SCREENSHOT_SETTLE_MS = 1_500;
/** Silence after which a screenshot is abandoned — a browser that will not launch. */
export const SCREENSHOT_IDLE_MS = 45_000;
/**
 * How far before the run's start a file's time may read and still count as
 * written by it: file-system timestamps are coarse on some systems (FAT is two
 * seconds). An earlier run's picture is minutes old, not one second.
 */
export const SCREENSHOT_MTIME_SLACK_MS = 2_000;

export interface ScreenshotDeps {
	runner: ProcessRunner;
	exists: (file: string) => Promise<boolean>;
	/** A file's modification time in ms, or `undefined` when there is none. */
	modifiedAt: (file: string) => Promise<number | undefined>;
	/** The clock the run is timed by; a test hands in its own. */
	now?: () => number;
	/** Folders whose `node_modules` may hold Playwright: `tests.cwd`, then the workspace. */
	roots: () => string[];
	/** The editor's own binary, run as node when no `node` is on PATH. */
	execPath?: string;
	env?: NodeJS.ProcessEnv;
}

export type ScreenshotOutcome = { ok: true } | { ok: false; message: string };

/**
 * Only ever a loopback address on a port an environment was given: the url is
 * built by the host from the environment's own record, never taken from a
 * setting or a message, and this is the check that keeps it so.
 */
export function isEnvironmentUrl(url: string): boolean {
	return /^http:\/\/localhost:\d{1,5}\/?$/.test(url);
}

export async function takeScreenshot(
	deps: ScreenshotDeps,
	url: string,
	file: string,
	signal?: { onCancel(cancel: () => void): void }
): Promise<ScreenshotOutcome> {
	if (!isEnvironmentUrl(url)) {
		return { ok: false, message: `${url} is not an environment address.` };
	}

	const found = await findPlaywrightCli(deps.roots(), deps.exists);
	if (!found) {
		return {
			ok: false,
			message: 'No screenshot: the workspace has no Playwright in node_modules.'
		};
	}

	const args = [
		found.cli,
		'screenshot',
		'--full-page',
		`--wait-for-timeout=${SCREENSHOT_SETTLE_MS}`,
		'--viewport-size=1280,800',
		url,
		file
	];

	// The file has a fixed name per environment and document, so the previous
	// run's picture may still be there: a Playwright that exits 0 without
	// writing must not pass it off as taken just now.
	const startedAt = (deps.now ?? Date.now)();

	const attempt = async (executable: string, extra: NodeJS.ProcessEnv) => {
		const running = deps.runner({
			executable,
			args,
			cwd: found.root,
			env: { ...(deps.env ?? process.env), ...extra },
			idleTimeoutMs: SCREENSHOT_IDLE_MS,
			maxBufferedOutput: 4_000
		});
		signal?.onCancel(() => running.cancel('the run was stopped'));
		return running.completed;
	};

	try {
		try {
			await attempt('node', {});
		} catch (error) {
			if (!(error instanceof ProcessError && error.code === 'not-installed' && deps.execPath)) {
				throw error;
			}
			await attempt(deps.execPath, { ELECTRON_RUN_AS_NODE: '1' });
		}
		const written = await deps.modifiedAt(file);
		return written !== undefined && written >= startedAt - SCREENSHOT_MTIME_SLACK_MS
			? { ok: true }
			: { ok: false, message: `No screenshot: Playwright wrote nothing for ${url}.` };
	} catch (error) {
		const detail =
			error instanceof ProcessError && error.result?.stderr
				? lastLine(error.result.stderr)
				: errorMessage(error, 'Playwright failed');
		return {
			ok: false,
			message:
				`No screenshot of ${url}: ${detail}` +
				(/executable doesn't exist|install/i.test(detail)
					? ' (run “npx playwright install chromium” in the workspace)'
					: '')
		};
	}
}

function lastLine(text: string): string {
	const lines = text
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter(Boolean);
	return lines.find((line) => /error/i.test(line)) ?? lines.at(-1) ?? 'Playwright failed';
}
