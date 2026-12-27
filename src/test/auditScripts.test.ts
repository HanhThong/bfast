// The script wrappers against a fake process runner: argv, every exit code and
// the runtime fallback. `bundledAuditSkill.test.ts` holds the real scripts.

import * as assert from 'assert';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
	buildPacket,
	excludesEnvironment,
	gateArgs,
	packetArgs,
	runFiles,
	runGate,
	type RunFiles
} from '../audit/auditScripts';
import type { ReviewTarget } from '../audit/reviewTarget';
import { ProcessError, type ProcessRunner, type RunProcessRequest } from '../platform/runProcess';

const TARGET: ReviewTarget = {
	id: 'ST-1',
	checkout: '/wt',
	repository: '/repo',
	ownFolders: ['.tracker/', '.bfast/'],
	base: 'main',
	baseRule: 'environment',
	head: 'abc'
};

suite('BFAST audit scripts', () => {
	let folder: string;
	let files: RunFiles;
	const signal = new AbortController().signal;
	setup(() => {
		folder = mkdtempSync(path.join(os.tmpdir(), 'bfast-scripts-'));
		files = runFiles(folder);
	});
	teardown(() => rmSync(folder, { recursive: true, force: true }));

	/** Ends with `code` the way `runProcess` reports it: a non-zero exit rejects. */
	function exits(code: number, writesResult = true): { runner: ProcessRunner; seen: RunProcessRequest[] } {
		const seen: RunProcessRequest[] = [];
		return {
			seen,
			runner: (request) => {
				seen.push(request);
				if (writesResult) {
					writeFileSync(files.result, '{}');
				}
				const result = { code, stdout: '', stderr: 'first\nlast words\n' };
				return {
					completed:
						code === 0
							? Promise.resolve(result)
							: Promise.reject(new ProcessError('failed', 'failed', result)),
					cancel: () => undefined
				};
			}
		};
	}

	test('the arguments, with the base always named', () => {
		assert.deepStrictEqual(packetArgs(TARGET, files, { maxDiffBytes: 50_000 }), [
			'--repo', '/wt', '--base', 'main', '--head', 'WORKTREE', '--max-diff-bytes', '50000',
			'--out', files.packet, '--meta', files.meta
		]);
		const plain = [
			'--input', files.reply, '--meta', files.meta, '--repo', '/wt',
			'--fail-on', 'high', '--min-confidence', 'medium', '--json', files.result
		];
		assert.deepStrictEqual(gateArgs(TARGET, files, undefined), plain);
		assert.deepStrictEqual(gateArgs(TARGET, files, undefined, 'ask'), [
			...plain, '--check-packet', files.check, '--packet', files.packet
		]);
		assert.deepStrictEqual(gateArgs(TARGET, files, undefined, 'answer'), [
			...plain, '--verdicts', files.verdicts
		]);
	});

	test('every exit code of the builder', async () => {
		const build = async (code: number) =>
			buildPacket({ runner: exits(code).runner, skillFolder: '/skill' }, TARGET, files, undefined, signal);
		assert.deepStrictEqual(await build(0), { kind: 'packet' });
		assert.deepStrictEqual(await build(10), { kind: 'nothing' });
		for (const code of [1, 2, 77]) {
			assert.deepStrictEqual(await build(code), { kind: 'failed', message: 'last words' });
		}
	});

	test('every exit code of the gate, and one it does not know is never a pass', async () => {
		const gate = async (code: number, second?: 'ask' | 'answer', writes = true) =>
			(await runGate({ runner: exits(code, writes).runner, skillFolder: '/skill' }, TARGET, files, undefined, signal, second)).kind;
		assert.strictEqual(await gate(0), 'passed');
		assert.strictEqual(await gate(1), 'blocked');
		assert.strictEqual(await gate(2), 'not-completed');
		assert.strictEqual(await gate(2, undefined, false), 'not-completed');
		assert.strictEqual(await gate(3, 'ask'), 'check');
		assert.strictEqual(await gate(3), 'failed');
		assert.strictEqual(await gate(3, 'answer'), 'failed');
		assert.strictEqual(await gate(4), 'partial');
		assert.strictEqual(await gate(5), 'failed');
		// A crash is exit 1 too, and a gate that decided always wrote its result.
		assert.strictEqual(await gate(1, undefined, false), 'failed');
		assert.strictEqual(await gate(0, undefined, false), 'failed');
	});

	test('the editor’s own runtime first, then node from the PATH', async () => {
		const seen: RunProcessRequest[] = [];
		const runner: ProcessRunner = (request) => {
			seen.push(request);
			return {
				completed: Promise.reject(new ProcessError('not-installed', `no ${request.executable}`)),
				cancel: () => undefined
			};
		};
		const result = await buildPacket({ runner, skillFolder: '/skill' }, TARGET, files, undefined, signal);
		assert.deepStrictEqual(seen.map((request) => request.executable), [process.execPath, 'node']);
		assert.strictEqual(seen[0].env?.ELECTRON_RUN_AS_NODE, '1');
		assert.strictEqual(seen[0].cwd, '/wt');
		assert.deepStrictEqual(result, { kind: 'failed', message: 'no node' });
	});

	test('the ignore list is added after settings the user already hands git this way', () => {
		const before = process.env.GIT_CONFIG_COUNT;
		try {
			delete process.env.GIT_CONFIG_COUNT;
			assert.deepStrictEqual(excludesEnvironment(files), {
				GIT_CONFIG_COUNT: '1',
				GIT_CONFIG_KEY_0: 'core.excludesFile',
				GIT_CONFIG_VALUE_0: files.excludes
			});
			process.env.GIT_CONFIG_COUNT = '2';
			assert.deepStrictEqual(excludesEnvironment(files), {
				GIT_CONFIG_COUNT: '3',
				GIT_CONFIG_KEY_2: 'core.excludesFile',
				GIT_CONFIG_VALUE_2: files.excludes
			});
		} finally {
			if (before === undefined) {
				delete process.env.GIT_CONFIG_COUNT;
			} else {
				process.env.GIT_CONFIG_COUNT = before;
			}
		}
	});
});
