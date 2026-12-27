// The shipped security-audit scripts, run for real over a scratch repository:
// every exit code docs/audit/skill.md names, so an update of the pin that moves
// one fails here and not in a review.

import * as assert from 'assert';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import * as path from 'path';
import { buildPacket, runFiles, runGate, writeExcludes, type RunFiles, type ScriptDeps } from '../audit/auditScripts';
import { parsePacketMeta, parseReviewReport } from '../audit/reviewReport';
import type { ReviewTarget } from '../audit/reviewTarget';
import { runProcess } from '../platform/runProcess';
import type { CloudflareAuditSettings } from '../settings/auditSettings';
import { checkId, DEFECT, reply, reportedFinding, scratchRepository, SKILL, type Scratch } from './auditScratch';

suite('BFAST bundled security-audit skill', () => {
	let scratch: Scratch;
	let files: RunFiles;
	let target: ReviewTarget;
	const signal = new AbortController().signal;
	const deps: ScriptDeps = { runner: runProcess, skillFolder: SKILL };

	setup(() => {
		scratch = scratchRepository();
		const folder = path.join(scratch.root, 'run');
		mkdirSync(folder);
		files = runFiles(folder);
		target = {
			id: 'ST-1',
			checkout: scratch.worktree,
			repository: scratch.repo,
			ownFolders: ['.tracker/', '.bfast/'],
			base: 'main',
			baseRule: 'environment',
			head: scratch.git(scratch.worktree, 'rev-parse', 'HEAD').trim()
		};
	});
	teardown(() => scratch.dispose());

	const build = async (settings?: CloudflareAuditSettings) => {
		await writeExcludes(runProcess, target, files, signal);
		return buildPacket(deps, target, files, settings, signal);
	};
	const gate = (settings?: CloudflareAuditSettings, second?: 'ask' | 'answer') =>
		runGate(deps, target, files, settings, signal, second);

	test('a linked worktree’s uncommitted work is packed, and exit 10 is an unchanged one', async () => {
		assert.deepStrictEqual(await build(), { kind: 'nothing' });

		scratch.write(scratch.worktree, 'src/quiz.js', DEFECT);
		assert.deepStrictEqual(await build(), { kind: 'packet' });
		assert.ok(readFileSync(files.packet, 'utf8').includes('SELECT * FROM quiz'));
		const meta = parsePacketMeta(readFileSync(files.meta, 'utf8'));
		assert.strictEqual(meta.files, 1);
		assert.ok((meta.budget ?? 0) > 0);
		assert.deepStrictEqual(meta.missing, []);
	});

	test('BFAST’s untracked files stay out, and so does what the user ignores globally', async () => {
		scratch.write(scratch.worktree, 'src/quiz.js', DEFECT);
		scratch.write(scratch.worktree, '.bfast/environment.json', '{"ticketId":"ST-1"}');
		scratch.write(scratch.worktree, '.tracker/EP-1-Auth/metadata.yaml', 'id: EP-1\n');
		scratch.write(scratch.worktree, 'notes.scratch', 'mine alone');

		assert.deepStrictEqual(await build(), { kind: 'packet' });
		const listed = (JSON.parse(readFileSync(files.meta, 'utf8')).files as { path: string }[]).map(
			(file) => file.path
		);
		assert.deepStrictEqual(listed, ['src/quiz.js']);
	});

	test('a base that does not exist is a failure with the script’s own words', async () => {
		target = { ...target, base: 'no-such-branch' };
		const result = await build();
		assert.strictEqual(result.kind, 'failed');
		assert.ok(result.kind === 'failed' && result.message.includes('no-such-branch'), JSON.stringify(result));
	});

	test('the gate: 0 nothing blocks, 1 something does, 2 the reply is unusable', async () => {
		scratch.write(scratch.worktree, 'src/quiz.js', DEFECT);
		await build();

		writeFileSync(files.reply, '{"findings": []}');
		assert.deepStrictEqual(await gate(), { kind: 'passed' });

		// Prose and a fence around it are what a model periodically adds.
		writeFileSync(files.reply, `Here is the review.\n\n\`\`\`json\n${reply()}\n\`\`\`\n`);
		assert.deepStrictEqual(await gate(), { kind: 'blocked' });
		const [found] = parseReviewReport(readFileSync(files.result, 'utf8')).findings;
		assert.strictEqual(found.title, 'SQL injection in the quiz lookup');
		assert.strictEqual(found.location, 'ok');
		assert.strictEqual(found.missingControl, 'A parameterised query');
		assert.strictEqual(found.blocking, true);

		for (const unusable of ['', 'I found nothing wrong.', '{"findings": [']) {
			writeFileSync(files.reply, unusable);
			assert.strictEqual((await gate()).kind, 'not-completed', JSON.stringify(unusable));
			assert.ok(!existsSync(files.result), 'a stale result must not outlive an unusable reply');
		}
	});

	test('the gate: 3 asks for the second check, and only a verdict takes a block away', async () => {
		scratch.write(scratch.worktree, 'src/quiz.js', DEFECT);
		await build();
		const settings: CloudflareAuditSettings = { failOn: 'medium', secondCheck: true };

		// Certain: no checker is asked.
		writeFileSync(files.reply, reply());
		assert.deepStrictEqual(await gate(settings, 'ask'), { kind: 'blocked' });

		writeFileSync(files.reply, reply({ confidence: 'medium' }));
		assert.deepStrictEqual(await gate(settings, 'ask'), { kind: 'check' });
		const id = checkId(readFileSync(files.check, 'utf8'));

		// No verdicts file: the checker failed, so everything still blocks.
		assert.deepStrictEqual(await gate(settings, 'answer'), { kind: 'blocked' });
		assert.ok(parseReviewReport(readFileSync(files.result, 'utf8')).secondCheckError);

		writeFileSync(
			files.verdicts,
			JSON.stringify({ verdicts: [{ id, verdict: 'refuted', reason: 'The id is a number.' }] })
		);
		assert.deepStrictEqual(await gate(settings, 'answer'), { kind: 'passed' });
		const [refuted] = parseReviewReport(readFileSync(files.result, 'utf8')).findings;
		assert.strictEqual(refuted.check?.verdict, 'refuted');
		assert.strictEqual(refuted.check?.reason, 'The id is a number.');
	});

	test('the gate: 4 when lines did not fit, and meta.json says where', async () => {
		scratch.write(
			scratch.worktree,
			'src/big.js',
			Array.from({ length: 2000 }, (_, n) => `exports.v${n} = ${n};`).join('\n')
		);
		await build({ maxDiffBytes: 20_000 });
		writeFileSync(files.reply, '{"findings": []}');
		assert.deepStrictEqual(await gate(), { kind: 'partial' });
		const { missing } = parsePacketMeta(readFileSync(files.meta, 'utf8'));
		assert.strictEqual(missing.length, 1);
		assert.strictEqual(missing[0].path, 'src/big.js');
		assert.ok(missing[0].lines > 0);
	});

	test('a script that is not there is a failure, never a pass', async () => {
		rmSync(files.result, { force: true });
		writeFileSync(files.reply, '{"findings": []}');
		const gone = await runGate({ ...deps, skillFolder: scratch.root }, target, files, undefined, signal);
		// Node's own exit 1 for a missing module would read as "blocked".
		assert.strictEqual(gone.kind, 'failed');
	});

	test('a reported place outside the checkout is not `ok`', async () => {
		scratch.write(scratch.worktree, 'src/quiz.js', DEFECT);
		await build();
		writeFileSync(
			files.reply,
			JSON.stringify({ findings: [reportedFinding({ file: '../app/src/app.js', line: 1 })] })
		);
		await gate();
		const report = parseReviewReport(readFileSync(files.result, 'utf8'));
		assert.notStrictEqual([...report.findings, ...report.hidden][0].location, 'ok');
	});
});
