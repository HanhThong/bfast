// Building, proving and removing an audit's sandbox: a sealed second copy of the
// stack. docs/audit/sandbox.md §Building it is the spec, step by step.
//
// Four rules shape every line here. Nothing of this machine is mounted: the
// source goes in through `docker cp`. The user's compose files are never read on
// this machine: Compose follows links, `include` and `extends` wherever they
// lead, so it reads them in a container that holds the copy and nothing else. Nothing is attacked before the network is
// gone and that was checked. And everything carries one label, which alone
// decides what is removed — never a project name, which two stacks can share.
//
// It is not an environment: no marker, no row, no place in that store's queue,
// because each of those would offer Start or Delete on it.

import { createHash } from 'crypto';
import { realpathSync } from 'fs';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import { errorMessage } from '../../platform/errors';
import { dockerNetworks, dockerPools, subnetsOf } from '../../platform/composeNetworks';
import { addressesInUse, freeSubnet, NO_SUBNET_MESSAGE, seedOf } from '../../platform/freeSubnet';
import { ProcessError, summariseStderr, type ProcessRunner } from '../../platform/runProcess';
import {
	AUDIT_LABEL,
	copyCompose,
	environmentFiles,
	runVolume,
	sourceVolume,
	type ComposeCopy
} from './composeCopy';
import {
	INTERNET_PROBES,
	machineProbes,
	METADATA_PROBE,
	parseProbeAnswer,
	PROBE_PROGRAM,
	sealVerdict,
	type Probe,
	type ProbeAnswer
} from './sealCheck';
import { copySource } from './sourceCopy';

/** `sh`, `wget` and Node, and no `curl`. The prompt says so. */
export const ATTACKER_IMAGE = 'node:26-alpine';
/** Compose alone, to read the user's files where there is nothing else to read. */
export const COMPOSE_IMAGE = 'docker:29-cli';
/** Where the copy lies in that container. */
const READER_ROOT = '/source';

const WORKSPACE_LABEL = `${AUDIT_LABEL}.workspace`;
const ROLE_LABEL = `${AUDIT_LABEL}.role`;
const COMPOSE_SERVICE = 'com.docker.compose.service';

/** A build streams while it lives; this is silence, not a ceiling. */
const UP_IDLE_MS = 15 * 60_000;
const DOCKER_IDLE_MS = 2 * 60_000;
/** The swap cuts connections that were open, and a stack takes a while to notice. */
const HEALTHY_MS = 3 * 60_000;
/** Older than this, a sandbox has been forgotten. */
export const STALE_MS = 12 * 60 * 60_000;

/** The first two and the last are an Isolated VM's: docs/audit/isolated-vm.md. */
export type SandboxStep = 'disk' | 'machine' | 'copy' | 'start' | 'seal' | 'check' | 'lock';

/** Why there is no sandbox. The message is the whole of what the user is told. */
export class SandboxError extends Error {}

export interface SandboxRequest {
	id: string;
	/** Which workspace it belongs to: `workspaceKey(root)`. */
	workspace: string;
	source:
		| { kind: 'checkout'; folder: string; files: readonly string[] }
		/** The untouched source another sandbox was made from. That one is removed once it is taken. */
		| { kind: 'sandbox'; id: string; digest: string };
	/** The workspace folder inside the repository, `/`-separated; empty when they are the same. */
	folder: string;
	/** Relative to `folder`. */
	composeFiles: readonly string[];
	/** Every port variable of the environment, and which of them is the main one. */
	portVariables: readonly string[];
	mainPort: string | undefined;
	/** A file of made-up values, put where Compose looks for `.env`, and the repository it has to be in. Absolute. */
	envFile?: { file: string; repository: string };
	/** Where `sandbox.cjs` writes down what it ran. In a virtual machine whoever starts it says so instead. */
	journal?: string;
	/** The run's `agents/`, when an agent uses it. */
	agents?: string;
}

export interface Sandbox {
	id: string;
	/** The app's address inside. */
	entry: string;
	/** The `Host` header the app wants, when it refuses its own address. */
	hostHeader?: string;
	/** Digest of the code that went in. */
	digest: string;
	services: string[];
}

export interface SandboxDeps {
	runner: ProcessRunner;
	/** One line of what is happening, for the tab and the output channel. */
	log?: (line: string) => void;
	/** Injected by tests, which have no network to probe. */
	listen?: () => Promise<Listener>;
	/** Injected by tests: the addresses the copy's network must not cover. */
	inUse?: typeof addressesInUse;
	/** The Docker to use instead of this machine's: the one in a virtual machine. */
	dockerHost?: string;
	now?: () => number;
}

export interface Listener {
	port: number;
	addresses: string[];
	close(): void;
}

export interface RunningSandbox {
	id: string;
	createdAt: string;
}

/** Eight characters that stand for a workspace, in a label and at the start of an id. */
export function workspaceKey(root: string): string {
	return createHash('sha256').update(root).digest('hex').slice(0, 8);
}

/** `1f2e3d4c-20261222094107000`, from a run's id. `suffix` tells a replay's copies apart. */
export function sandboxId(root: string, runId: string, suffix = ''): string {
	return `${workspaceKey(root)}-${runId.replace(/\D/g, '')}${suffix}`;
}

/** The compose project of a copy, which the names of all it has begin with. */
export const projectName = (id: string): string => `bfast-audit-${id}`;

export async function buildSandbox(
	deps: SandboxDeps,
	request: SandboxRequest,
	onStep: (step: SandboxStep) => void,
	signal: AbortSignal
): Promise<Sandbox> {
	const engine = new Engine(deps, signal);
	// Only this user can open it, and the new compose file lies beside the code, not in it.
	const work = await mkdtemp(path.join(os.tmpdir(), 'bfast-audit-'));
	const stage = path.join(work, 'source');
	let touched = false;
	try {
		onStep('copy');
		await mkdir(stage);
		await engine.requireLocal();
		const digest = await fillStage(deps, engine, request, stage, signal);
		if (request.source.kind === 'sandbox') {
			await removeSandbox(deps, request.source.id);
		}
		touched = true;
		const copy = await writeCopy(engine, request, stage);
		const composeFile = path.join(work, 'compose.json');
		await writeFile(composeFile, JSON.stringify(copy.file, undefined, '\t'));

		await fillVolumes(engine, request, stage);

		onStep('start');
		deps.log?.(`Starting ${Object.keys(copy.file.services).join(', ')}`);
		await engine.compose(['--file', composeFile, 'up', '-d', '--build', '--wait'], {
			cwd: work,
			idleTimeoutMs: UP_IDLE_MS
		});

		const sandbox = await seal(deps, engine, request, copy, onStep, signal);
		return { ...sandbox, digest };
	} catch (error) {
		if (touched) {
			// Whatever stopped it, nothing half-made stays behind. A stop must not
			// also stop the clean-up, so this has no signal.
			await removeSandbox({ ...deps, log: undefined }, request.id).catch((failure) =>
				deps.log?.(`The unfinished copy could not be removed: ${errorMessage(failure)}`)
			);
		}
		signal.throwIfAborted();
		throw error instanceof SandboxError ? error : new SandboxError(errorMessage(error));
	} finally {
		await rm(work, { recursive: true, force: true, maxRetries: 3 });
	}
}

/** Deletes everything with the label, containers first. Never rejects for what is already gone. */
export async function removeSandbox(deps: SandboxDeps, id: string): Promise<void> {
	const engine = new Engine(deps);
	const label = `label=${AUDIT_LABEL}=${id}`;
	const kinds: { list: string[]; remove: string[] }[] = [
		{ list: ['ps', '-aq', '--filter', label], remove: ['rm', '-fv'] },
		{ list: ['network', 'ls', '-q', '--filter', label], remove: ['network', 'rm'] },
		{ list: ['volume', 'ls', '-q', '--filter', label], remove: ['volume', 'rm', '-f'] },
		{ list: ['images', '-q', '--filter', label], remove: ['rmi', '-f'] }
	];
	for (const { list, remove } of kinds) {
		const ids = [...new Set(lines(await engine.docker(list)))];
		if (ids.length > 0) {
			await engine.docker([...remove, ...ids]);
		}
	}
}

/** This workspace's sandboxes that still have a container or a volume, oldest first. */
export async function listSandboxes(
	deps: SandboxDeps,
	workspace: string
): Promise<RunningSandbox[]> {
	const engine = new Engine(deps);
	const filter = `label=${WORKSPACE_LABEL}=${workspace}`;
	const [containers, volumes] = await Promise.all([
		engine.docker(['ps', '-aq', '--filter', filter]),
		engine.docker(['volume', 'ls', '-q', '--filter', filter])
	]);
	const found = new Map<string, string>();
	const note = (labels: unknown, createdAt: unknown): void => {
		const id = record(labels)[AUDIT_LABEL];
		const at = String(createdAt ?? '');
		if (typeof id === 'string' && !(found.get(id) ?? '~' < at)) {
			found.set(id, at);
		}
	};
	for (const container of await engine.inspect(lines(containers))) {
		note(record(container.Config).Labels, container.Created);
	}
	for (const volume of await engine.inspect(lines(volumes), ['volume'])) {
		note(volume.Labels, volume.CreatedAt);
	}
	return [...found]
		.map(([id, createdAt]) => ({ id, createdAt }))
		.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

async function fillStage(
	deps: SandboxDeps,
	engine: Engine,
	request: SandboxRequest,
	stage: string,
	signal: AbortSignal
): Promise<string> {
	const { source } = request;
	if (source.kind === 'checkout') {
		const { digest, leftOut } = await copySource(source.folder, source.files, stage, signal);
		deps.log?.(`Copied ${source.files.length} files. What git ignores stayed behind.`);
		if (leftOut.length > 0) {
			deps.log?.(`Left out, as links that lead out of the repository: ${leftOut.join(', ')}`);
		}
		if (request.envFile) {
			await putTestValues(request.envFile, stage, request.folder);
		}
		return digest;
	}
	const attacker = `${projectName(source.id)}-attacker`;
	await engine.docker(['cp', `${attacker}:/target/.`, stage]);
	deps.log?.('Copied the source the audit used.');
	return source.digest;
}

/** Puts the made-up values where Compose looks for `.env`, as a new file: never through a link. */
async function putTestValues(
	{ file: envFile, repository }: NonNullable<SandboxRequest['envFile']>,
	stage: string,
	folder: string
): Promise<void> {
	let values: Buffer;
	try {
		if (insideOf(realpathSync(repository), envFile) === undefined) {
			throw new SandboxError(`The file of test values, ${envFile}, leads out of the repository.`);
		}
		values = await readFile(envFile);
	} catch (error) {
		throw error instanceof SandboxError
			? error
			: new SandboxError(`The file of test values, ${envFile}, could not be read.`);
	}
	const root = realpathSync(stage);
	const inside = insideOf(root, path.join(root, ...split(folder)));
	if (inside === undefined) {
		throw new SandboxError(`${folder} leads out of the repository.`);
	}
	const target = path.join(root, ...split(inside), '.env');
	await rm(target, { force: true });
	await writeFile(target, values, { flag: 'wx', mode: 0o644 });
}

/** Resolves the user's compose files, in a container, and checks them into a new one. */
async function writeCopy(
	engine: Engine,
	request: SandboxRequest,
	stage: string
): Promise<ComposeCopy> {
	const cwd = path.join(stage, ...split(request.folder));
	const files: string[] = [];
	for (const file of request.composeFiles) {
		if (!(await exists(path.join(cwd, ...split(file))))) {
			throw new SandboxError(
				`${file} is not in the copy. It has to be a file git does not ignore; its name comes from Settings → Environments.`
			);
		}
		files.push('--file', file);
	}
	const root = realpathSync(stage);
	const readerCwd = path.posix.join(READER_ROOT, ...split(request.folder));
	// Compose answers every path of this kind in full, so anything else is not a
	// path: a build may name a repository to download.
	const inside = (target: string): string | undefined => {
		if (!target.startsWith('/')) {
			return undefined;
		}
		const file = path.posix.normalize(target);
		return file === READER_ROOT || file.startsWith(`${READER_ROOT}/`)
			? insideOf(root, path.join(root, ...split(file.slice(READER_ROOT.length))))
			: undefined;
	};
	const project = projectName(request.id);
	const ports = Object.fromEntries(request.portVariables.map((name, index) => [name, 40_000 + index]));
	const env = {
		...Object.fromEntries(Object.entries(ports).map(([name, port]) => [name, String(port)])),
		BFAST_TICKET_ID: '',
		BFAST_PROJECT_NAME: project
	};
	const reader = `${project}-reader`;
	const config = (...options: string[]): Promise<string> =>
		engine.docker([
			...['exec', '--workdir', readerCwd],
			...Object.entries(env).flatMap(([name, value]) => ['--env', `${name}=${value}`]),
			...[reader, 'docker', 'compose', '-p', project, ...files, 'config', ...options, '--format', 'json']
		]);

	let model: unknown;
	await engine.docker([
		...['run', '-d', '--name', reader, ...labelArgs(request), '--network', 'none'],
		...['--cap-drop', 'ALL', '--security-opt', 'no-new-privileges'],
		...['--memory', '512m', '--memory-swap', '512m', '--pids-limit', '128'],
		...['--entrypoint', 'tail', COMPOSE_IMAGE, '-f', '/dev/null']
	]);
	try {
		// Without `-a`, so that everything is root's and can be read without a capability.
		await engine.docker(['cp', `${stage}/.`, `${reader}:${READER_ROOT}`]);
		// Compose would only say that such a file is missing. This says why.
		for (const { service, path: file } of environmentFiles(json(await config('--no-env-resolution')))) {
			if (inside(path.posix.resolve(readerCwd, file)) === undefined) {
				throw new SandboxError(`${service}: it reads ${file}, which is outside the repository.`);
			}
		}
		model = json(await config());
	} catch (error) {
		const message = errorMessage(error);
		throw new SandboxError(
			/env file|required variable|is missing a value/i.test(message) && !request.envFile
				? `${message} — Files git ignores are not copied, nor links that lead out of the repository. Name a file of made-up values in Settings → Scan → Test values for the copy.`
				: message
		);
	}
	await engine.docker(['rm', '-f', reader]);

	const subnet = await engine.freeSubnet(request.id);
	const result = copyCompose(model, {
		id: request.id,
		project,
		inside,
		at: (relative) => path.join(root, ...split(relative)),
		memory: Number(await engine.docker(['info', '--format', '{{.MemTotal}}'])) || 4 * 1024 ** 3,
		...(request.mainPort && ports[request.mainPort] ? { mainPort: ports[request.mainPort] } : {}),
		...(subnet ? { subnet } : {})
	});
	if (!result.ok) {
		throw new SandboxError(result.refused.join('\n'));
	}
	for (const [name, service] of Object.entries(result.copy.file.services)) {
		const { context } = record(service.build);
		if (typeof context === 'string' && !(await exists(context))) {
			throw new SandboxError(
				`${name}: it is built from ${path.relative(root, context)}, which is not in the copy. Files git ignores are not copied, nor links that lead out of the repository.`
			);
		}
	}
	for (const folder of result.copy.folders) {
		// Docker makes a missing folder when it is mounted; a part of a volume has to exist.
		await mkdir(path.join(stage, ...split(folder)), { recursive: true }).catch(() => undefined);
	}
	return result.copy;
}

async function fillVolumes(
	engine: Engine,
	request: SandboxRequest,
	stage: string
): Promise<void> {
	const project = projectName(request.id);
	const labels = labelArgs(request);
	for (const volume of [sourceVolume(project), runVolume(project)]) {
		await engine.docker(['volume', 'create', ...labels, volume]);
		const carrier = `${volume}-fill`;
		const owner = process.getuid ? `${process.getuid()}:${process.getgid?.() ?? 0}` : undefined;
		await engine.docker([
			...['run', '-d', '--name', carrier, ...labels, '--network', 'none'],
			...['-v', `${volume}:/to`, ATTACKER_IMAGE, 'tail', '-f', '/dev/null']
		]);
		await engine.docker(['cp', '-a', `${stage}/.`, `${carrier}:/to`]);
		await engine.docker([
			...['exec', carrier, 'sh', '-c'],
			// On Windows the owner means nothing inside, so everyone may write.
			owner ? `chown ${owner} /to` : 'chmod -R a+rwX /to'
		]);
		await engine.docker(['rm', '-f', carrier]);
	}
}

async function seal(
	deps: SandboxDeps,
	engine: Engine,
	request: SandboxRequest,
	copy: ComposeCopy,
	onStep: (step: SandboxStep) => void,
	signal: AbortSignal
): Promise<Omit<Sandbox, 'digest'>> {
	const project = projectName(request.id);
	const labels = labelArgs(request);
	// One name for both networks: a container keeps the name it was started with,
	// and Docker will not restart one whose network it cannot find by it.
	const network = `${project}_default`;
	const attacker = `${project}-attacker`;
	const url = `http://${copy.entry.service}${copy.entry.port === 80 ? '' : `:${copy.entry.port}`}`;

	onStep('seal');
	const containers = await engine.containers(request.id);
	const running = containers.filter((container) => container.running);
	const door = running.find((container) => container.service === copy.entry.service);
	if (!door) {
		throw new SandboxError(`${copy.entry.service} did not stay up, and it is the way in.`);
	}

	const listener = await (deps.listen ?? listen)();
	try {
		const { subnet, gateway } = await engine.subnet(network);
		const probes = [
			...machineProbes([...listener.addresses, ...(gateway ? [gateway] : [])], listener.port),
			...INTERNET_PROBES,
			METADATA_PROBE
		];
		const [before, statusBefore] = await Promise.all([
			engine.probe(request, door.id, probes),
			engine.statusOf(request, door.id, url)
		]);

		// The sealed network takes the ordinary one's place, addresses included: a
		// proxy such as nginx looks a name up once, when it starts, and would go on
		// calling an address that is gone.
		await Promise.all(
			containers.map((container) =>
				engine.docker(['network', 'disconnect', '-f', network, container.id])
			)
		);
		await engine.docker(['network', 'rm', network]);
		await engine.docker([
			...['network', 'create', '--internal', '--ipv6=false', ...labels],
			...(subnet ? ['--subnet', subnet] : []),
			// Without this a container still reaches this machine through the gateway.
			...['-o', 'com.docker.network.bridge.gateway_mode_ipv4=isolated', network]
		]);
		await Promise.all(
			containers.map(async (container) => {
				const aliases = (copy.aliases[container.service] ?? []).flatMap((name) => ['--alias', name]);
				const address = subnet && container.address ? ['--ip', container.address] : [];
				await engine.docker(['network', 'connect', ...aliases, ...address, network, container.id]);
				deps.log?.(`${container.service} moved to the sealed network`);
			})
		);
		await engine.docker([
			...['run', '-d', '--init', '--name', attacker, ...labels],
			...['--label', `${ROLE_LABEL}=attacker`],
			...(request.journal ? ['--label', `${AUDIT_LABEL}.journal=${request.journal}`] : []),
			...(request.agents ? ['--label', `${AUDIT_LABEL}.agents=${request.agents}`] : []),
			...['--network', network, '--user', '65534:65534', '--read-only', '--cap-drop', 'ALL'],
			...['--security-opt', 'no-new-privileges'],
			...['--tmpfs', '/scratch:size=64m,mode=1777,noexec,nosuid,nodev', '--workdir', '/scratch'],
			...['--memory', '512m', '--memory-swap', '512m', '--cpus', '1', '--pids-limit', '128'],
			...['--log-opt', 'max-size=5m', '-v', `${sourceVolume(project)}:/target:ro`],
			...['-e', `TARGET=${url}`, '-e', 'HOME=/scratch', ATTACKER_IMAGE, 'tail', '-f', '/dev/null']
		]);

		onStep('check');
		const now = await engine.containers(request.id);
		const after = await Promise.all(
			now
				.filter((container) => container.running)
				.map(async (container) => ({
					container: container.service || 'the attacker',
					answer: await engine.probe(request, container.id, probes)
				}))
		);
		const verdict = sealVerdict(probes, before, after);
		if (!verdict.sealed) {
			throw new SandboxError(verdict.message);
		}
		await engine.requireSealed(request.id, network);
		deps.log?.('No container reaches the Internet or this machine');

		await engine.untilHealthy(request.id, deps.now ?? Date.now, signal);
		const answer = await engine.knock(attacker, url, statusBefore);
		deps.log?.(`The app answers at ${url}`);
		return {
			id: request.id,
			entry: url,
			...(answer.hostHeader ? { hostHeader: answer.hostHeader } : {}),
			services: Object.keys(copy.file.services)
		};
	} finally {
		listener.close();
	}
}

interface Container {
	id: string;
	service: string;
	running: boolean;
	/** On its one network, before the seal. */
	address?: string;
	health?: string;
}

/** The `docker` command line, with an environment that holds nothing of the user's. */
class Engine {
	constructor(
		private readonly deps: SandboxDeps,
		private readonly signal?: AbortSignal
	) {}

	docker(args: string[], stdin?: string): Promise<string> {
		return this.run(args, { idleTimeoutMs: DOCKER_IDLE_MS, ...(stdin ? { stdin } : {}), quiet: true });
	}

	compose(
		args: string[],
		options: { cwd: string; env?: NodeJS.ProcessEnv; idleTimeoutMs?: number; quiet?: boolean }
	): Promise<string> {
		return this.run(['compose', ...args], options);
	}

	/** The copy is made of files on this machine and probed from it, so the engine has to be here too. */
	async requireLocal(): Promise<void> {
		const host =
			this.deps.dockerHost ||
			process.env.DOCKER_HOST ||
			(await this.docker(['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'])).trim();
		if (host && !/^(unix|npipe):/.test(host)) {
			throw new SandboxError(`Docker runs on another machine (${host}). A sandbox needs one on this machine.`);
		}
	}

	async inspect(ids: string[], kind: string[] = []): Promise<Record<string, unknown>[]> {
		return ids.length === 0
			? []
			: (json(await this.docker([...kind, 'inspect', ...ids])) as Record<string, unknown>[]);
	}

	async containers(id: string): Promise<Container[]> {
		const ids = lines(
			await this.docker(['ps', '-aq', '--no-trunc', '--filter', `label=${AUDIT_LABEL}=${id}`])
		);
		return (await this.inspect(ids)).map((container) => {
			const state = record(container.State);
			const health = record(state.Health).Status;
			const [network] = Object.values(record(record(container.NetworkSettings).Networks));
			const address = record(network).IPAddress;
			return {
				id: String(container.Id),
				service: String(record(record(container.Config).Labels)[COMPOSE_SERVICE] ?? ''),
				running: state.Running === true,
				...(typeof address === 'string' && address ? { address } : {}),
				...(typeof health === 'string' ? { health } : {})
			};
		});
	}

	/**
	 * Where the copy's network goes. Left to Docker, it once took the range of the
	 * person who had started the audit over SSH, and cut them off.
	 * `undefined` leaves it to Docker, where its networks are no routes of this machine.
	 */
	async freeSubnet(id: string): Promise<string | undefined> {
		const inUse = await (this.deps.inUse ?? addressesInUse)();
		if (!inUse) {
			return undefined;
		}
		const ask = (args: string[]): Promise<string> => this.docker(args);
		const [networks, pools] = await Promise.all([
			// A sealed network is no route here, so only Docker knows of it. It refuses an
			// overlap by itself, which is what an answer that cannot be read comes down to.
			dockerNetworks(ask).catch(() => []),
			// Whoever set these did it to keep Docker out of the rest.
			dockerPools(ask).catch(() => undefined)
		]);
		this.signal?.throwIfAborted();
		const found = freeSubnet([...inUse, ...networks.flatMap(subnetsOf)], seedOf(id), pools);
		if (!found) {
			throw new SandboxError(NO_SUBNET_MESSAGE);
		}
		return found;
	}

	async subnet(network: string): Promise<{ subnet?: string; gateway?: string }> {
		const [found] = await this.inspect([network], ['network']);
		const configs = record(record(found).IPAM).Config;
		const config = (Array.isArray(configs) ? configs : [])
			.map((entry) => record(entry) as { Subnet?: string; Gateway?: string })
			.find(({ Subnet }) => /^\d+(\.\d+){3}\//.test(Subnet ?? ''));
		// Either may be left out by the engine; the first address is where a gateway is.
		const first = /^(\d+\.\d+\.\d+)\.\d+\//.exec(config?.Subnet ?? '');
		return {
			...(config?.Subnet ? { subnet: config.Subnet } : {}),
			...(config?.Gateway || first ? { gateway: config?.Gateway || `${first?.[1]}.1` } : {})
		};
	}

	/** What the app answers over HTTP, seen from a container's own network; 0 for nothing. */
	async statusOf(request: SandboxRequest, container: string, url: string): Promise<number> {
		const program = `
import http from 'node:http';
const request = http.get(process.argv[2], { timeout: 10000 }, (response) => { console.log(response.statusCode); process.exit(); });
request.on('timeout', () => request.destroy()).on('error', () => { console.log(0); process.exit(); });
`;
		return Number(await this.helper(request, container, [url], program).catch(() => 0)) || 0;
	}

	/** Runs a program in a container's own network, from beside it: the container may hold no tool at all. */
	private helper(
		request: SandboxRequest,
		container: string,
		args: string[],
		program: string
	): Promise<string> {
		return this.docker(
			[
				...['run', '--rm', '-i', ...labelArgs(request), '--network', `container:${container}`],
				...['--user', '65534:65534', '--read-only', '--cap-drop', 'ALL'],
				...['--security-opt', 'no-new-privileges', '--memory', '256m', ATTACKER_IMAGE],
				...['node', '--input-type=module', '-', ...args]
			],
			program
		);
	}

	/** Tries the probes from a container. `undefined` when they could not be run. */
	async probe(
		request: SandboxRequest,
		container: string,
		probes: readonly Probe[]
	): Promise<ProbeAnswer | undefined> {
		try {
			return parseProbeAnswer(
				await this.helper(request, container, [JSON.stringify(probes)], PROBE_PROGRAM)
			);
		} catch (error) {
			this.signal?.throwIfAborted();
			this.deps.log?.(errorMessage(error));
			return undefined;
		}
	}

	/** The rules that need no probe, read off what Docker says it made. */
	async requireSealed(id: string, sealed: string): Promise<void> {
		const ids = lines(await this.docker(['ps', '-aq', '--filter', `label=${AUDIT_LABEL}=${id}`]));
		for (const container of await this.inspect(ids)) {
			const name = String(container.Name).replace(/^\//, '');
			const host = record(container.HostConfig);
			const mounts = (Array.isArray(container.Mounts) ? container.Mounts : []).map(record);
			const networks = Object.keys(record(record(container.NetworkSettings).Networks));
			const wrong =
				host.Privileged === true
					? 'is privileged'
					: mounts.some((mount) => mount.Type !== 'volume' && mount.Type !== 'tmpfs')
						? 'mounts something of this machine'
						: Object.values(record(host.PortBindings)).some(
									(bindings) => Array.isArray(bindings) && bindings.length > 0
							  )
							? 'opens a port on this machine'
							: networks.some((network) => network !== sealed)
								? 'is on another network'
								: undefined;
			if (wrong) {
				throw new SandboxError(`The copy is not sealed: ${name} ${wrong}.`);
			}
		}
	}

	async untilHealthy(id: string, now: () => number, signal: AbortSignal): Promise<void> {
		const until = now() + HEALTHY_MS;
		for (;;) {
			const sick = (await this.containers(id)).filter(
				(container) => container.running && container.health && container.health !== 'healthy'
			);
			if (sick.length === 0) {
				return;
			}
			if (now() > until) {
				throw new SandboxError(
					`${sick.map((container) => container.service).join(', ')} did not become healthy again without the network. A stack that needs a service on the Internet cannot run sealed.`
				);
			}
			await pause(1000, signal);
		}
	}

	/**
	 * Opens the app from where the attacks will start, and checks that `/target`
	 * cannot be written. An app may refuse a host name it does not know, as Vite
	 * does, so `Host: localhost` is tried when its own address is turned away.
	 *
	 * `before` is what it answered with its network: one that worked then and only
	 * fails now would make every attack look like the app held.
	 */
	async knock(attacker: string, url: string, before: number): Promise<{ hostHeader?: string }> {
		const program = `
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
const url = new URL(process.argv[2]);
const before = Number(process.argv[3]);
const get = (headers) => new Promise((done) => {
	const request = http.get(url, { headers, timeout: 10000 }, (response) => { response.resume(); done(response.statusCode); });
	request.on('timeout', () => request.destroy()).on('error', () => done(0));
});
const open = () => new Promise((done) => {
	const socket = net.connect({ host: url.hostname, port: Number(url.port || 80), timeout: 3000 });
	socket.on('connect', () => { socket.destroy(); done(true); }).on('timeout', () => { socket.destroy(); done(false); }).on('error', () => done(false));
});
let writable = true;
try { fs.writeFileSync('/target/.bfast', ''); } catch { writable = false; }
let answers = false;
for (let i = 0; i < 60 && !(answers = await open()); i++) await new Promise((next) => setTimeout(next, 1000));
let plain = 0;
for (let i = 0; answers && i < 60; i++) {
	plain = await get({});
	if (before === 0 || before >= 500 || (plain > 0 && plain < 500)) break;
	await new Promise((next) => setTimeout(next, 1000));
}
const local = plain === 400 || plain === 403 || plain === 421 ? await get({ host: 'localhost' }) : 0;
console.log(JSON.stringify({ writable, answers, plain, local }));
process.exit();
`;
		const answer = record(
			json(
				await this.docker(
					['exec', '-i', attacker, 'node', '--input-type=module', '-', url, String(before)],
					program
				)
			)
		);
		if (answer.writable !== false) {
			throw new SandboxError('The copy is not sealed: its source can be written.');
		}
		if (answer.answers !== true) {
			throw new SandboxError(`The app does not answer at ${url} inside the sealed copy.`);
		}
		const plain = Number(answer.plain);
		if (before > 0 && before < 500 && (plain === 0 || plain >= 500)) {
			throw new SandboxError(
				`The app answered ${before} before its network was cut off, and ${plain || 'nothing'} after it. It cannot run sealed.`
			);
		}
		const local = Number(answer.local);
		return local > 0 && local < 400 ? { hostHeader: 'localhost' } : {};
	}

	private async run(
		args: string[],
		options: {
			cwd?: string;
			env?: NodeJS.ProcessEnv;
			stdin?: string;
			idleTimeoutMs?: number;
			quiet?: boolean;
		}
	): Promise<string> {
		this.signal?.throwIfAborted();
		const running = this.deps.runner({
			executable: 'docker',
			args,
			env: {
				...dockerEnvironment(),
				...options.env,
				...(this.deps.dockerHost ? { DOCKER_HOST: this.deps.dockerHost } : {})
			},
			idleTimeoutMs: options.idleTimeoutMs ?? DOCKER_IDLE_MS,
			...(options.cwd ? { cwd: options.cwd } : {}),
			...(options.stdin ? { stdin: options.stdin } : {}),
			...(options.quiet
				? {}
				: {
						onOutput: (chunk) =>
							lines(chunk).forEach((line) => this.deps.log?.(line))
					})
		});
		const stop = (): void => running.cancel();
		this.signal?.addEventListener('abort', stop, { once: true });
		try {
			return (await running.completed).stdout;
		} catch (error) {
			this.signal?.throwIfAborted();
			if (error instanceof ProcessError && error.code === 'not-installed') {
				throw new SandboxError('Docker is not installed, or not on the PATH.');
			}
			const stderr = error instanceof ProcessError ? error.result?.stderr : undefined;
			throw new SandboxError(stderr?.trim() ? summariseStderr(stderr) : errorMessage(error));
		} finally {
			this.signal?.removeEventListener('abort', stop);
		}
	}
}

/**
 * What `docker` needs to run, and nothing else. A compose file may pass a
 * variable on by naming it, and VS Code's environment can hold real keys.
 */
export function dockerEnvironment(from: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
	const needed = [
		...['PATH', 'HOME', 'DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_CONFIG', 'XDG_RUNTIME_DIR'],
		// Windows starts no program without some of these.
		...['Path', 'SystemRoot', 'SYSTEMROOT', 'ComSpec', 'PATHEXT', 'TEMP', 'TMP', 'USERPROFILE'],
		...['APPDATA', 'LOCALAPPDATA', 'ProgramData', 'ProgramFiles']
	];
	return Object.fromEntries(
		needed.filter((name) => from[name] !== undefined).map((name) => [name, from[name]])
	);
}

/** One listener on every address of this machine, for the probes to look for. */
export async function listen(): Promise<Listener> {
	const server = net.createServer((socket) => socket.on('error', () => undefined).end());
	await new Promise<void>((resolve, reject) => {
		server.on('error', reject).listen(0, '0.0.0.0', resolve);
	});
	const addresses = Object.values(os.networkInterfaces())
		.flatMap((entries) => entries ?? [])
		.filter((entry) => entry.family === 'IPv4' && !entry.internal)
		.map((entry) => entry.address);
	return {
		port: (server.address() as net.AddressInfo).port,
		addresses,
		close: () => void server.close()
	};
}

const labelArgs = (request: Pick<SandboxRequest, 'id' | 'workspace'>): string[] => [
	...['--label', `${AUDIT_LABEL}=${request.id}`],
	...['--label', `${WORKSPACE_LABEL}=${request.workspace}`]
];

/**
 * Where a path leads inside `root`, links followed, or `undefined` when it leads
 * out. A path that does not exist yet is judged by its nearest folder that does.
 */
export function insideOf(root: string, target: string): string | undefined {
	let existing = target;
	let rest = '';
	for (;;) {
		try {
			existing = realpathSync(existing);
			break;
		} catch {
			const parent = path.dirname(existing);
			if (parent === existing) {
				return undefined;
			}
			rest = path.join(path.basename(existing), rest);
			existing = parent;
		}
	}
	const relative = path.relative(root, path.join(existing, rest));
	return relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)
		? undefined
		: relative.split(path.sep).filter(Boolean).join('/');
}

const split = (file: string): string[] => file.split('/').filter(Boolean);

const lines = (text: string): string[] =>
	text.split(/\r?\n/).map((line) => line.trimEnd()).filter(Boolean);

function json(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		throw new SandboxError('Docker answered something BFAST cannot read.');
	}
}

function record(value: unknown): Record<string, unknown> {
	return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

async function exists(file: string): Promise<boolean> {
	try {
		await access(file);
		return true;
	} catch {
		return false;
	}
}

export function pause(ms: number, signal: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		const stop = (): void => {
			clearTimeout(timer);
			reject(signal.reason);
		};
		const timer = setTimeout(() => {
			signal.removeEventListener('abort', stop);
			resolve();
		}, ms);
		signal.addEventListener('abort', stop, { once: true });
	});
}
