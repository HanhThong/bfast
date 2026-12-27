// What Run Tests asks of the master environment: its stack variables for every
// test command, and some of its compose services up before a service's e2e
// tests run. docs/tests/services.md §Bringing compose services up.
//
// `vscode`-free, everything injected — the environment store's `find` and its
// queue, the environments settings read at call time, and the process runner —
// so `testServices.test.ts` drives it against fakes.
//
// Only the master: the tests run in the workspace folder, and the master
// environment is the stack that lives there. A ticket's environment has its
// own worktree, which the test commands never see.

import type { EnvironmentsSettings } from '../settings/environmentSettings';
import { environmentComposeFiles, environmentProviderId } from '../settings/environmentSettings';
import { networkOverride } from '../platform/composeNetworks';
import type { addressesHere } from '../platform/freeSubnet';
import type { ProcessRunner } from '../platform/runProcess';
import { composeUpServicesArgs } from './composeCommand';
import {
	EnvironmentError,
	MASTER_ENVIRONMENT_ID,
	stackEnvironment,
	type EnvironmentDescriptor,
	type EnvironmentHandle
} from './environmentProvider';

/** The two things this needs of `EnvironmentStore`, so a test passes two functions. */
export interface MasterEnvironmentAccess {
	find(id: string): Promise<EnvironmentHandle | undefined>;
	/** `EnvironmentStore.runExclusive`: the environment's own queue, Start and Stop included. */
	runExclusive<T>(
		id: string,
		work: (
			env: EnvironmentDescriptor,
			track: (child: { cancel(reason?: string): void }) => void
		) => Promise<T>,
		signal?: AbortSignal
	): Promise<T>;
}

export interface MasterStackDeps {
	environments: MasterEnvironmentAccess;
	settings: () => EnvironmentsSettings | undefined;
	runner: ProcessRunner;
	/** The silence a bring-up may keep before it is stopped — the tests' own window. */
	idleTimeoutMs: () => number;
	/** Injected by tests: who a new network must keep clear of. */
	addresses?: typeof addressesHere;
}

/** The sentence a service's tests carry when there is no master to bring anything up in. */
export const NO_MASTER_MESSAGE =
	'There is no Master environment. Create one in the Environments section (Create Master Environment), then run again.';

const NOT_COMPOSE_MESSAGE =
	'Compose services can only be brought up with the docker-compose environment provider.';

/** Why nothing can be brought up here — a code, because `no-master` has a button for an answer. */
export class MasterStackError extends Error {
	constructor(
		readonly code: 'no-master' | 'not-compose',
		message: string
	) {
		super(message);
		this.name = 'MasterStackError';
	}
}

export interface MasterStack {
	/** The master's port variables and project name, or `undefined` when there is no master. */
	stackEnvironment(): Promise<Record<string, string> | undefined>;
	/** What `composeUp` would refuse with, without starting anything. */
	check(): Promise<MasterStackError | undefined>;
	/**
	 * `docker compose -p <master> … up -d --wait <services>` in the workspace
	 * folder, with the master's variables — in the master environment's queue,
	 * so it never overlaps another bring-up, a Start or a Stop. Rejects with a
	 * sentence: a `MasterStackError`, or what docker said.
	 */
	composeUp(
		services: readonly string[],
		run: { onOutput: (text: string) => void; onCancel: (cancel: () => void) => void }
	): Promise<void>;
}

export function masterStack(deps: MasterStackDeps): MasterStack {
	const notCompose = (): MasterStackError | undefined =>
		environmentProviderId(deps.settings()) === 'docker-compose'
			? undefined
			: new MasterStackError('not-compose', NOT_COMPOSE_MESSAGE);

	return {
		async stackEnvironment() {
			const master = await deps.environments.find(MASTER_ENVIRONMENT_ID);
			return master ? stackEnvironment(master) : undefined;
		},

		async check() {
			return (
				notCompose() ??
				((await deps.environments.find(MASTER_ENVIRONMENT_ID)) === undefined
					? new MasterStackError('no-master', NO_MASTER_MESSAGE)
					: undefined)
			);
		},

		async composeUp(services, run) {
			// Handed over before the first `await`: a Stop that lands while the
			// master is still being looked up, or while a Start ahead of this one
			// holds the queue, must not be lost.
			const stopped = new AbortController();
			run.onCancel(() => stopped.abort());

			const refusal = notCompose();
			if (refusal) {
				throw refusal;
			}
			try {
				await deps.environments.runExclusive(
					MASTER_ENVIRONMENT_ID,
					async (master, track) => {
						const files = environmentComposeFiles(deps.settings());
						const stack = {
							cwd: master.worktreePath,
							env: { ...process.env, ...stackEnvironment(master) }
						};
						// This `up` may be the stack's first, and on a stack that runs it
						// has to ask for the networks that are there.
						const override = await networkOverride({
							...stack,
							runner: deps.runner,
							project: master.projectName,
							files,
							track,
							...(deps.addresses ? { addresses: deps.addresses } : {})
						});
						if (override) {
							run.onOutput(`${override.note}\n`);
						}
						const child = deps.runner({
							executable: 'docker',
							args: composeUpServicesArgs(master.projectName, override ? [...files, '-'] : files, services),
							...stack,
							...(override ? { stdin: override.file } : {}),
							idleTimeoutMs: deps.idleTimeoutMs(),
							onOutput: (text) => run.onOutput(text)
						});
						track(child);
						await child.completed;
					},
					stopped.signal
				);
			} catch (error) {
				// The queue looks the master up itself, once its turn comes: a Delete
				// ahead of it leaves nothing to bring anything up in.
				if (error instanceof EnvironmentError && error.code === 'not-configured') {
					throw new MasterStackError('no-master', NO_MASTER_MESSAGE);
				}
				throw error;
			}
		}
	};
}
