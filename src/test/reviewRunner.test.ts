// The security review, start to finish, with the shipped scripts and a scripted
// agent: one test per row of the outcome table in docs/audit/review.md, and a
// Stop in each step.

import * as assert from 'assert';
import { existsSync, readdirSync, readFileSync } from 'fs';
import * as path from 'path';
import { AiError } from '../ai/aiProvider';
import { previewReview, REVIEW_SYSTEM_PROMPT, runReview, type ReviewProgress, type ReviewRunDeps } from '../audit/reviewRunner';
import { ReviewStore } from '../audit/reviewStore';
import { runProcess, type ProcessRunner } from '../platform/runProcess';
import { sharedLimiter, type SharedLimiter } from '../platform/semaphore';
import type { AiSettings } from '../settings/aiSettings';
import type { CloudflareAuditSettings } from '../settings/auditSettings';
import { checkId, DEFECT, reply, scratchRepository, SKILL, type Scratch } from './auditScratch';
import { FakeAiProvider, type FakeAiOptions } from './fakeAiProvider';

const CLEAN = '{"findings": []}';

interface Harness {
	deps: ReviewRunDeps;
	ai: FakeAiProvider;
	notes: { id: string; action: string; comment: string }[];
	progress: ReviewProgress[];
	steps(): string[];
}

suite('BFAST security review runner', () => {
	let scratch: Scratch;
	setup(() => {
		scratch = scratchRepository();
		scratch.write(scratch.worktree, 'src/quiz.js', DEFECT);
	});
	teardown(() => scratch.dispose());

	function harness(
		options: FakeAiOptions = {},
		settings: { cloudflare?: CloudflareAuditSettings; ai?: AiSettings } = {},
		extra: Partial<ReviewRunDeps> = {}
	): Harness {
		const ai = new FakeAiProvider(options);
		const notes: Harness['notes'] = [];
		const progress: ReviewProgress[] = [];
		const deps: ReviewRunDeps = {
			provider: ai,
			slots: sharedLimiter(() => 1),
			runner: runProcess,
			store: {
				recordNote: (id, action, comment) => {
					notes.push({ id, action, comment });
					return Promise.resolve({} as never);
				}
			},
			reviews: new ReviewStore(() => scratch.repo),
			skillFolder: SKILL,
			skillCommit: 'abc',
			settings: () => ({ trackerFolder: '.tracker', ...settings }),
			workspaceRoot: () => scratch.repo,
			sourceRepository: () => scratch.repo,
			resolveEnvironment: async (id) =>
				id === 'ST-1' ? { worktreePath: scratch.worktree, baseRef: 'main' } : undefined,
			onProgress: (event) => progress.push(event),
			...extra
		};
		return {
			deps,
			ai,
			notes,
			progress,
			steps: () => progress.flatMap((event) => (event.kind === 'step' ? [event.step] : []))
		};
	}

	const go = (h: Harness, ticketId: string | undefined = 'ST-1') =>
		runReview(h.deps, ticketId, new AbortController().signal);
	const folders = (target = 'ST-1'): string[] => {
		const folder = path.join(scratch.repo, '.bfast', 'security', target);
		return existsSync(folder) ? readdirSync(folder) : [];
	};

	test('blocked: the finding is reported, kept and counted on the ticket', async () => {
		const h = harness({
			answer: reply(),
			meta: { model: 'opus', turns: 14, costUsd: 0.41 }
		});
		const result = await go(h);

		assert.strictEqual(result.outcome, 'blocked', result.message);
		assert.strictEqual(result.report?.findings[0].blocking, true);
		assert.deepStrictEqual(h.steps(), ['building', 'waiting', 'reviewing', 'deciding']);

		const [stored] = await h.deps.reviews.list('ST-1');
		assert.strictEqual(stored.outcome, 'blocked');
		assert.strictEqual(stored.base, 'main');
		assert.strictEqual(stored.baseRule, 'environment');
		assert.strictEqual(stored.dirty, true);
		assert.strictEqual(stored.skill, 'abc');
		assert.strictEqual(readFileSync(path.join(stored.folder, 'reply.txt'), 'utf8'), reply());
		assert.strictEqual((await h.deps.reviews.report(stored)).findings.length, 1);

		assert.strictEqual(h.notes.length, 1);
		assert.strictEqual(h.notes[0].action, 'security-reviewed');
		const { comment } = h.notes[0];
		assert.ok(comment.startsWith('Security review: **1 blocking finding** — 1 high.'), comment);
		assert.ok(comment.includes(`\`${stored.head.slice(0, 7)}\` and uncommitted changes against \`main\``));
		assert.ok(comment.includes('Fake assistant, opus, 14 turns, $0.410'));
	});

	// `history.md` is committed: this is the line between "a review ran" and
	// publishing an unfixed hole.
	test('the history entry names no finding, no file and no category', async () => {
		const h = harness({ answer: reply() });
		await go(h);
		const { comment } = h.notes[0];
		for (const secret of ['SQL', 'quiz', 'src/', 'injection', 'query', 'parameter']) {
			assert.ok(!comment.toLowerCase().includes(secret.toLowerCase()), `${secret} in: ${comment}`);
		}
	});

	test('the agent gets the packet whole, read-only tools and a prompt of its own', async () => {
		const h = harness(
			{ answer: CLEAN },
			{ ai: { model: 'sonnet', effort: 'high', maxTurns: 2 }, cloudflare: { model: 'opus' } }
		);
		await go(h);
		const [request] = h.ai.requests;
		const [stored] = await h.deps.reviews.list('ST-1');
		assert.strictEqual(request.prompt, readFileSync(path.join(stored.folder, 'packet.md'), 'utf8'));
		assert.strictEqual(request.workingDirectory, scratch.worktree);
		assert.deepStrictEqual(request.tools, ['Read', 'Glob', 'Grep']);
		assert.strictEqual(request.systemPrompt, REVIEW_SYSTEM_PROMPT);
		assert.strictEqual(request.model, 'opus');
		assert.strictEqual(request.effort, 'high');
		// The packet's budget, not the setting that is sized for a ticket.
		assert.ok((request.maxTurns ?? 0) > 10);
		for (const absent of ['ticket', 'edits', 'additionalDirectories', 'resumeSessionId'] as const) {
			assert.strictEqual(request[absent], undefined, absent);
		}
	});

	test('passed: nothing blocks, and the history says so', async () => {
		const h = harness({ answer: CLEAN });
		const result = await go(h);
		assert.strictEqual(result.outcome, 'passed', result.message);
		assert.ok(h.notes[0].comment.startsWith('Security review: **no findings**.'));
	});

	test('incomplete: application code that did not fit', async () => {
		scratch.write(scratch.worktree, 'src/big.js', lines(2000));
		const h = harness({ answer: CLEAN }, { cloudflare: { maxDiffBytes: 20_000 } });
		const result = await go(h);
		assert.strictEqual(result.outcome, 'incomplete', result.message);
		assert.strictEqual(result.record?.missing[0].path, 'src/big.js');
		assert.ok(h.notes[0].comment.includes('incomplete'));
		assert.ok(!h.notes[0].comment.includes('big.js'));
	});

	test('passed: only BFAST’s own committed files did not fit', async () => {
		// Fits first, by name order: what is cut is the tracker's page.
		scratch.write(scratch.worktree, '.tracker/EP-1-Auth/UI-1-Page.html', lines(2000));
		scratch.git(scratch.worktree, 'add', '-Af', '.');
		scratch.git(scratch.worktree, 'commit', '--quiet', '-m', 'page');
		const h = harness({ answer: CLEAN }, { cloudflare: { maxDiffBytes: 20_000 } });
		const result = await go(h);
		const meta = JSON.parse(
			readFileSync(path.join(scratch.repo, '.bfast/security/ST-1', folders()[0], 'meta.json'), 'utf8')
		);
		assert.strictEqual(meta.coverage.complete, false, 'the case needs a packet that was cut');
		assert.strictEqual(result.outcome, 'passed', result.message);
		assert.deepStrictEqual(result.record?.missing, []);
	});

	test('nothing: an unchanged branch asks no agent and leaves nothing behind', async () => {
		scratch.git(scratch.worktree, 'clean', '-fdq');
		const h = harness();
		const result = await go(h);
		assert.strictEqual(result.outcome, 'nothing');
		assert.strictEqual(h.ai.requests.length, 0);
		assert.deepStrictEqual(folders(), []);
		assert.strictEqual(h.notes.length, 0);
	});

	test('the preview says what a run would read, asks no agent and leaves nothing behind', async () => {
		const h = harness();
		const preview = (id?: string) => previewReview(h.deps, id, new AbortController().signal);
		assert.deepStrictEqual(await preview('ST-1'), {
			branch: 'story/ST-1',
			files: 1,
			base: 'main',
			baseRule: 'environment',
			missing: []
		});
		// The workspace itself has nothing uncommitted.
		assert.strictEqual((await preview()).files, 0);
		await assert.rejects(preview('ST-7'), /no environment/);
		assert.strictEqual(h.ai.requests.length, 0);
		assert.ok(!existsSync(path.join(scratch.repo, '.bfast')));
	});

	test('not-completed: an unusable reply is kept to be read, and never a pass', async () => {
		for (const options of [
			{ answer: 'All good!' },
			{ failWith: new AiError('empty-result', 'The assistant answered nothing.') }
		]) {
			const h = harness(options);
			const result = await go(h);
			assert.strictEqual(result.outcome, 'not-completed');
			assert.strictEqual((await h.deps.reviews.list('ST-1'))[0].outcome, 'not-completed');
			assert.strictEqual(h.notes.length, 0);
		}
	});

	test('not-configured: no environment, no repository, no folder', async () => {
		const h = harness();
		const missing = await go(h, 'ST-9');
		assert.strictEqual(missing.outcome, 'not-configured');
		assert.ok(missing.message?.includes('ST-9 has no environment'));

		for (const root of [undefined, scratch.root]) {
			const other = harness({}, {}, { workspaceRoot: () => root, sourceRepository: () => root });
			assert.strictEqual(
				(await runReview(other.deps, undefined, new AbortController().signal)).outcome,
				'not-configured'
			);
		}
	});

	test('script-failed: the scripts cannot run', async () => {
		const h = harness({}, {}, { skillFolder: scratch.root });
		const result = await go(h);
		assert.strictEqual(result.outcome, 'script-failed');
		assert.ok(result.message);
		assert.strictEqual(h.ai.requests.length, 0);
		assert.deepStrictEqual(folders(), []);
	});

	test('agent-failed: a missing assistant is found before anything runs', async () => {
		const h = harness({ availability: { ok: false, message: 'Install claude.' } });
		const missing = await go(h);
		assert.strictEqual(missing.outcome, 'agent-failed');
		assert.strictEqual(missing.message, 'Install claude.');
		assert.deepStrictEqual(h.steps(), []);

		const failed = await go(harness({ failWith: new AiError('provider-error', 'Rate limited.') }));
		assert.strictEqual(failed.outcome, 'agent-failed');
		assert.strictEqual(failed.message, 'Rate limited.');
		assert.deepStrictEqual(folders(), []);
	});

	test('timeout: the agent went quiet', async () => {
		const h = harness({ failWith: new AiError('timeout', 'Silent for 120 seconds.') });
		const result = await go(h);
		assert.strictEqual(result.outcome, 'timeout');
		assert.strictEqual(h.notes.length, 0);
	});

	test('a ticket that cannot be written keeps the verdict and says why', async () => {
		const h = harness({ answer: CLEAN }, {}, {
			store: { recordNote: () => Promise.reject(new Error('the ticket is gone')) }
		});
		const result = await go(h);
		assert.strictEqual(result.outcome, 'passed');
		assert.strictEqual(result.recordError, 'the ticket is gone');
	});

	suite('the second check', () => {
		const on = { cloudflare: { failOn: 'medium', secondCheck: true } } as const;
		const unsure = reply({ confidence: 'medium' });

		test('a refuted finding stops blocking, and both runs are paid for', async () => {
			// The id is the gate's to make, so the checker answers from its prompt.
			const h = harness({
				answers: [unsure],
				hangAt: [1],
				metas: [{ model: 'opus', turns: 10, costUsd: 0.3 }]
			}, on);
			const running = go(h);
			await until(() => h.ai.requests.length === 2);
			const id = checkId(h.ai.requests[1].prompt);
			h.ai.pending?.resolveNow(
				JSON.stringify({ verdicts: [{ id, verdict: 'refuted', reason: 'Validated upstream.' }] }),
				{ model: 'opus', turns: 5, costUsd: 0.1 }
			);
			const result = await running;
			assert.strictEqual(result.outcome, 'passed', result.message);
			assert.strictEqual(result.report?.findings[0].check?.verdict, 'refuted');
			assert.strictEqual(h.ai.requests[1].resumeSessionId, undefined);
			assert.ok(h.notes[0].comment.includes('15 turns, $0.400'), h.notes[0].comment);
			assert.ok(h.steps().includes('checking'));
		});

		test('a checker that fails leaves every finding blocking', async () => {
			const h = harness(
				{ answers: [unsure], failWith: new AiError('timeout', 'Silent.'), failAt: [1] },
				on
			);
			const result = await go(h);
			assert.strictEqual(result.outcome, 'blocked', result.message);
			assert.ok(result.report?.secondCheckError);
		});

		test('it does not run at `high`, whatever the switch says', async () => {
			const h = harness({ answer: unsure }, { cloudflare: { secondCheck: true } });
			assert.strictEqual((await go(h)).outcome, 'blocked');
			assert.strictEqual(h.ai.requests.length, 1);
		});
	});

	suite('Stop', () => {
		async function stopWhen(h: Harness, reached: () => boolean) {
			const stop = new AbortController();
			const running = runReview(h.deps, 'ST-1', stop.signal);
			await until(reached);
			stop.abort();
			const result = await running;
			assert.strictEqual(result.outcome, 'cancelled', result.message);
			assert.deepStrictEqual(folders(), []);
			assert.strictEqual(h.notes.length, 0);
		}

		test('while the packet is built', async () => {
			let building = false;
			const h = harness({}, {}, {
				runner: ((request) => {
					building ||= request.args.some((arg) => arg.endsWith('build-packet.cjs'));
					return runProcess(request);
				}) satisfies ProcessRunner
			});
			await stopWhen(h, () => building);
			assert.strictEqual(h.ai.requests.length, 0);
		});

		test('while it waits for a slot', async () => {
			const slots: SharedLimiter = sharedLimiter(() => 1);
			const release = await slots.acquire({});
			const h = harness({}, {}, { slots });
			await stopWhen(h, () => h.steps().includes('waiting'));
			assert.strictEqual(h.ai.requests.length, 0);
			release();
		});

		test('while the agent reads', async () => {
			const h = harness({ hang: true });
			await stopWhen(h, () => h.ai.requests.length === 1);
			assert.strictEqual(h.ai.running.length, 0);
		});

		test('while the second check runs', async () => {
			const h = harness(
				{ answers: [reply({ confidence: 'medium' })], hangFrom: 1 },
				{ cloudflare: { failOn: 'medium', secondCheck: true } }
			);
			await stopWhen(h, () => h.ai.requests.length === 2);
		});

		test('before it began', async () => {
			const h = harness();
			const stop = new AbortController();
			stop.abort();
			assert.strictEqual((await runReview(h.deps, 'ST-1', stop.signal)).outcome, 'cancelled');
		});
	});

	suite('what is reviewed', () => {
		test('the base: marker, then the setting, then the branch checked out', async () => {
			scratch.git(scratch.repo, 'branch', 'develop');
			const base = async (marker: string | undefined, setting: string | undefined) => {
				const h = harness(
					{ answer: CLEAN },
					setting ? { cloudflare: { baseRef: setting } } : {},
					{
						resolveEnvironment: async () => ({
							worktreePath: scratch.worktree,
							...(marker ? { baseRef: marker } : {})
						})
					}
				);
				const { target } = await go(h);
				return `${target?.base} ${target?.baseRule}`;
			};
			assert.strictEqual(await base('main', 'develop'), 'main environment');
			// Deleted since: skipped, not fatal.
			assert.strictEqual(await base('gone', 'develop'), 'develop settings');
			assert.strictEqual(await base(undefined, undefined), 'main checked-out');
			// It would be an option, not a ref.
			assert.strictEqual(await base('--output=x', undefined), 'main checked-out');
		});

		test('the workspace: against its remote, or its own last commit', async () => {
			scratch.write(scratch.repo, 'src/quiz.js', DEFECT);
			const h = harness({ answer: CLEAN });
			const alone = await runReview(h.deps, undefined, new AbortController().signal);
			assert.strictEqual(alone.outcome, 'passed', alone.message);
			assert.strictEqual(alone.target?.baseRule, 'uncommitted');
			assert.strictEqual(h.notes.length, 0, 'there is no ticket to write on');
			assert.strictEqual(folders('workspace').length, 1);

			scratch.git(scratch.repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
			const remote = await runReview(h.deps, undefined, new AbortController().signal);
			assert.strictEqual(remote.target?.base, 'origin/main');
		});

		test('a workspace that is a folder of its repository', async () => {
			const folder = path.join(scratch.repo, 'packages', 'app');
			scratch.write(folder, 'src/quiz.js', DEFECT);
			scratch.write(folder, '.tracker/EP-1-Auth/metadata.yaml', 'id: EP-1\n');
			const h = harness({ answer: CLEAN }, {}, {
				workspaceRoot: () => folder,
				sourceRepository: () => folder
			});
			const result = await runReview(h.deps, undefined, new AbortController().signal);
			assert.strictEqual(result.outcome, 'passed', result.message);
			assert.strictEqual(result.target?.checkout, scratch.repo);
			assert.ok(!h.ai.requests[0].prompt.includes('metadata.yaml'));
			assert.ok(h.ai.requests[0].prompt.includes('packages/app/src/quiz.js'));
		});
	});
});

function lines(n: number): string {
	return Array.from({ length: n }, (_, index) => `exports.v${index} = ${index};`).join('\n');
}

async function until(condition: () => boolean): Promise<void> {
	for (let tick = 0; tick < 1000 && !condition(); tick++) {
		await new Promise((resolve) => setTimeout(resolve, 5));
	}
	assert.ok(condition(), 'the condition never held');
}
