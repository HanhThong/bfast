import * as assert from 'assert';
import type { MissingBuiltIn } from '../ai/agent';
import { upgradeWorkspace, type WorkspaceUpgradeDeps } from '../ai/workspaceUpgrade';
import type { BfastSettings } from '../settings/bfastSettings';

const DESIGN: MissingBuiltIn = {
	kind: 'skill',
	role: 'business-analyst',
	roleName: 'Business Analyst',
	skill: 'design-ui-design',
	skillKind: 'design',
	label: 'Design ui design'
};
const WRITE: MissingBuiltIn = { ...DESIGN, skill: 'write-story', skillKind: 'write', label: 'Write story' };
const ROLE: MissingBuiltIn = { kind: 'role', role: 'qa-lead', roleName: 'QA Lead', skills: ['write-acceptance-criterion'] };

function fakes(settings: BfastSettings | undefined, missing: MissingBuiltIn[], failAdd = false) {
	const log: string[] = [];
	let file = settings;
	const deps: WorkspaceUpgradeDeps = {
		agents: {
			missingBuiltIns: async () => missing,
			addBuiltIns: async (items) => {
				log.push(`add ${items.map((item) => (item.kind === 'skill' ? item.skill : item.role)).join(',')}`);
				if (failAdd) {
					throw new Error('disk full');
				}
				return { added: items.map((item) => `.bfast/agents/${item.role}/x/`), skipped: [] };
			}
		},
		settings: {
			read: async () => file,
			setVersion: async (version) => {
				log.push(`write ${version}`);
				file = file && { ...file, version };
			}
		}
	};
	return { deps, log, file: () => file };
}

suite('BFAST workspace upgrade', () => {
	test('a 0.1.x workspace gets only the design skills of its roles, then 0.2.0', async () => {
		const { deps, log, file } = fakes({ trackerFolder: '.tracker', userName: 'Ada' }, [ROLE, WRITE, DESIGN]);
		const result = await upgradeWorkspace(deps);
		assert.deepStrictEqual(log, ['add design-ui-design', 'write 0.2.0']);
		assert.strictEqual(result?.from, '0.1.0');
		assert.strictEqual(result?.added.length, 1);
		assert.strictEqual(file()?.version, '0.2.0');
		assert.strictEqual(file()?.userName, 'Ada');
	});

	test('nothing missing still writes the version, so it is asked once', async () => {
		const { deps, log } = fakes({ version: '0.1.0', trackerFolder: '.tracker', userName: 'Ada' }, []);
		const result = await upgradeWorkspace(deps);
		assert.deepStrictEqual(log, ['write 0.2.0']);
		assert.deepStrictEqual(result?.added, []);
	});

	test('a current workspace, or one with no bfast.json, is not touched', async () => {
		for (const settings of [{ version: '0.2.0', trackerFolder: '.tracker', userName: 'Ada' }, undefined]) {
			const { deps, log } = fakes(settings, [DESIGN]);
			assert.strictEqual(await upgradeWorkspace(deps), undefined);
			assert.deepStrictEqual(log, []);
		}
	});

	test('a failed step leaves the version where it was, to be tried again', async () => {
		const { deps, log, file } = fakes({ trackerFolder: '.tracker', userName: 'Ada' }, [DESIGN], true);
		await assert.rejects(upgradeWorkspace(deps), /disk full/);
		assert.deepStrictEqual(log, ['add design-ui-design']);
		assert.strictEqual(file()?.version, undefined);
	});
});
