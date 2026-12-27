// What a coding agent writes during a six-phase audit, in the shape the skill's
// own validators accept. About `src/server.mjs`, which must have ten lines.

import { mkdirSync, writeFileSync } from 'fs';
import * as path from 'path';

export const FINGERPRINT = 'quiz:export-owner';

export function metadata(status: string, extra: Record<string, unknown> = {}): string {
	return JSON.stringify({ run_id: 'run-1', profile: 'quick', run_status: status, ...extra });
}

export function unit(status: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
	const open = status === 'planned';
	return {
		coverage_id:
			'src%2Fserver.mjs%23export::src%2Fserver.mjs%23owner::app::ATTACK-CLASSES.md%23Feature%20abuse%20and%20data%20leakage',
		canonical_refs: {
			surface: 'src/server.mjs#export',
			boundary: 'src/server.mjs#owner',
			subsystem: 'app',
			attack_class: 'ATTACK-CLASSES.md#Feature abuse and data leakage'
		},
		surface: 'Quiz export',
		boundary: 'Owner check',
		subsystem: 'Profile application',
		attack_class: 'Feature abuse and data leakage',
		starting_paths: ['src/server.mjs'],
		ordinary_attack_class_block: 'ATTACK-CLASSES.md#Feature abuse and data leakage',
		selected_companion_blocks: [],
		excluded_blocks: [],
		prior_status: 'none',
		attempts: [],
		wave: 1,
		status,
		agent_id: open ? null : 'hunter-1',
		reviewed_paths: open ? [] : ['src/server.mjs'],
		local_checks: open
			? []
			: [
					{
						agent_id: 'hunter-1',
						reviewed_paths: ['src/server.mjs'],
						method: 'source',
						invariant: 'A teacher reads only their own quiz.',
						result: 'The owner is never compared.',
						artifact: null
					}
				],
		result_fingerprints: status === 'candidate' ? [FINGERPRINT] : [],
		unresolved: [],
		...extra
	};
}

const place = (kind: string, line: number, description: string): Record<string, unknown> => ({
	kind,
	file: 'src/server.mjs',
	line,
	scope: 'GET /quizzes/:id/export',
	description
});

export function confirmed(extra: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		verdict: 'confirmed',
		fingerprint: FINGERPRINT,
		title: 'A teacher can read any quiz by changing its id',
		description: 'The export route loads a quiz by the id in the address and never checks who owns it.',
		root_cause: 'The owner is never compared with the signed-in user.',
		intended_behavior: 'Only the owner exports a quiz.',
		trace: [
			place('entrypoint', 3, 'The id comes straight from the address.'),
			place('sink', 4, 'The quiz is loaded by id alone.')
		],
		evidence: [{ file: 'src/server.mjs', line: 4, description: 'No check of the owner.' }],
		conditions: [{ kind: 'authentication_level', description: 'Any signed-in teacher.' }],
		execution: {
			attacker_perspective: 'Any signed-in teacher.',
			payloads: ['GET /quizzes/1/export as bob'],
			instructions: ['Sign up as two teachers, Ann and Bob.', 'As Ann, make a quiz.', 'As Bob, export it.'],
			observed_result: 'Bob gets 200 and the whole quiz. It should be 403.'
		},
		remediation: { strategy: 'Compare the owner with the signed-in user before answering.' },
		severity: {
			likelihood: { score: 'high', reason: 'Ids are counted up.' },
			impact: { score: 'high', reason: 'Reads another teacher’s data.' },
			overall_severity: 'high'
		},
		confidence: { score: 'high', reason: 'Reproduced.' },
		...extra
	};
}

export function needsValidation(): Record<string, unknown> {
	return {
		verdict: 'needs_validation',
		fingerprint: 'auth:rate-limit',
		title: 'Sign-up has no rate limit',
		description: 'Nothing in the code limits how often an account is made.',
		claimed_root_cause: 'No limiter in front of the route.',
		trace: [place('entrypoint', 2, 'The open route.')],
		evidence: [{ file: 'src/server.mjs', line: 2, description: 'No limiter.' }],
		blockers: ['Whether a proxy limits it.'],
		validation_plan: { deployment: 'Ask the owner which proxy stands in front.' }
	};
}

export function rejected(): Record<string, unknown> {
	return {
		verdict: 'rejected',
		fingerprint: 'auth:empty-name',
		title: 'An empty name signs in',
		description: 'An empty name was thought to pass the check.',
		claimed_root_cause: 'A missing check of the name.',
		trace: [place('entrypoint', 2, 'The route.')],
		evidence: [{ file: 'src/server.mjs', line: 2, description: 'The name is checked.' }],
		reason: 'The route answers 401 for it.'
	};
}

export function writeAgentFile(folder: string, file: string, content: unknown): void {
	const target = path.join(folder, ...file.split('/'));
	mkdirSync(path.dirname(target), { recursive: true });
	writeFileSync(target, typeof content === 'string' ? content : JSON.stringify(content));
}
