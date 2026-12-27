// One Isolated VM: a container that runs QEMU, the machine in it, and the gate
// beside it. docs/audit/isolated-vm.md is the spec.
//
// All of it is Docker's, with the label every sealed copy has, so what lists and
// removes a copy lists and removes a machine too. Nothing is installed on this
// computer, nothing of it is mounted, and no port is opened on it.
//
// `vscode`-free.

import { createHash } from 'crypto';
import { readFile } from 'fs/promises';
import * as path from 'path';
import { errorMessage } from '../../platform/errors';
import { ProcessError, summariseStderr, type ProcessRunner } from '../../platform/runProcess';
import { AUDIT_LABEL } from '../sandbox/composeCopy';
import { ATTACKER_IMAGE, dockerEnvironment, pause, projectName, SandboxError } from '../sandbox/sandboxRunner';
import { openTunnel, type Tunnel } from './tunnel';

/** On what is kept between audits: the image QEMU runs in, and the disk. */
export const MACHINE_LABEL = 'bfast.vm';

/** What decides the disk. Change one of these, and the next audit makes a new one, which takes minutes. */
const DISK_FILES = ['provision.sh', 'user-data', 'agent.Dockerfile'];
/** What the image has besides. It is made again in seconds. */
const IMAGE_FILES = [...DISK_FILES, 'host.Dockerfile', 'host.sh', 'qemu.sh'];

/** Space a machine may need while it builds a stack. */
const MIN_FREE_GB = 12;
const BOOT_MS = 3 * 60_000;
const PROVISION_IDLE_MS = 15 * 60_000;
const DOCKER_IDLE_MS = 5 * 60_000;
/** What `docker` may answer, in characters: a file of 32 MB fits. The one in there belongs to whoever took the machine over. */
const MOST_ANSWER = 64 * 1024 * 1024;
const SNAPSHOT = 'ready';

export interface MachineDeps {
	runner: ProcessRunner;
	/** Absolute path of `audit/vm`, as shipped. */
	folder: string;
	log?: (line: string) => void;
}

export interface MachineSize {
	cpus: number;
	memoryGb: number;
}

/** What Docker keeps between audits. */
interface Kept {
	image: string;
	volume: string;
}

export interface DockerOptions {
	/** The machine's Docker rather than this computer's. */
	host?: string;
	stdin?: string;
	signal?: AbortSignal;
	idleMs?: number;
	onLine?: (line: string) => void;
}

/** `docker`, answering what it printed. Rejects with a `SandboxError` that a user can read. */
export async function docker(
	deps: Pick<MachineDeps, 'runner'>,
	args: string[],
	{ host, stdin, signal, idleMs = DOCKER_IDLE_MS, onLine }: DockerOptions = {}
): Promise<string> {
	signal?.throwIfAborted();
	const running = deps.runner({
		executable: 'docker',
		args,
		env: { ...dockerEnvironment(), ...(host ? { DOCKER_HOST: host } : {}) },
		idleTimeoutMs: idleMs,
		maxBufferedOutput: MOST_ANSWER,
		...(stdin === undefined ? {} : { stdin }),
		...(onLine
			? { onOutput: (chunk) => chunk.split(/\r?\n/).filter((line) => line.trim()).forEach(onLine) }
			: {})
	});
	const stop = (): void => running.cancel();
	signal?.addEventListener('abort', stop, { once: true });
	try {
		return (await running.completed).stdout;
	} catch (error) {
		signal?.throwIfAborted();
		if (error instanceof ProcessError && error.code === 'not-installed') {
			throw new SandboxError('Docker is not installed, or not on the PATH.');
		}
		const stderr = error instanceof ProcessError ? error.result?.stderr : undefined;
		throw new SandboxError(stderr?.trim() ? summariseStderr(stderr) : errorMessage(error));
	} finally {
		signal?.removeEventListener('abort', stop);
	}
}

/** The locked-down way every helper of ours runs. */
const CONFINED = ['--cap-drop', 'ALL', '--security-opt', 'no-new-privileges'];

export const machineName = (id: string): string => `${projectName(id)}-machine`;
export const gateName = (id: string): string => `${projectName(id)}-gate`;

const labels = (id: string, workspace: string): string[] => [
	...['--label', `${AUDIT_LABEL}=${id}`],
	...['--label', `${AUDIT_LABEL}.workspace=${workspace}`]
];

async function kept({ folder }: Pick<MachineDeps, 'folder'>): Promise<Kept> {
	const keyOf = async (files: readonly string[]): Promise<string> => {
		const hash = createHash('sha256');
		for (const file of files) {
			hash.update(await readFile(path.join(folder, file)));
		}
		return hash.digest('hex').slice(0, 12);
	};
	return {
		image: `bfast-vm-host:${await keyOf(IMAGE_FILES)}`,
		volume: `bfast-vm-disk-${await keyOf(DISK_FILES)}`
	};
}

const KEPT_LABEL = ['--label', `${MACHINE_LABEL}=1`];

/** The image is cheap and changes with BFAST, so it is made whenever it is not there. */
async function makeImage(deps: MachineDeps, image: string, signal?: AbortSignal): Promise<void> {
	try {
		await docker(deps, ['image', 'inspect', '--format', '{{.Id}}', image], { signal });
	} catch {
		signal?.throwIfAborted();
		deps.log?.('Building the container the machine runs in');
		await docker(
			deps,
			['build', '-q', ...KEPT_LABEL, '-t', image, '-f', path.join(deps.folder, 'host.Dockerfile'), deps.folder],
			{ signal, idleMs: PROVISION_IDLE_MS }
		);
	}
}

/** Why no machine can run here, or `undefined`. It starts a container, so it is not asked often. */
export async function machineRefusal(deps: MachineDeps, signal?: AbortSignal): Promise<string | undefined> {
	let about: string;
	try {
		about = await docker(deps, ['info', '--format', '{{.OSType}} {{.Architecture}}'], { signal, idleMs: 20_000 });
	} catch (error) {
		return errorMessage(error);
	}
	if (!/^linux (x86_64|amd64)\s*$/.test(about)) {
		return `An Isolated VM needs Docker on a 64-bit Intel or AMD Linux machine. This one is ${about.trim() || 'unknown'}.`;
	}
	try {
		await docker(
			deps,
			[...['run', '--rm', '--network', 'none', ...CONFINED, '--device', '/dev/kvm'], ATTACKER_IMAGE, 'true'],
			{ signal }
		);
		return undefined;
	} catch (error) {
		signal?.throwIfAborted();
		return /\/dev\/kvm/.test(errorMessage(error))
			? 'This machine has no KVM (/dev/kvm), which a virtual machine needs. On a rented or virtual server, nested virtualization has to be switched on by whoever runs it.'
			: errorMessage(error);
	}
}

/** Whether the disk every audit starts from is there. */
export async function hasDisk(deps: MachineDeps): Promise<boolean> {
	const { volume } = await kept(deps);
	try {
		// Asked first: mounting a volume that is not there would make it.
		await docker(deps, ['volume', 'inspect', '--format', '{{.Name}}', volume]);
		await docker(deps, [
			...['run', '--rm', '--network', 'none', ...CONFINED, '-v', `${volume}:/base:ro`],
			...[ATTACKER_IMAGE, 'test', '-e', '/base/ready']
		]);
		return true;
	} catch {
		return false;
	}
}

/** Makes the disk every audit starts from: Debian, Docker and Claude Code. Once, and again after an update. */
export async function makeDisk(deps: MachineDeps, signal: AbortSignal): Promise<void> {
	const { image, volume } = await kept(deps);
	const name = `${volume}-maker`;
	const { log } = deps;
	await makeImage(deps, image, signal);
	// Another window may be at it. Two on one disk would ruin it, so this one waits.
	const theirs = (await docker(deps, ['ps', '-q', '--filter', `name=^${name}$`])).trim() !== '';
	try {
		if (!theirs) {
			await docker(deps, ['rm', '-f', name]).catch(() => undefined);
			await docker(deps, ['volume', 'rm', '-f', volume]).catch(() => undefined);
			await docker(deps, ['volume', 'create', ...KEPT_LABEL, volume]);
			await docker(deps, [
				...['run', '-d', '--init', '--name', name, ...KEPT_LABEL, '--memory', '5g'],
				...(await kvm(deps, image, signal)),
				...['--tmpfs', '/tmp:size=256m,mode=1777', '--tmpfs', '/vm:mode=1777', '-v', `${volume}:/base`],
				...[image, 'bfast-vm', 'provision']
			]);
			await raiseFirewall(deps, image, name, signal);
		}
		await docker(deps, ['logs', '-f', name], {
			signal,
			idleMs: PROVISION_IDLE_MS,
			onLine: (line) => log?.(line.replace(/^BFAST: /, 'Debian: '))
		});
		const code = (await docker(deps, ['wait', name], { signal })).trim();
		if (code !== '0') {
			throw new SandboxError('The virtual machine’s disk could not be made. The log says where it stopped.');
		}
	} finally {
		if (!theirs) {
			await docker(deps, ['rm', '-f', name]).catch(() => undefined);
		}
	}
	await removeDisks(deps, [image, volume]);
}

/** Removes what earlier versions of BFAST made, or all of it. What a machine still uses stays. */
export async function removeDisks(deps: MachineDeps, but: readonly string[] = []): Promise<void> {
	const filter = ['--filter', `label=${MACHINE_LABEL}`, '--format'];
	const names = async (args: string[]): Promise<string[]> =>
		(await docker(deps, args)).split('\n').filter((name) => name && !but.includes(name));
	for (const volume of await names(['volume', 'ls', ...filter, '{{.Name}}'])) {
		await docker(deps, ['volume', 'rm', volume]).catch(() => undefined);
	}
	for (const image of await names(['image', 'ls', ...filter, '{{.Repository}}:{{.Tag}}'])) {
		await docker(deps, ['rmi', image]).catch(() => undefined);
	}
}

/** What a container needs to run a machine: the device, and the group that may open it. No capability at all. */
async function kvm(deps: MachineDeps, image: string, signal?: AbortSignal): Promise<string[]> {
	const group = await docker(
		deps,
		['run', '--rm', '--network', 'none', ...CONFINED, '--device', '/dev/kvm', image, 'stat', '-c', '%g', '/dev/kvm'],
		{ signal }
	);
	return [
		...['--network', 'bridge', '--device', '/dev/kvm', '--group-add', group.trim()],
		...['--user', '65534:65534', '--read-only', '--pids-limit', '1024', ...CONFINED]
	];
}

/** Puts the firewall up in a container's network, and only then lets it go on. */
async function raiseFirewall(deps: MachineDeps, image: string, container: string, signal?: AbortSignal): Promise<void> {
	await docker(
		deps,
		[
			...['run', '--rm', '--network', `container:${container}`, ...CONFINED],
			...['--cap-add', 'NET_ADMIN', '--cap-add', 'NET_RAW', image, 'bfast-vm', 'firewall']
		],
		{ signal }
	);
	await docker(deps, ['exec', container, 'touch', '/vm/go'], { signal });
}

export class Machine {
	private tunnel: Promise<Tunnel> | undefined;

	constructor(
		private readonly deps: MachineDeps,
		readonly id: string
	) {}

	get name(): string {
		return machineName(this.id);
	}

	/** Starts it, with the Internet and without anything of this computer. */
	async start(workspace: string, size: MachineSize, signal: AbortSignal): Promise<void> {
		const { deps, id, name } = this;
		const { image, volume } = await kept(deps);
		await makeImage(deps, image, signal);
		const own = labels(id, workspace);
		const [disk, socket] = [`${projectName(id)}-disk`, `${projectName(id)}-gate`];
		for (const made of [disk, socket]) {
			await docker(deps, ['volume', 'create', ...own, made]);
		}
		const memory = size.memoryGb * 1024;
		await docker(deps, [
			...['run', '-d', '--init', '--name', name, ...own, '--label', `${AUDIT_LABEL}.role=machine`],
			// QEMU's own share comes on top of what the machine has.
			...['--memory', `${memory + 1536}m`, '--memory-swap', `${memory + 1536}m`],
			...(await kvm(deps, image, signal)),
			...['--tmpfs', '/tmp:size=64m,mode=1777', '-v', `${volume}:/base:ro`, '-v', `${disk}:/vm`, '-v', `${socket}:/gate`],
			...[image, 'bfast-vm', 'run', String(size.cpus), String(memory)]
		]);
		const free = Number((await docker(deps, ['exec', name, 'df', '--output=avail', '-BG', '/vm'])).replace(/\D/g, ''));
		if (free < MIN_FREE_GB) {
			throw new SandboxError(
				`Docker has ${free} GB of disk left, and a virtual machine needs ${MIN_FREE_GB} GB to build your stack in.`
			);
		}
		await raiseFirewall(deps, image, name, signal);
		await this.untilUp(signal);
	}

	/** Waits until its Docker answers. */
	private async untilUp(signal?: AbortSignal): Promise<void> {
		const until = Date.now() + BOOT_MS;
		for (;;) {
			try {
				await this.docker(['version', '--format', '{{.Server.Version}}'], { signal, idleMs: 20_000 });
				return;
			} catch (error) {
				signal?.throwIfAborted();
				await this.requireRunning();
				if (Date.now() > until) {
					throw new SandboxError(`The virtual machine did not come up: ${errorMessage(error)}`);
				}
			}
			await pause(1_000, signal ?? new AbortController().signal);
		}
	}

	/** Rejects with what it said last when it stopped, and with that it is gone when it is. */
	async requireRunning(): Promise<void> {
		const state = await docker(this.deps, ['inspect', '--format', '{{.State.Running}}', this.name]).catch(() => 'gone');
		if (state.trim() === 'gone') {
			throw new SandboxError('The virtual machine is gone.');
		}
		if (state.trim() !== 'true') {
			const said = await docker(this.deps, ['logs', '--tail', '3', this.name]).catch(() => '');
			throw new SandboxError(`The virtual machine stopped. ${said.replace(/BFAST: /g, '').trim()}`.trim());
		}
	}

	/** `DOCKER_HOST` for whatever works on the Docker in there. */
	async host(): Promise<string> {
		this.tunnel ??= openTunnel(this.name, dockerEnvironment());
		return (await this.tunnel).host;
	}

	async docker(args: string[], options: Omit<DockerOptions, 'host'> = {}): Promise<string> {
		return docker(this.deps, args, { ...options, host: await this.host() });
	}

	/** Takes its network away, from the outside. There is no way back: no code here gives it one again. */
	async lock(signal?: AbortSignal): Promise<void> {
		await docker(this.deps, ['network', 'disconnect', '-f', 'bridge', this.name], { signal });
		await this.requireLocked();
	}

	/** What Docker says of the container around it, which nobody inside can change. */
	async requireLocked(): Promise<void> {
		const [about] = JSON.parse(await docker(this.deps, ['inspect', this.name])) as {
			State?: { Running?: boolean };
			HostConfig?: { Privileged?: boolean; CapAdd?: string[] | null; PortBindings?: Record<string, unknown[]> | null };
			Mounts?: { Type?: string }[];
			NetworkSettings?: { Networks?: Record<string, unknown> };
		}[];
		const wrong = !about?.State?.Running
			? 'is not running'
			: Object.keys(about.NetworkSettings?.Networks ?? {}).length > 0
				? 'still has a network'
				: about.HostConfig?.Privileged || (about.HostConfig?.CapAdd ?? []).length > 0
					? 'has rights it must not have'
					: about.Mounts?.some((mount) => mount.Type !== 'volume' && mount.Type !== 'tmpfs')
						? 'mounts something of this machine'
						: Object.values(about.HostConfig?.PortBindings ?? {}).some((ports) => ports?.length > 0)
							? 'opens a port on this machine'
							: undefined;
		if (wrong) {
			throw new SandboxError(`The virtual machine is not isolated: its container ${wrong}.`);
		}
	}

	/** Keeps the machine as it is right now, memory included. */
	async keep(signal?: AbortSignal): Promise<void> {
		await this.monitor(`savevm ${SNAPSHOT}`, signal);
	}

	/** Makes it what it was when it was kept: whatever happened since, never happened. */
	async rollBack(signal?: AbortSignal): Promise<void> {
		await this.monitor(`loadvm ${SNAPSHOT}`, signal);
		await docker(this.deps, ['exec', this.name, 'bfast-vm', 'reconnect'], { signal }).catch(() => undefined);
		// Its clock stopped with it, and a session or a certificate goes by the time.
		await this.untilUp(signal);
		await docker(this.deps, ['exec', this.name, 'bfast-vm', 'ssh', `sudo date -s @${Math.round(Date.now() / 1000)}`], {
			signal
		});
	}

	private async monitor(line: string, signal?: AbortSignal): Promise<void> {
		const answer = await docker(this.deps, ['exec', this.name, 'bfast-vm', 'monitor', line], { signal });
		const said = answer
			.split('\n')
			.map((entry) => {
				try {
					return JSON.parse(entry) as { return?: unknown; error?: { desc?: string } };
				} catch {
					return {};
				}
			})
			.map(({ return: text, error }) => error?.desc ?? (typeof text === 'string' ? text.trim() : ''))
			.find(Boolean);
		if (said) {
			throw new SandboxError(`The virtual machine could not be ${line.startsWith('save') ? 'kept' : 'rolled back'}: ${said}`);
		}
	}

	/** Starts the only way out: to Claude, with an API key that stays out here. */
	async openGate(
		workspace: string,
		apiKey: string,
		claude: string,
		signal?: AbortSignal
	): Promise<void> {
		const { deps, id } = this;
		const name = gateName(id);
		await docker(deps, ['rm', '-f', name]).catch(() => undefined);
		await docker(deps, [
			...['run', '-d', '--init', '--name', name, ...labels(id, workspace), '--label', `${AUDIT_LABEL}.role=gate`],
			...['--network', 'bridge', '--user', '65534:65534', '--read-only', ...CONFINED, '--memory', '512m', '--pids-limit', '64'],
			...['--tmpfs', '/secret:size=64k,mode=0700,uid=65534', '--log-opt', 'max-size=5m'],
			...['-v', `${projectName(id)}-gate:/gate`, '-e', `BFAST_GATE=${claude}`],
			...[ATTACKER_IMAGE, 'node', '-e', await readFile(path.join(deps.folder, 'gate.cjs'), 'utf8')]
		]);
		// By its input: a command line and a container's settings can be read by others.
		await docker(deps, ['exec', '-i', name, 'sh', '-c', 'umask 077; cat > /secret/key'], {
			signal,
			stdin: apiKey
		});
	}

	async closeGate(): Promise<void> {
		await docker(this.deps, ['rm', '-f', gateName(this.id)]);
	}

	close(): void {
		void this.tunnel?.then((tunnel) => tunnel.close(), () => undefined);
		this.tunnel = undefined;
	}
}
