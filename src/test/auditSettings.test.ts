import * as assert from 'assert';
import {
	isRefName,
	normalizeAuditSettings,
	parseAuditSettings,
	runsSecondCheck,
	validateAuditSettings
} from '../settings/auditSettings';
import { normalizeSettings, parseSettings, validateSettings } from '../settings/bfastSettings';

suite('BFAST audit settings', () => {
	test('nothing usable leaves no block at all, defaults included', () => {
		for (const raw of [
			undefined, null, 'x', [], {}, { cloudflare: null }, { cloudflare: {} },
			{ cloudflare: { failOn: 'high', minConfidence: 'medium', secondCheck: false, maxDiffBytes: 160_000, profile: 'quick', maxAgents: 40, mode: 'local-docker', vmCpus: 4, vmMemory: 8, sandbox: 'docker', sandboxEnvFile: '' } },
			{ cloudflare: { baseRef: '--help', failOn: 'urgent', maxDiffBytes: 5, model: 'a b', effort: 'huge', profile: 'full', maxAgents: 6, mode: 'vm', vmCpus: 0, vmMemory: 3, sandbox: 'podman', sandboxEnvFile: '../.env' } }
		]) {
			assert.strictEqual(parseAuditSettings(raw), undefined, JSON.stringify(raw));
		}
		const untouched = { trackerFolder: '.tracker', userName: 'Alex' };
		assert.deepStrictEqual(normalizeSettings(parseSettings(untouched)), untouched);
	});

	test('every field survives a read and a write', () => {
		const audit = {
			cloudflare: {
				baseRef: 'origin/develop',
				failOn: 'medium',
				minConfidence: 'low',
				secondCheck: true,
				model: 'opus',
				effort: 'xhigh',
				maxDiffBytes: 200_000,
				profile: 'deep',
				maxAgents: 7,
				mode: 'isolated-vm',
				vmCpus: 8,
				vmMemory: 16,
				sandbox: 'none',
				sandboxEnvFile: 'config/.env.audit'
			}
		};
		assert.deepStrictEqual(normalizeAuditSettings(parseAuditSettings(audit)), audit);
		const settings = parseSettings({ trackerFolder: '.tracker', userName: 'Alex', audit });
		assert.deepStrictEqual(normalizeSettings(settings).audit, audit);
		assert.strictEqual(validateSettings(settings), undefined);
	});

	test('writing refuses what reading drops', () => {
		for (const cloudflare of [
			{ baseRef: 'a b' }, { failOn: 'urgent' }, { minConfidence: 'sure' },
			{ model: 'a b' }, { effort: 'huge' }, { maxDiffBytes: 19_999 }, { maxDiffBytes: 1_000_001 },
			{ profile: 'full' }, { maxAgents: 6 }, { maxAgents: 301 }, { maxAgents: 7.5 }, { sandbox: 'podman' },
			{ mode: 'vm' }, { vmCpus: 0 }, { vmCpus: 1.5 }, { vmMemory: 3 }, { vmMemory: 1000 },
			{ sandboxEnvFile: '/etc/passwd' }, { sandboxEnvFile: '../.env' }, { sandboxEnvFile: 'C:\\x' }
		]) {
			assert.ok(validateAuditSettings({ cloudflare } as never), JSON.stringify(cloudflare));
		}
		// An emptied field in a form is "not set".
		assert.strictEqual(validateAuditSettings({ cloudflare: { baseRef: '', model: ' ', sandboxEnvFile: ' ' } }), undefined);
	});

	test('a ref name can never be read as an option or a range', () => {
		for (const good of ['main', 'origin/main', 'story/ST-1.2', 'HEAD', 'release-1.0', 'v1.0']) {
			assert.ok(isRefName(good), good);
		}
		for (const bad of ['', '-x', '--output=x', 'a..b', 'a b', 'a\nb', 'a~1', 'a^', 'a:b', 'a\\b', undefined, 3]) {
			assert.ok(!isRefName(bad), String(bad));
		}
	});

	test('the second check only runs below `high`', () => {
		const on = (failOn?: string) => runsSecondCheck({ secondCheck: true, failOn } as never);
		assert.deepStrictEqual(
			[on('medium'), on('low'), on('high'), on('critical'), on('never'), on(undefined)],
			[true, true, false, false, false, false]
		);
		assert.strictEqual(runsSecondCheck({ failOn: 'low' }), false);
	});
});
