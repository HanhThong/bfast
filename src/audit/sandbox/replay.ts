// Running the kept attacks again, without any agent: the order, the second try
// alone, and what each answer is. docs/audit/attacks.md §The replay is the spec.
//
// Three rules a test holds. A replay never runs on a copy an audit has used. An
// attack that did not show is reported only after it ran alone on a fresh copy,
// because one before it may have changed what it relies on. And a script that
// breaks on a young copy is run again there: the app answers at its door while a
// service behind it still starts, and nothing else tells the two apart.

import { errorMessage } from '../../platform/errors';
import type { ReplayAnswer } from '../auditRun';
import { attackResult } from './journal';

/** A copy younger than this may still be starting. */
export const STARTING_MS = 3 * 60_000;
const RETRY_MS = 5_000;

export interface ReplayAttack {
	fingerprint: string;
	/** The kept script. Absent when no attempt ever answered *shown*. */
	script?: string;
}

export interface ReplayRun {
	code: number | undefined;
	ms: number;
	/** The output's file, relative to the run's folder. */
	log?: string;
}

export interface ReplayDeps {
	/** Replaces the copy with a fresh one. */
	fresh(): Promise<void>;
	/** Runs one script in the current copy. */
	run(attack: Required<ReplayAttack>): Promise<ReplayRun>;
	/** Waits before a script that broke is run again. Rejects when the replay is skipped. */
	pause(ms: number): Promise<void>;
	now(): number;
	/** The answer about one finding. Called once for each. */
	answer(fingerprint: string, answer: ReplayAnswer, detail: Partial<ReplayRun> & { message?: string }): void | Promise<void>;
	/** Removes whatever copy there is. */
	remove(): Promise<void>;
}

/** `attacks` worst first. Rejects only when the last copy could not be removed. */
export async function replay(
	deps: ReplayDeps,
	attacks: readonly ReplayAttack[],
	signal: AbortSignal
): Promise<void> {
	const waiting = new Set(attacks.map((attack) => attack.fingerprint));
	const answer: ReplayDeps['answer'] = async (fingerprint, result, detail) => {
		waiting.delete(fingerprint);
		await deps.answer(fingerprint, result, detail);
	};
	const kept: Required<ReplayAttack>[] = [];
	for (const { fingerprint, script } of attacks) {
		if (script) {
			kept.push({ fingerprint, script });
		} else {
			await answer(fingerprint, 'no-attack', {});
		}
	}

	let ready = 0;
	const fresh = async (): Promise<void> => {
		await deps.fresh();
		ready = deps.now();
	};
	const run = async (attack: Required<ReplayAttack>): Promise<ReplayRun> => {
		for (;;) {
			const result = await deps.run(attack);
			if (attackResult(result.code) !== 'broke' || deps.now() - ready >= STARTING_MS) {
				return result;
			}
			signal.throwIfAborted();
			await deps.pause(RETRY_MS);
		}
	};

	try {
		const again: Required<ReplayAttack>[] = [];
		if (kept.length > 0) {
			await fresh();
		}
		for (const attack of kept) {
			signal.throwIfAborted();
			const result = await run(attack);
			if (attackResult(result.code) === 'shown') {
				await answer(attack.fingerprint, 'shown', result);
			} else {
				again.push(attack);
			}
		}
		for (const attack of again) {
			signal.throwIfAborted();
			await fresh();
			const result = await run(attack);
			await answer(attack.fingerprint, attackResult(result.code), result);
		}
	} catch (error) {
		const message = signal.aborted
			? 'You skipped it.'
			: `BFAST could not run it: ${errorMessage(error)}`;
		for (const fingerprint of [...waiting]) {
			await answer(fingerprint, 'not-replayed', { message });
		}
	} finally {
		await deps.remove();
	}
}
