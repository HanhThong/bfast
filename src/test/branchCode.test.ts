// Another branch's code for an audit, with real git in a scratch repository.

import * as assert from 'assert';
import { chmodSync, existsSync, readdirSync, readFileSync, rmSync } from 'fs';
import * as path from 'path';
import { runProcess } from '../platform/runProcess';
import { branchName, isBranchRef, resolveAuditTarget } from '../audit/auditTarget';
import { BranchCode, listBranches, uncommittedElsewhere } from '../audit/branchCode';
import { scratchRepository, type Scratch } from './auditScratch';

suite('the code of another branch', function () {
	this.timeout(20_000);
	let scratch: Scratch;
	let code: BranchCode;
	let home: string;
	const git = (...args: string[]): string => scratch.git(scratch.repo, ...args).trim();

	setup(() => {
		scratch = scratchRepository();
		home = path.join(scratch.root, 'worktrees', 'audit');
		git('switch', '--quiet', '-c', 'feat/login');
		scratch.write(scratch.repo, 'src/login.js', 'login\n');
		git('add', '-A');
		git('commit', '--quiet', '-m', 'login');
		git('switch', '--quiet', 'main');
		code = new BranchCode({
			runner: runProcess,
			root: () => scratch.repo,
			worktrees: () => path.join(scratch.root, 'worktrees')
		});
	});
	teardown(() => scratch.dispose());

	test('its last commit is checked out outside the workspace, and nothing here moves', async () => {
		scratch.write(scratch.repo, 'src/app.js', 'work in progress\n');
		const target = await resolveAuditTarget(runProcess, scratch.repo, '.tracker', {
			ref: 'refs/heads/feat/login',
			code: (commit) => code.ensure(commit)
		});
		assert.strictEqual(target.head, git('rev-parse', 'feat/login'));
		assert.deepStrictEqual(
			[target.branch, target.dirty, target.repository, target.root],
			['feat/login', false, scratch.repo, scratch.repo]
		);
		assert.strictEqual(path.dirname(target.checkout), home);
		assert.strictEqual(readFileSync(path.join(target.checkout, 'src', 'login.js'), 'utf8'), 'login\n');
		assert.notStrictEqual(
			readFileSync(path.join(target.checkout, 'src', 'app.js'), 'utf8'),
			'work in progress\n',
			'what is not committed here is not that branch’s'
		);
		assert.strictEqual(git('branch', '--show-current'), 'main');
		assert.match(git('status', '--porcelain'), /src\/app\.js/);
		// It is on no branch, so the branch can still be checked out.
		git('stash');
		git('switch', '--quiet', 'feat/login');
	});

	test('the branch that is open here is the folder itself, whatever way it is asked for', async () => {
		scratch.write(scratch.repo, 'src/new.js', 'new\n');
		for (const ref of [undefined, 'refs/heads/main']) {
			const target = await resolveAuditTarget(runProcess, scratch.repo, '.tracker', {
				ref,
				code: () => assert.fail('no folder is needed')
			});
			assert.deepStrictEqual(
				[target.checkout, target.dirty, target.branch, target.ref],
				[scratch.repo, true, 'main', undefined]
			);
		}
	});

	test('a branch that is gone, or that is no branch, is refused in words', async () => {
		for (const ref of ['refs/heads/gone', '--upload-pack=x', 'HEAD', 'refs/tags/v1', 'refs/heads/a..b']) {
			await assert.rejects(
				resolveAuditTarget(runProcess, scratch.repo, '.tracker', { ref, code: (commit) => code.ensure(commit) }),
				/is not there any more/
			);
		}
		assert.ok(isBranchRef('refs/remotes/origin/dev') && !isBranchRef('-refs/heads/x'));
		assert.strictEqual(branchName('refs/remotes/origin/dev'), 'origin/dev');
	});

	test('the hooks of a branch are not run', async () => {
		// As husky does it: the hooks are files of the repository.
		git('switch', '--quiet', 'feat/login');
		scratch.write(scratch.repo, '.husky/post-checkout', '#!/bin/sh\ntouch hook-ran\n');
		chmodSync(path.join(scratch.repo, '.husky', 'post-checkout'), 0o755);
		git('add', '-A');
		git('commit', '--quiet', '-m', 'hook');
		git('config', 'core.hooksPath', '.husky');
		git('switch', '--quiet', 'main');
		const folder = await code.ensure(git('rev-parse', 'feat/login'));
		assert.ok(existsSync(path.join(folder, '.husky', 'post-checkout')));
		assert.ok(!existsSync(path.join(folder, 'hook-ran')));
	});

	test('a folder is used again, made again when a run starts on a changed one, and found when it was cleaned away', async () => {
		const commit = git('rev-parse', 'feat/login');
		const folder = await code.ensure(commit);
		scratch.write(folder, 'src/login.js', 'changed\n');
		const text = (): string => readFileSync(path.join(folder, 'src', 'login.js'), 'utf8');
		assert.strictEqual(await code.ensure(commit), folder);
		assert.strictEqual(text(), 'changed\n', 'an agent may be reading it');
		await code.ensure(commit, { anew: true });
		assert.strictEqual(text(), 'login\n');

		// The system empties its temporary folder; git still has it on its list.
		rmSync(folder, { recursive: true });
		await code.ensure(commit);
		assert.strictEqual(text(), 'login\n');
	});

	test('two at once, and one that is stopped, leave whole folders only', async () => {
		const commit = git('rev-parse', 'feat/login');
		const stopped = new AbortController();
		const first = code.ensure(commit, { signal: stopped.signal });
		stopped.abort();
		const [one, two, three] = await Promise.allSettled([first, code.ensure(commit), code.ensure(commit)]);
		assert.strictEqual(one.status, 'rejected');
		assert.ok(two.status === 'fulfilled' && three.status === 'fulfilled' && two.value === three.value);
		assert.ok(existsSync(path.join(code.folder(commit), 'src', 'login.js')));
	});

	test('what nobody needs is removed, and another workspace’s stays', async () => {
		const login = await code.ensure(git('rev-parse', 'feat/login'));
		const first = await code.ensure(git('rev-parse', 'main'));
		const other = new BranchCode({
			runner: runProcess,
			root: () => scratch.worktree,
			worktrees: () => path.join(scratch.root, 'worktrees')
		});
		const theirs = await other.ensure(git('rev-parse', 'main'));
		assert.notStrictEqual(theirs, first);

		await code.tidy([git('rev-parse', 'feat/login')]);
		assert.deepStrictEqual([existsSync(login), existsSync(first), existsSync(theirs)], [true, false, true]);
		await code.tidy([]);
		assert.deepStrictEqual(readdirSync(home), [path.basename(theirs)]);
		assert.ok(!git('worktree', 'list').includes(path.basename(login)), 'git has forgotten it too');
		assert.ok(existsSync(path.join(scratch.worktree, 'src', 'app.js')), 'an environment is not touched');
	});

	test('the list holds each branch once, the last one worked on first', async () => {
		git('remote', 'add', 'origin', scratch.repo);
		git('update-ref', 'refs/remotes/origin/main', 'main');
		git('update-ref', 'refs/remotes/origin/dev', 'main');
		git('update-ref', 'refs/remotes/origin/feat/login', 'main');
		git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
		const branches = await listBranches(runProcess, scratch.repo);
		assert.deepStrictEqual(branches.map(({ name, remote }) => `${remote ? 'remote' : 'local'} ${name}`).sort(), [
			'local feat/login',
			'local main',
			'local story/ST-1',
			'remote origin/dev',
			// The local one has moved on, so these are two answers to one name.
			'remote origin/feat/login'
		]);
		assert.ok(branches.every(({ when }) => /ago$/.test(when)));
	});

	test('work in progress in an environment is said, since its last commit does not have it', async () => {
		const ask = (ref: string): Promise<string | undefined> => uncommittedElsewhere(runProcess, scratch.repo, ref);
		assert.strictEqual(await ask('refs/heads/story/ST-1'), undefined);
		scratch.write(scratch.worktree, 'src/app.js', 'half done\n');
		assert.strictEqual(await ask('refs/heads/story/ST-1'), scratch.worktree);
		assert.strictEqual(await ask('refs/heads/feat/login'), undefined, 'nobody has it open');
	});
});
