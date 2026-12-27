import * as assert from 'assert';
import * as vscode from 'vscode';
import { shortDate } from '../audit/auditSkills';
import { AuditTree, type AuditTreeNode } from '../audit/auditTree';
import { parseReviewReport, type ReviewOutcome } from '../audit/reviewReport';
import type { StoredReview } from '../audit/reviewStore';
import { ScanTreeProvider } from '../scan/scanTreeProvider';
import type { ScanServerStore } from '../scan/scanServerStore';
import type { AuditSession } from '../audit/auditSession';
import { parseAuditRecord, parseFindings } from '../audit/auditRun';
import { confirmed } from './auditFixtures';
import { reportedFinding } from './auditScratch';

function stored(outcome: ReviewOutcome, ticketId?: string): StoredReview {
	return {
		outcome,
		...(ticketId ? { ticketId } : {}),
		finishedAt: '2026-12-19T09:41:07.000Z',
		checkout: '/w',
		head: 'abc',
		dirty: false,
		base: 'main',
		baseRule: 'environment',
		missing: [],
		details: '',
		skill: '',
		runId: '2026-12-19T09-41-07.000Z',
		folder: '/f'
	};
}

suite('Security rows', () => {
	let kept: Record<string, StoredReview[]>;
	let audits: Awaited<ReturnType<AuditSession['rows']>> = [];
	let up: string[] = [];
	const tree = new AuditTree({
		reviews: {
			targets: async () => Object.keys(kept),
			list: async (target) => kept[target] ?? [],
			report: async (run) =>
				parseReviewReport(
					JSON.stringify({
						findings: (run as StoredReview).outcome === 'blocked' ? [reportedFinding({ blocking: true })] : []
					})
				)
		},
		audits: { rows: async () => audits, sandboxRuns: async () => up },
		skillDate: '2026-12-17T12:50:39.000Z'
	});
	setup(() => {
		kept = {
			workspace: [stored('passed')],
			'ST-1.10': [stored('incomplete', 'ST-1.10')],
			'ST-1.2_2': [stored('blocked', 'ST-1.2#2'), stored('passed', 'ST-1.2#2')],
			'ST-9': []
		};
	});

	const rows = async () =>
		(await tree.children({ kind: 'reviews' })) as Extract<AuditTreeNode, { kind: 'review' }>[];

	test('the last review of each target, tickets in id order and the workspace last', async () => {
		assert.deepStrictEqual(
			(await rows()).map((row) => [row.ticketId, row.text]),
			[
				['ST-1.2#2', '1 needs attention'],
				['ST-1.10', 'incomplete'],
				[undefined, 'passed']
			]
		);
	});

	test('an audit row says what its menu may do', async () => {
		const findings = parseFindings(JSON.stringify([confirmed()]));
		const ok = { ok: true } as const;
		const record = parseAuditRecord(
			JSON.stringify({ label: 'app', createdAt: '2026-12-22T09:41:07.000Z', handedOverAt: 'x', sandbox: true })
		)!;
		const row = (runId: string, files: object, of: object = {}) => ({
			run: { runId, record: { ...record, ...of } },
			files: { hasReport: false, agents: 0, ...files },
			attacks: [],
			replays: []
		});
		audits = [
			row('b', {}, { branch: 'feat/login', ref: 'refs/heads/feat/login' }),
			row('a', { metadata: { status: 'complete' }, ledgerCheck: ok, findings, findingsCheck: ok }, { branch: 'main' }),
			row('c', { metadata: { status: 'complete' }, findings, findingsCheck: { ok: false, message: '' } })
		];
		up = ['b', 'a'];
		const items = (await tree.children({ kind: 'audits' })).map((node) => tree.item(node));
		assert.deepStrictEqual(
			items.map((item) => item.contextValue),
			['auditRun:waiting:sandbox', 'auditRun:complete:confirmed:sandbox', 'auditRun:unchecked']
		);
		assert.match(String(items[0].description), /^feat\/login · /, 'another branch is named');
		assert.match(String(items[1].description), /^1 confirmed · 22 Dec$/);
		assert.strictEqual(items[1].command?.command, 'bfast.openSecurityAudit');
	});

	test('a row opens its review, and the root its settings', async () => {
		const [row] = await rows();
		const item = tree.item(row);
		assert.strictEqual(item.command?.command, 'bfast.openSecurityReview');
		assert.deepStrictEqual(item.command?.arguments, [row]);
		assert.strictEqual(item.contextValue, 'securityReview:blocked');

		const root = tree.item({ kind: 'audit' });
		assert.strictEqual(root.description, 'Experimental · 17 Dec 2026');
		assert.deepStrictEqual(root.command?.arguments, ['audit']);
		assert.strictEqual(shortDate(''), '');
	});

	test('the section shows it under the server, and a poll notices a new review', async () => {
		const section = new ScanTreeProvider({
			servers: { get: async () => ({ status: 'absent' }), runs: [] } as unknown as ScanServerStore,
			toolLabel: () => 'SonarQube',
			audit: () => tree
		});
		section.setConfigured(true);
		const roots = await section.getChildren();
		assert.deepStrictEqual(roots.map((node) => node.kind), ['server', 'audit']);
		const [reviews] = await section.getChildren(roots[1]);
		assert.strictEqual((await section.getChildren(reviews)).length, 3);
		assert.strictEqual(
			section.getTreeItem(reviews).collapsibleState,
			vscode.TreeItemCollapsibleState.Expanded
		);

		let fired = 0;
		section.onDidChangeTreeData(() => fired++);
		await section.poll();
		assert.strictEqual(fired, 0);
		kept['ST-9'] = [stored('passed', 'ST-9')];
		await section.poll();
		assert.strictEqual(fired, 1);
	});

	// The menus gate on what the rows say they are.
	test('the manifest’s menus name context values the rows have', () => {
		const manifest = vscode.extensions.all.find((one) => one.id.endsWith('.bfast'))?.packageJSON;
		const menus: { command: string; when: string }[] = manifest.contributes.menus['view/item/context'];
		const when = (command: string) =>
			menus.filter((menu) => menu.command === command).map((menu) => menu.when);
		assert.strictEqual(tree.item({ kind: 'reviews' }).contextValue, 'securityReviews');
		assert.ok(when('bfast.reviewWorkspaceChanges').every((text) => text.includes('== securityReviews')));
		assert.ok(when('bfast.openSecurityReview').every((text) => text.includes('/^securityReview:/')));
		assert.deepStrictEqual(when('bfast.runSecurityReview'), when('bfast.runScan'));
		assert.deepStrictEqual(
			when('bfast.deleteAudit'),
			when('bfast.openSecurityAudit').filter((text) => text.includes('bfast.scan')),
			'every audit has both'
		);
	});
});
