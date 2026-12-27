// Whether Claude Code asks before it runs a command, as its settings files say.

import * as assert from 'assert';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import * as path from 'path';
import { unaskedCommands, type PermissionSources } from '../audit/agentPermissions';

suite('whether the agent asks', () => {
	let scratch: string;
	setup(() => (scratch = mkdtempSync(path.join(tmpdir(), 'bfast-permissions-'))));
	teardown(() => rmSync(scratch, { recursive: true, force: true }));

	const write = (file: string, permissions: object): void => {
		const target = path.join(scratch, file);
		mkdirSync(path.dirname(target), { recursive: true });
		writeFileSync(target, JSON.stringify({ permissions }));
	};
	const user = (permissions: object): void => write('home/settings.json', permissions);
	const ask = (extra: Partial<PermissionSources> = {}): Promise<string[]> =>
		unaskedCommands({
			agent: 'claude-code-cli',
			root: path.join(scratch, 'app'),
			home: path.join(scratch, 'home'),
			managed: path.join(scratch, 'managed.json'),
			...extra
		});

	test('nothing set is auto mode, which does not ask', async () => {
		assert.match((await ask()).join(), /auto mode/);
		assert.match((await ask({ agent: 'claude-code' })).join(), /auto mode/);
	});

	test('manual mode asks, unless a rule lets every command through', async () => {
		user({ defaultMode: 'default', allow: ['Read', 'Bash(npm test)'] });
		assert.deepStrictEqual(await ask(), []);
		for (const rule of ['Bash', 'Bash(*)', 'Bash(:*)']) {
			user({ defaultMode: 'default', allow: [rule] });
			const [reason, ...others] = await ask();
			assert.ok(reason.includes(`\`${rule}\``) && reason.includes('every command'), reason);
			assert.deepStrictEqual(others, []);
		}
		user({ defaultMode: 'default', allow: ['Bash(docker:*)'] });
		assert.match((await ask()).join(), /docker/);
	});

	test('a rule to ask before every command goes above all of it', async () => {
		user({ defaultMode: 'bypassPermissions', allow: ['Bash'], ask: ['Bash'] });
		assert.deepStrictEqual(await ask(), []);
	});

	test('a project can make a terminal session ask, and cannot stop it from asking', async () => {
		user({ defaultMode: 'auto' });
		write('app/.claude/settings.json', { defaultMode: 'default' });
		assert.deepStrictEqual(await ask(), []);
		assert.match((await ask({ agent: 'claude-code' })).join(), /auto mode/, 'the extension does not read it');
		rmSync(path.join(scratch, 'home'), { recursive: true });
		write('app/.claude/settings.json', { defaultMode: 'bypassPermissions' });
		assert.deepStrictEqual(await ask(), []);
		write('app/.claude/settings.local.json', { allow: ['Bash'] });
		assert.match((await ask()).join(), /\.claude\/settings\.local\.json/);
	});

	test('the extension goes by VS Code’s settings first, and bypasses only when it may', async () => {
		user({ defaultMode: 'bypassPermissions' });
		assert.match((await ask()).join(), /bypass/);
		assert.deepStrictEqual(await ask({ agent: 'claude-code' }), []);
		assert.match((await ask({ agent: 'claude-code', extension: { allowBypass: true } })).join(), /bypass/);
		assert.deepStrictEqual(
			await ask({ agent: 'claude-code', extension: { allowBypass: true, initialMode: 'default' } }),
			[]
		);
	});

	test('a broken file says nothing, and another agent is not guessed at', async () => {
		user({ defaultMode: 'default' });
		mkdirSync(path.join(scratch, 'app', '.claude'), { recursive: true });
		writeFileSync(path.join(scratch, 'app', '.claude', 'settings.json'), '{ "permissions": [');
		assert.deepStrictEqual(await ask(), []);
		assert.deepStrictEqual(await ask({ agent: 'codex' }), []);
	});
});
