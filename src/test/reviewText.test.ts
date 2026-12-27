import * as assert from 'assert';
import { parseReviewReport, type ReviewOutcome } from '../audit/reviewReport';
import {
	baseRuleText,
	failOnText,
	isNowhere,
	outcomeText,
	rowText,
	type ReviewTone
} from '../audit/reviewText';
import { FAIL_ON_LEVELS } from '../settings/auditSettings';
import { reportedFinding } from './auditScratch';

const report = (...blocking: boolean[]) =>
	parseReviewReport(
		JSON.stringify({ findings: blocking.map((value) => reportedFinding({ blocking: value })) })
	);

suite('BFAST security review wording', () => {
	// One line per row of the outcome table in docs/audit/review.md.
	const ROWS: [ReviewOutcome, ReviewTone, string][] = [
		['passed', 'ok', 'No blocking findings'],
		['blocked', 'attention', '0 findings need attention'],
		['incomplete', 'attention', 'Incomplete'],
		['nothing', 'quiet', 'Nothing to review'],
		['not-completed', 'failed', 'The review did not complete'],
		['not-configured', 'failed', 'There is nothing to review here yet'],
		['script-failed', 'failed', 'A review script failed'],
		['agent-failed', 'failed', 'The AI assistant failed'],
		['timeout', 'failed', 'The AI assistant went silent'],
		['cancelled', 'quiet', 'Stopped']
	];
	for (const [outcome, tone, headline] of ROWS) {
		test(`${outcome}: ${headline}`, () => {
			const text = outcomeText(outcome, report(false));
			assert.strictEqual(text.tone, tone);
			assert.strictEqual(text.headline, headline);
			assert.ok(!/blocked/i.test(text.headline), 'the gate’s own word stops nobody, so it is not shown');
		});
	}

	test('only a pass is told as one', () => {
		assert.deepStrictEqual(
			ROWS.filter(([outcome]) => outcomeText(outcome, report()).tone === 'ok').map(([name]) => name),
			['passed']
		);
	});

	test('what needs attention is counted, and the rest is said to be there', () => {
		assert.deepStrictEqual(outcomeText('blocked', report(true, false, false)), {
			tone: 'attention',
			headline: '1 finding needs attention',
			detail: '2 more listed below.'
		});
		assert.strictEqual(outcomeText('passed', report()).headline, 'No findings');
		assert.strictEqual(rowText('blocked', report(true, true)), '2 need attention');
		assert.strictEqual(rowText('not-completed', report()), 'did not complete');
	});

	test('a place is only clickable when the gate did not refute it', () => {
		assert.ok(!isNowhere({ file: 'src/a.js', location: 'ok' }));
		assert.ok(!isNowhere({ file: 'vendor/a.js', location: 'dependency' }));
		assert.ok(isNowhere({ file: 'src/a.js', location: 'no-such-file' }));
		assert.ok(isNowhere({ file: 'src/a.js', location: 'line-out-of-range' }));
		assert.ok(isNowhere({ file: '', location: 'ok' }));
	});

	test('every threshold and every base rule has words', () => {
		assert.strictEqual(new Set(FAIL_ON_LEVELS.map(failOnText)).size, FAIL_ON_LEVELS.length);
		for (const rule of ['environment', 'settings', 'checked-out', 'remote', 'uncommitted'] as const) {
			assert.ok(baseRuleText(rule).endsWith('.'), rule);
		}
	});
});
