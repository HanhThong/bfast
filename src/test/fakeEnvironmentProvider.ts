// A scripted `EnvironmentProvider` — the seam's proof, exactly as
// `fakeAiProvider.ts` is for `AiProvider`: if satisfying the interface ever
// needed a cast, a `vscode` import or any knowledge of docker, the seam would
// be in the wrong place.

import {
	EnvironmentCancelledError,
	EnvironmentError,
	type ContainerLogOptions,
	type EnvironmentAvailability,
	type EnvironmentContainer,
	type EnvironmentDescriptor,
	type EnvironmentOperation,
	type EnvironmentProgressListener,
	type EnvironmentProvider,
	type StackStatus
} from '../environments/environmentProvider';

export interface FakeEnvironmentOptions {
	/** What `statuses` answers per environment id; absent ids answer `'stopped'`. */
	statuses?: Record<string, StackStatus>;
	/** Operation indexes (0-based, counting start/stop/destroy/reclaim/restart calls) that fail. */
	failAt?: number[];
	/** From this operation index on, operations hang until settled by hand. */
	hangFrom?: number;
	availability?: EnvironmentAvailability;
	/** What `containers` answers per environment id; absent ids answer `[]`. */
	containers?: Record<string, EnvironmentContainer[]>;
	/** Ids whose `containers` rejects, the way an unreachable backend does. */
	containersFail?: Record<string, string>;
	/** What `containerStartedAt` answers per container id; absent ids answer `undefined`. */
	startedAt?: Record<string, string>;
}

/** A live `logs()` follow, for a test to feed lines into and then end. */
export interface FakeLogRun {
	readonly env: EnvironmentDescriptor;
	readonly container: EnvironmentContainer;
	readonly tail: number;
	readonly operation: FakeOperation;
	/** Pushes raw output to whoever is following. */
	emit(text: string, channel?: 'stdout' | 'stderr'): void;
}

interface OperationRecord {
	kind: 'start' | 'stop' | 'destroy' | 'reclaim' | 'restart';
	env: EnvironmentDescriptor;
	/** The container a `restart` was asked of. */
	container?: EnvironmentContainer;
}

export class FakeEnvironmentProvider implements EnvironmentProvider {
	readonly id = 'docker-compose' as const;
	readonly label = 'Fake';

	/** Every start/stop/destroy/reclaim/restart, in order. */
	readonly operations: OperationRecord[] = [];
	/** Every `logs()` call, in order — each one still open until the test ends it. */
	readonly logRuns: FakeLogRun[] = [];
	/** The `since` each `logs()` call was given, in order (`undefined` for a tail). */
	readonly logSince: (string | undefined)[] = [];
	readonly hanging: FakeOperation[] = [];
	/** Environments a Stop or Destroy took down, until a Start succeeds. */
	private readonly down = new Set<string>();
	cancelled = 0;
	disposed = false;

	constructor(private readonly options: FakeEnvironmentOptions = {}) {}

	availability(): Promise<EnvironmentAvailability> {
		return Promise.resolve(this.options.availability ?? { ok: true });
	}

	start(
		env: EnvironmentDescriptor,
		onProgress?: EnvironmentProgressListener
	): EnvironmentOperation {
		return this.operation('start', env, onProgress);
	}

	stop(
		env: EnvironmentDescriptor,
		onProgress?: EnvironmentProgressListener
	): EnvironmentOperation {
		return this.operation('stop', env, onProgress);
	}

	destroy(
		env: EnvironmentDescriptor,
		onProgress?: EnvironmentProgressListener
	): EnvironmentOperation {
		return this.operation('destroy', env, onProgress);
	}

	reclaim(
		env: EnvironmentDescriptor,
		onProgress?: EnvironmentProgressListener
	): EnvironmentOperation {
		return this.operation('reclaim', env, onProgress);
	}

	statuses(envs: readonly EnvironmentDescriptor[]): Promise<ReadonlyMap<string, StackStatus>> {
		return Promise.resolve(
			new Map(envs.map((env) => [env.id, this.options.statuses?.[env.id] ?? 'stopped']))
		);
	}

	/**
	 * A stack that a Stop or a Destroy has taken down lists no containers — Stop
	 * is `compose down`, which removes them — until a Start brings them back.
	 */
	containers(env: EnvironmentDescriptor): Promise<EnvironmentContainer[]> {
		const failure = this.options.containersFail?.[env.id];
		if (failure !== undefined) {
			return Promise.reject(new EnvironmentError('provider-error', failure));
		}
		return Promise.resolve(this.down.has(env.id) ? [] : (this.options.containers?.[env.id] ?? []));
	}

	containerStartedAt(
		_env: EnvironmentDescriptor,
		container: EnvironmentContainer
	): Promise<string | undefined> {
		return Promise.resolve(this.options.startedAt?.[container.id]);
	}

	/**
	 * Hands back an operation that never settles by itself — a follow ends when
	 * the container goes or the caller cancels, so a test drives both ends.
	 */
	logs(
		env: EnvironmentDescriptor,
		container: EnvironmentContainer,
		options: ContainerLogOptions,
		onProgress?: EnvironmentProgressListener
	): EnvironmentOperation {
		this.logSince.push(options.since);
		const operation = new FakeOperation(() => this.cancelled++);
		this.logRuns.push({
			env,
			container,
			tail: options.tail,
			operation,
			emit: (text, channel = 'stdout') => onProgress?.({ kind: 'output', text, channel })
		});
		return operation;
	}

	restartContainer(
		env: EnvironmentDescriptor,
		container: EnvironmentContainer,
		onProgress?: EnvironmentProgressListener
	): EnvironmentOperation {
		return this.operation('restart', env, onProgress, container);
	}

	dispose(): void {
		this.disposed = true;
		for (const operation of [...this.hanging, ...this.logRuns.map((run) => run.operation)]) {
			operation.cancel('disposed');
		}
	}

	private operation(
		kind: OperationRecord['kind'],
		env: EnvironmentDescriptor,
		onProgress?: EnvironmentProgressListener,
		container?: EnvironmentContainer
	): EnvironmentOperation {
		const index = this.operations.length;
		this.operations.push({ kind, env, ...(container ? { container } : {}) });
		onProgress?.({ kind: 'phase', label: `${kind} ${env.id}` });

		const operation = new FakeOperation(() => this.cancelled++);
		operation.completed.then(
			() => {
				if (kind === 'stop' || kind === 'destroy') {
					this.down.add(env.id);
				} else if (kind === 'start') {
					this.down.delete(env.id);
				}
			},
			() => undefined
		);
		if (this.options.hangFrom !== undefined && index >= this.options.hangFrom) {
			this.hanging.push(operation);
		} else if (this.options.failAt?.includes(index)) {
			operation.rejectNow(new EnvironmentError('provider-error', `${kind} failed`));
		} else {
			operation.resolveNow();
		}
		return operation;
	}
}

export class FakeOperation implements EnvironmentOperation {
	readonly completed: Promise<void>;

	private settle!: () => void;
	private fail!: (error: unknown) => void;
	private settled = false;

	constructor(private readonly onCancel: () => void = () => undefined) {
		this.completed = new Promise((resolve, reject) => {
			this.settle = resolve;
			this.fail = reject;
		});
		this.completed.catch(() => undefined);
	}

	resolveNow(): void {
		if (!this.settled) {
			this.settled = true;
			this.settle();
		}
	}

	rejectNow(error: unknown): void {
		if (!this.settled) {
			this.settled = true;
			this.fail(error);
		}
	}

	cancel(reason = 'The operation was cancelled.'): void {
		if (this.settled) {
			return;
		}
		this.onCancel();
		this.rejectNow(new EnvironmentCancelledError(reason));
	}
}
