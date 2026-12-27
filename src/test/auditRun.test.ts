import * as assert from 'assert';
import {
	auditPhase,
	auditStatus,
	checkedFindings,
	coverage,
	isFinished,
	parseAuditRecord,
	parseFindings,
	parseLedger,
	parseMetadata,
	parseReplays,
	QUIET_MS,
	type AuditFiles,
	type AuditRecord,
	type ReplayAnswer
} from '../audit/auditRun';
import {
	attackText,
	auditHeadline,
	auditRowText,
	byReplay,
	checkBefore,
	coverageText,
	overLimitText,
	type CutOff,
	replayText,
	severityText
} from '../audit/auditText';
import { fixPrompt, ticketDescription } from '../audit/auditPrompt';
import { confirmed, FINGERPRINT, metadata, needsValidation, rejected, unit } from './auditFixtures';

export const RECORD: AuditRecord = {
	label: 'app-service',
	scopes: [],
	skillId: 'cloudflare',
	mode: 'local-docker',
	profile: 'quick',
	maxAgents: 40,
	sandbox: true,
	followLinks: false,
	createdAt: '2026-12-22T09:41:07.000Z',
	handedOverAt: '2026-12-22T09:42:07.000Z',
	head: 'abcdef1234567890',
	dirty: false,
	agent: 'Claude Code',
	skill: 'c0ffee'
};

const NOTHING: AuditFiles = { hasReport: false, agents: 0 };
const OK = { ok: true } as const;

function done(findings: unknown[], extra: Partial<AuditFiles> = {}): AuditFiles {
	return {
		metadata: { status: 'complete' },
		units: parseLedger(JSON.stringify([unit('candidate'), unit('planned')])),
		ledgerCheck: OK,
		findings: parseFindings(JSON.stringify(findings)),
		findingsCheck: OK,
		hasReport: true,
		agents: 3,
		...extra
	};
}

suite('audit run', () => {
	test('where an audit is follows from its files', () => {
		const at = (files: Partial<AuditFiles>, record: Partial<AuditRecord> = {}, now = 0) =>
			auditStatus({ ...RECORD, ...record }, { ...NOTHING, ...files }, now);
		const running = { metadata: { status: 'in_progress' }, lastWrite: 1000 };

		assert.strictEqual(at({}, { handedOverAt: undefined }), 'preparing');
		assert.strictEqual(at({}), 'waiting');
		assert.strictEqual(at(running, {}, 1000 + QUIET_MS), 'running');
		assert.strictEqual(at(running, {}, 1001 + QUIET_MS), 'quiet');
		assert.strictEqual(at(running, { endedAt: 'x' }), 'ended');
		assert.strictEqual(at({ metadata: { status: 'incomplete' } }), 'incomplete');
		assert.strictEqual(at(done([])), 'complete');
	});

	test('done is not complete until both files passed their checks', () => {
		const bad = { ok: false, message: 'no' } as const;
		for (const files of [
			done([], { findingsCheck: bad }),
			done([], { ledgerCheck: bad }),
			done([], { findingsCheck: undefined }),
			done([], { ledgerCheck: undefined })
		]) {
			assert.strictEqual(auditStatus(RECORD, files, 0), 'unchecked');
			assert.strictEqual(isFinished('unchecked'), false, 'the agent can still fix it');
		}
	});

	test('the phase is an estimate from which files are there', () => {
		const units = (status: string) => parseLedger(JSON.stringify([unit(status)]));
		const phase = (files: Partial<AuditFiles>) => auditPhase({ ...NOTHING, ...files });
		const metadata = { status: 'in_progress' };
		assert.strictEqual(phase({}), 0);
		assert.strictEqual(phase({ metadata }), 1);
		assert.strictEqual(phase({ metadata, units: units('planned') }), 2);
		assert.strictEqual(phase({ metadata, units: units('covered') }), 3);
		assert.strictEqual(phase({ metadata, units: units('covered'), findings: [] }), 4);
		assert.strictEqual(phase({ metadata, findings: [], findingsCheck: OK }), 5);
		assert.strictEqual(phase({ metadata, hasReport: true }), 6);
	});

	test('no finding is drawn from a file that did not pass', () => {
		assert.strictEqual(checkedFindings(done([confirmed()])).length, 1);
		assert.deepStrictEqual(
			checkedFindings(done([confirmed()], { findingsCheck: { ok: false, message: '' } })),
			[]
		);
		assert.deepStrictEqual(checkedFindings(done([confirmed()], { findingsCheck: undefined })), []);
	});

	test('findings are read worst first, each verdict with its own fields', () => {
		const low = confirmed({ fingerprint: 'z:low', severity: { overall_severity: 'low' } });
		const [first, second, open, no] = parseFindings(
			JSON.stringify([low, confirmed(), needsValidation(), rejected(), { verdict: 'maybe', title: 'x' }, 7])
		)!;
		assert.strictEqual(first.fingerprint, FINGERPRINT);
		assert.strictEqual(first.severity, 'high');
		assert.strictEqual(first.steps.length, 3);
		assert.match(first.observed, /200/);
		assert.match(first.fix, /owner/);
		assert.strictEqual(second.severity, 'low');
		assert.deepStrictEqual(open.blockers, ['Whether a proxy limits it.']);
		assert.strictEqual(open.plan.length, 1);
		assert.match(no.reason, /401/);
	});

	test('an unproven finding has a guess at most, and it orders the list', () => {
		const plain = { ...needsValidation(), fingerprint: 'auth:no-guess' };
		const guesses = {
			'auth:rate-limit': 'medium',
			[FINGERPRINT]: 'low',
			'auth:empty-name': 'critical',
			'auth:no-guess': 'terrible'
		};
		const found = parseFindings(
			JSON.stringify([plain, needsValidation(), rejected(), confirmed()]),
			JSON.stringify(guesses)
		)!;
		assert.deepStrictEqual(
			found.map((entry) => [entry.fingerprint, entry.severity, entry.ifProven]),
			[
				[FINGERPRINT, 'high', undefined],
				['auth:rate-limit', undefined, 'medium'],
				['auth:no-guess', undefined, undefined],
				['auth:empty-name', undefined, undefined]
			]
		);
		for (const junk of ['', '{', '[]', '7', '{"auth:rate-limit":{}}']) {
			const [open] = parseFindings(JSON.stringify([needsValidation()]), junk)!;
			assert.strictEqual(open.ifProven, undefined, junk);
		}
	});

	test('a file that is junk, or half written, is never a crash', () => {
		for (const text of ['', '{', '[{"a":', 'null', '7', '"x"']) {
			assert.strictEqual(parseFindings(text), undefined);
			assert.strictEqual(parseLedger(text), undefined);
			assert.strictEqual(parseMetadata(text), undefined);
			assert.strictEqual(parseAuditRecord(text), undefined);
			assert.deepStrictEqual(parseReplays(text), []);
		}
		assert.deepStrictEqual(parseMetadata(metadata('incomplete', { incomplete_reason: 'budget' })), {
			status: 'incomplete',
			incompleteReason: 'budget'
		});
		assert.deepStrictEqual(parseAuditRecord(JSON.stringify(RECORD)), RECORD);
	});

	test('coverage leaves out what is out of scope, and counts what was given up on', () => {
		const units = parseLedger(
			JSON.stringify(
				['covered', 'candidate', 'planned', 'in_progress', 'deferred', 'blocked', 'out_of_scope'].map(
					(status) => unit(status)
				)
			)
		)!;
		assert.deepStrictEqual(coverage(units), { total: 6, done: 2, open: 1, planned: 1, missed: 2 });
	});
});

suite('audit words', () => {
	const run = (answer: ReplayAnswer, sameCode = true) => ({
		at: '2026-12-22T11:09:00.000Z',
		fingerprint: FINGERPRINT,
		answer,
		sameCode,
		head: 'abc',
		dirty: false
	});

	test('before an audit, only what an agent on this machine could harm is asked for', () => {
		assert.match(checkBefore('local-docker', 'Codex')!, /depends on this machine.*Codex asks you/);
		const unasked = checkBefore('local-docker', 'Codex', true)!;
		assert.match(unasked, /depends on this machine/);
		assert.ok(!unasked.includes('asks you'), 'nor is it claimed of one that is known not to');
		assert.strictEqual(checkBefore('isolated-vm', 'Claude Code'), undefined);
	});

	test('over the limit, it is said who can still stop the agent', () => {
		const over = (mode: AuditRecord['mode'], cutOff?: CutOff) =>
			overLimitText({ ...RECORD, mode, maxAgents: 40, agent: 'Claude Code' }, 43, cutOff);
		assert.strictEqual(over('local-docker').headline, '43 agents started, and the limit is 40');
		assert.match(over('local-docker').detail, /cannot stop Claude Code/);
		assert.match(over('isolated-vm').detail, /held back/);
		assert.match(over('isolated-vm', { done: true }).detail, /has cut it off/);
		const failed = over('isolated-vm', { done: false, why: 'Docker does not answer' }).detail;
		assert.match(failed, /could not cut it off.*still uses your API key.*Docker does not answer\./);
	});

	test('what could not be run, checked or replayed is never drawn as a pass', () => {
		for (const sameCode of [true, false]) {
			for (const answer of ['broke', 'no-attack', 'not-replayed'] as const) {
				assert.notStrictEqual(replayText(run(answer, sameCode)).tone, 'ok', answer);
			}
		}
		assert.notStrictEqual(replayText(undefined).tone, 'ok');
		const files = done([confirmed()], { findingsCheck: { ok: false, message: 'line 9 is not there' } });
		const { tone, detail } = auditHeadline(RECORD, files, 'unchecked', []);
		assert.strictEqual(tone, 'failed');
		assert.match(detail!, /line 9 is not there\./);
		assert.match(attackText('broke'), /broke/);
	});

	test('a guessed severity never reads like a proven one', () => {
		const [yes, open, no] = parseFindings(
			JSON.stringify([confirmed(), needsValidation(), rejected()]),
			JSON.stringify({ 'auth:rate-limit': 'high' })
		)!;
		assert.deepStrictEqual(severityText(yes), { level: 'high', guess: false, short: 'high', label: 'high' });
		assert.deepStrictEqual(severityText(open), {
			level: 'high',
			guess: true,
			short: 'high?',
			label: 'high if proven'
		});
		assert.strictEqual(severityText({ ...open, ifProven: undefined })!.label, 'unproven');
		assert.strictEqual(severityText(no), undefined);
	});

	test('an unproven finding is handed over, and written down, as one', () => {
		const [yes, open] = parseFindings(
			JSON.stringify([confirmed(), needsValidation()]),
			JSON.stringify({ 'auth:rate-limit': 'high' })
		)!;
		const check = fixPrompt(open, { record: RECORD });
		assert.match(check, /could not prove it/);
		assert.match(check, /Settle whether it is a defect before/);
		assert.match(check, /Send nothing to a deployed system/);
		assert.match(check, /Whether a proxy limits it\./);
		assert.match(check, /Ask the owner which proxy/);
		assert.doesNotMatch(check, /\*\*Reproduce\*\*/, 'there is no attack to run again');
		assert.match(fixPrompt(open, { record: RECORD, script: 'a/1.script' }), /\*\*Reproduce\*\*/);
		const fix = fixPrompt(yes, { record: RECORD });
		assert.doesNotMatch(fix, /could not prove|Settle whether/);
		assert.match(fix, /## The suggested fix/);

		const ticket = ticketDescription(open, RECORD);
		assert.match(ticket, /^\*\*Not proven yet\.\*\*/);
		assert.match(ticket, /## What stopped the proof\n\n- Whether a proxy limits it\./);
		assert.match(ticket, /severity \*\*high\*\* if it is proven/);
		assert.doesNotMatch(ticketDescription(yes, RECORD), /proven|What stopped/);
	});

	test('the same answer reads differently once the code has changed', () => {
		assert.deepStrictEqual(
			[run('shown'), run('shown', false), run('not-shown'), run('not-shown', false)].map(
				(entry) => replayText(entry).label
			),
			['Reproduced', 'Still shows', 'Did not reproduce', 'No longer shows']
		);
	});

	test('the headline counts, and never calls the code safe', () => {
		const files = done([confirmed(), needsValidation(), rejected()]);
		assert.strictEqual(
			auditHeadline(RECORD, files, 'complete', [run('shown')]).headline,
			'1 confirmed · 1 reproduced · 1 to validate'
		);
		assert.strictEqual(
			auditHeadline(RECORD, files, 'complete', [run('shown', false)]).headline,
			'1 confirmed · 1 to validate',
			'a run on later code is not the audit’s own replay'
		);
		const none = auditHeadline(RECORD, done([rejected()]), 'complete', []);
		assert.match(none.headline, /No findings/);
		assert.match(none.detail!, /does not prove/);
	});

	test('coverage says what was left out', () => {
		assert.match(coverageText(RECORD, done([])), /repository: 1 of 2 units, one pass/);
		assert.match(
			coverageText({ ...RECORD, scopes: ['src/api'] }, done([])),
			/src\/api only.*was not looked at/
		);
	});

	test('a finding that did not reproduce goes last', () => {
		const findings = [{ fingerprint: FINGERPRINT }, { fingerprint: 'b' }];
		assert.deepStrictEqual(
			byReplay(findings, [run('not-shown')]).map((entry) => entry.fingerprint),
			['b', FINGERPRINT]
		);
	});

	test('a row says what is going on', () => {
		const text = (files: AuditFiles, status: Parameters<typeof auditRowText>[2]) =>
			auditRowText(RECORD, files, status, [], []).text;
		assert.strictEqual(text(NOTHING, 'waiting'), 'press Enter in Claude Code');
		assert.strictEqual(text(done([]), 'running'), '1 of 2 units');
		assert.strictEqual(text(done([]), 'complete'), 'no findings');
		assert.strictEqual(text(NOTHING, 'unchecked'), 'could not be checked');
	});
});
