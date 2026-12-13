import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { AgentStore } from '../ai/agentStore';

// The extension's own folder: `templates/` is read from here, exactly as a
// packaged extension reads it.
const EXTENSION = vscode.Uri.file(path.resolve(__dirname, '..', '..'));

const DESIGN_SKILLS = [
	'design-entity-relationship-diagram',
	'design-low-level-design',
	'design-sequence-diagram',
	'design-ui-design'
];

/**
 * A workspace as BFAST 0.1 left it: Business Analyst and Product Owner seeded
 * before any design style shipped, QA Lead deleted on purpose, and an analyst
 * who rewrote one skill by hand.
 */
function legacyWorkspace(): string {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bfast-builtins-'));
	const agents = path.join(root, '.bfast', 'agents');
	const role = (slug: string, skills: string[]) => {
		fs.mkdirSync(path.join(agents, slug), { recursive: true });
		fs.copyFileSync(path.join(EXTENSION.fsPath, 'templates', 'agents', `${slug}.md`), path.join(agents, `${slug}.md`));
		for (const skill of skills) {
			fs.cpSync(path.join(EXTENSION.fsPath, 'templates', 'skills', skill), path.join(agents, slug, skill), {
				recursive: true
			});
		}
	};
	role('business-analyst', ['write-epic', 'write-story', 'write-acceptance-criterion', 'break-down-epic', 'break-down-story']);
	role('product-owner', ['write-epic', 'write-story', 'break-down-epic', 'break-down-story']);
	role('solution-architect', ['write-epic', 'write-acceptance-criterion', 'break-down-epic']);
	role('test-engineer', ['write-test-case']);
	fs.writeFileSync(path.join(agents, 'business-analyst', 'write-epic', 'SKILL.md'), 'My own epic rules.\n');
	return root;
}

function store(root: string): AgentStore {
	const folder: vscode.WorkspaceFolder = { uri: vscode.Uri.file(root), name: 'legacy', index: 0 };
	return new AgentStore(() => folder, EXTENSION);
}

suite('BFAST missing built-in roles and skills', () => {
	const roots: string[] = [];
	suiteTeardown(() => {
		for (const root of roots) {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	test('a 0.1 workspace lacks the design skills of its epic and story roles, and the role it deleted', async () => {
		const root = legacyWorkspace();
		roots.push(root);
		const missing = await store(root).missingBuiltIns();

		const skills = (role: string) =>
			missing.flatMap((item) => (item.kind === 'skill' && item.role === role ? [item.skill] : [])).sort();
		// The criterion breakdown shipped after 0.1 too: the command offers it to
		// the roles that write criteria (the upgrade takes design skills only).
		assert.deepStrictEqual(skills('business-analyst'), ['break-down-acceptance-criterion', ...DESIGN_SKILLS]);
		assert.deepStrictEqual(skills('product-owner'), DESIGN_SKILLS);
		assert.deepStrictEqual(skills('solution-architect'), ['break-down-acceptance-criterion', ...DESIGN_SKILLS]);
		assert.deepStrictEqual(skills('test-engineer'), []);
		assert.deepStrictEqual(
			missing.filter((item) => item.kind === 'role').map((item) => item.role),
			['qa-lead']
		);
	});

	test('adding copies the shipped folders whole and overwrites nothing', async () => {
		const root = legacyWorkspace();
		roots.push(root);
		const agents = store(root);
		const agentsFolder = path.join(root, '.bfast', 'agents');
		// A folder already sitting where one skill would go — the user's, even
		// though it holds no SKILL.md the reader would accept.
		fs.mkdirSync(path.join(agentsFolder, 'product-owner', 'design-ui-design'));
		fs.writeFileSync(path.join(agentsFolder, 'product-owner', 'design-ui-design', 'notes.txt'), 'mine');

		const { added, skipped } = await agents.addBuiltIns(await agents.missingBuiltIns());

		assert.ok(added.includes('.bfast/agents/business-analyst/design-ui-design/'));
		assert.ok(added.includes('.bfast/agents/qa-lead.md'));
		assert.deepStrictEqual(skipped, ['.bfast/agents/product-owner/design-ui-design/']);
		assert.ok(
			fs.existsSync(path.join(agentsFolder, 'business-analyst', 'design-ui-design', 'resources', 'expected-output.md'))
		);
		assert.strictEqual(
			fs.readFileSync(path.join(agentsFolder, 'business-analyst', 'write-epic', 'SKILL.md'), 'utf8'),
			'My own epic rules.\n'
		);
		assert.deepStrictEqual(fs.readdirSync(path.join(agentsFolder, 'product-owner', 'design-ui-design')), ['notes.txt']);

		// The design skills now read as the roles' own.
		const analyst = (await agents.list()).find((agent) => agent.slug === 'business-analyst');
		assert.ok(analyst?.skills.some((skill) => skill.style === 'ui-design' && skill.path));
		// Only the folder that was taken is still "missing".
		assert.deepStrictEqual(
			(await agents.missingBuiltIns()).map((item) => (item.kind === 'skill' ? `${item.role}/${item.skill}` : item.role)),
			['product-owner/design-ui-design']
		);
	});
});
