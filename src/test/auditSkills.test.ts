// The skills an audit can follow: each is a submodule and never a copy, and what
// the build wrote of it is what the setup screen shows.

import * as assert from 'assert';
import { execFileSync } from 'child_process';
import { existsSync, readdirSync, readFileSync } from 'fs';
import * as path from 'path';
import { parseAuditRecord } from '../audit/auditRun';
import {
	AUDIT_SKILL_IDS,
	AUDIT_SKILLS,
	DEFAULT_AUDIT_SKILL,
	isAuditSkill,
	parseSkillVersions,
	skillLink
} from '../audit/auditSkills';
import { EXTENSION_ROOT } from './auditScratch';

suite('BFAST audit skills', () => {
	const git = (...args: string[]) =>
		execFileSync('git', args, { cwd: EXTENSION_ROOT, encoding: 'utf8' }).trim();

	test('each is a git submodule from its own repository, and none of its code is in this one', () => {
		for (const id of AUDIT_SKILL_IDS) {
			const { module, folder, repository } = AUDIT_SKILLS[id];
			const url = git('config', '--file', '.gitmodules', `submodule.${module}.url`);
			assert.strictEqual(url, `${repository}.git`);
			assert.ok(existsSync(path.join(EXTENSION_ROOT, module, folder, 'SKILL.md')), id);
			assert.match(readFileSync(path.join(EXTENSION_ROOT, module, 'LICENSE'), 'utf8'), /MIT License/);
		}
		const modules = AUDIT_SKILL_IDS.map((id) => path.posix.basename(AUDIT_SKILLS[id].module));
		assert.deepStrictEqual(readdirSync(path.join(EXTENSION_ROOT, 'vendor')).sort(), modules.sort());
		// Mode 160000 is a pinned commit. Anything else would be a file of theirs.
		const tracked = git('ls-files', '--stage', '--', 'vendor').split('\n').filter(Boolean);
		assert.deepStrictEqual(tracked.filter((line) => !line.startsWith('160000 ')), []);
	});

	test('the build wrote which version each is', () => {
		const versions = parseSkillVersions(
			readFileSync(path.join(EXTENSION_ROOT, 'out', 'auditSkills.json'), 'utf8')
		);
		for (const id of AUDIT_SKILL_IDS) {
			const { module, repository } = AUDIT_SKILLS[id];
			const { commit, date } = versions[id];
			assert.strictEqual(commit, git('-C', module, 'rev-parse', 'HEAD'));
			assert.ok(!Number.isNaN(Date.parse(date)), date);
			assert.deepStrictEqual(skillLink(id, commit), {
				url: `${repository}/tree/${commit}`,
				version: commit.slice(0, 7)
			});
		}
	});

	test('a version that cannot be read is none, and links the repository', () => {
		for (const text of ['', 'null', '[]', '{"vendor/security-audit-skill":{"commit":7}}']) {
			assert.deepStrictEqual(parseSkillVersions(text).cloudflare, { commit: '', date: '' }, text);
		}
		const commit = 'ff8913ca900023b4b50b7d0db54fb9c321d7d29f';
		for (const claimed of ['', 'main', `${commit}/../../evil`, `${commit}\n`]) {
			assert.deepStrictEqual(
				skillLink('cloudflare', claimed),
				{ url: AUDIT_SKILLS.cloudflare.repository },
				JSON.stringify(claimed)
			);
		}
	});

	test('an audit from before there was a choice followed the one there was', () => {
		const record = { label: 'app', createdAt: '2026-12-24T00:00:00.000Z' };
		for (const skillId of [undefined, 'gone', 'toString']) {
			const read = parseAuditRecord(JSON.stringify({ ...record, skillId }));
			assert.strictEqual(read?.skillId, DEFAULT_AUDIT_SKILL);
		}
		assert.ok(!isAuditSkill('toString'));
	});
});
