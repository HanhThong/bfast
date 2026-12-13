import * as assert from 'assert';
import type { RunningProcess } from '../platform/runProcess';
import { SCREENSHOT_MTIME_SLACK_MS, takeScreenshot, type ScreenshotDeps } from '../design/uiScreenshot';

const START = 1_800_000_000_000;

/** A Playwright that always exits 0; whether it wrote the file is `modifiedAt`'s to say. */
function deps(modifiedAt: number | undefined): ScreenshotDeps {
	const running = {
		completed: Promise.resolve({ exitCode: 0, stdout: '', stderr: '' }),
		cancel: () => undefined
	} as unknown as RunningProcess;
	return {
		runner: () => running,
		exists: async () => true,
		modifiedAt: async () => modifiedAt,
		now: () => START,
		roots: () => ['/repo']
	};
}

suite('BFAST UI design screenshots', () => {
	test('a file written by this run is a screenshot', async () => {
		assert.deepStrictEqual(await takeScreenshot(deps(START + 900), 'http://localhost:4100', '/r/shot.png'), {
			ok: true
		});
	});

	// The file name is fixed per environment and document, so the last run's
	// picture may be sitting there: a Playwright that exits 0 without writing
	// must not pass it off as taken just now.
	test("the previous run's file, or none at all, is no screenshot", async () => {
		for (const stale of [START - SCREENSHOT_MTIME_SLACK_MS - 60_000, undefined]) {
			const outcome = await takeScreenshot(deps(stale), 'http://localhost:4100', '/r/shot.png');
			assert.strictEqual(outcome.ok, false);
			assert.match((outcome as { message: string }).message, /wrote nothing/);
		}
	});

	test('only an environment address is ever shot', async () => {
		const outcome = await takeScreenshot(deps(START), 'https://example.com', '/r/shot.png');
		assert.strictEqual(outcome.ok, false);
	});
});
