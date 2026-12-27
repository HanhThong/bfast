import * as assert from 'assert';
import { replay, STARTING_MS, type ReplayAttack, type ReplayDeps } from '../audit/sandbox/replay';

/** Codes by script, taken one after another. */
function scripted(codes: Record<string, (number | undefined)[]>) {
	const did: string[] = [];
	const answers: Record<string, string> = {};
	const clock = { at: 0 };
	const deps: ReplayDeps = {
		fresh: async () => void did.push('fresh'),
		run: async ({ script }) => {
			did.push(script);
			return { code: codes[script].shift(), ms: 1 };
		},
		// Long enough that no copy counts as starting any more, unless a test says otherwise.
		pause: async () => void (clock.at += STARTING_MS),
		now: () => clock.at,
		answer: (fingerprint, answer, detail) => {
			assert.ok(!(fingerprint in answers), 'one answer for each');
			answers[fingerprint] = detail.message ? `${answer}: ${detail.message}` : answer;
		},
		remove: async () => void did.push('remove')
	};
	return { did, answers, clock, deps };
}

const attack = (name: string): ReplayAttack => ({ fingerprint: name, script: name });
const never = new AbortController().signal;

suite('audit replay', () => {
	test('it starts on a fresh copy, never the one an audit has used', async () => {
		const { did, answers, deps } = scripted({ a: [10], b: [10] });
		await replay(deps, [attack('a'), attack('b')], never);
		assert.deepStrictEqual(did, ['fresh', 'a', 'b', 'remove']);
		assert.deepStrictEqual(answers, { a: 'shown', b: 'shown' });
	});

	test('"not shown" is said only after a run alone on another fresh copy', async () => {
		const { did, answers, deps } = scripted({ a: [11, 11], b: [1, 1, 10], c: [10], d: [undefined, 1, 1] });
		await replay(deps, ['a', 'b', 'c', 'd'].map(attack), never);
		assert.deepStrictEqual(
			did,
			['fresh', 'a', 'b', 'b', 'c', 'd', 'fresh', 'a', 'fresh', 'b', 'fresh', 'd', 'd', 'remove']
		);
		assert.deepStrictEqual(answers, { a: 'not-shown', b: 'shown', c: 'shown', d: 'broke' });
	});

	test('a script that breaks while the app still starts is run again on the same copy', async () => {
		const { did, answers, clock, deps } = scripted({ a: [1, 1, 10], b: [1, 10], c: [11, 1, 11] });
		await replay(
			{ ...deps, pause: async (ms) => void (clock.at += ms) },
			['a', 'b', 'c'].map(attack),
			never
		);
		assert.deepStrictEqual(did, ['fresh', 'a', 'a', 'a', 'b', 'b', 'c', 'fresh', 'c', 'c', 'remove']);
		assert.deepStrictEqual(answers, { a: 'shown', b: 'shown', c: 'not-shown' });
	});

	test('a script that always breaks is given up on once the copy is old enough', async () => {
		const { did, answers, clock, deps } = scripted({ a: [], b: [10] });
		await replay(
			{ ...deps, pause: async (ms) => void (clock.at += ms) },
			['a', 'b'].map(attack),
			never
		);
		assert.deepStrictEqual(answers, { a: 'broke', b: 'shown' });
		assert.strictEqual(did.filter((entry) => entry === 'fresh').length, 2);
		assert.ok(clock.at >= 2 * STARTING_MS && clock.at < 2.2 * STARTING_MS, `waited ${clock.at} ms`);
	});

	test('skipping ends the wait for the app', async () => {
		const stop = new AbortController();
		const { did, answers, deps } = scripted({ a: [1, 10] });
		await replay(
			{
				...deps,
				pause: async () => {
					stop.abort();
					stop.signal.throwIfAborted();
				}
			},
			[attack('a')],
			stop.signal
		);
		assert.deepStrictEqual(answers, { a: 'not-replayed: You skipped it.' });
		assert.deepStrictEqual(did, ['fresh', 'a', 'remove']);
	});

	test('a finding with no kept attack is said, and builds nothing', async () => {
		const { did, answers, deps } = scripted({});
		await replay(deps, [{ fingerprint: 'a' }], never);
		assert.deepStrictEqual(did, ['remove']);
		assert.deepStrictEqual(answers, { a: 'no-attack' });
	});

	test('a copy that cannot be made leaves every finding not replayed, and is removed', async () => {
		const { did, answers, deps } = scripted({});
		await replay({ ...deps, fresh: () => Promise.reject(new Error('no disk')) }, [attack('a'), attack('b')], never);
		assert.deepStrictEqual(Object.values(answers), [
			'not-replayed: BFAST could not run it: no disk',
			'not-replayed: BFAST could not run it: no disk'
		]);
		assert.deepStrictEqual(did, ['remove']);
	});

	test('skipping keeps the answers there are', async () => {
		const stop = new AbortController();
		const { did, answers, deps } = scripted({ a: [10], b: [10] });
		const run = deps.run;
		await replay(
			{
				...deps,
				run: (entry) => {
					stop.abort();
					return run(entry);
				}
			},
			[attack('a'), attack('b')],
			stop.signal
		);
		assert.deepStrictEqual(answers, { a: 'shown', b: 'not-replayed: You skipped it.' });
		assert.strictEqual(did.at(-1), 'remove');
	});
});
