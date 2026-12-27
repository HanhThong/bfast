// The Isolated VM mode of a Security Audit: the same sealed copy as Local Docker
// makes, inside a virtual machine that holds the agents too.
// docs/audit/isolated-vm.md is the spec, in the order of this file.
//
// It is a `SandboxEngine`, so an audit goes through the same steps in both modes
// and everything around it stays one piece of code. What it has on top is what
// Local Docker has no need for: putting the agents in, and getting results out.
//
// `vscode`-free.

import { mkdir, mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { errorMessage } from '../../platform/errors';
import type { ProcessRunner } from '../../platform/runProcess';
import type { VmState } from '../auditView';
import { gitLine } from '../reviewTarget';
import { sourceVolume } from '../sandbox/composeCopy';
import {
	ATTACKER_IMAGE,
	buildSandbox,
	listen,
	listSandboxes,
	projectName,
	removeSandbox,
	SandboxError,
	type Listener,
	type Sandbox,
	type SandboxRequest,
	type SandboxStep
} from '../sandbox/sandboxRunner';
import {
	INTERNET_PROBES,
	machineProbes,
	METADATA_PROBE,
	parseProbeAnswer,
	PROBE_PROGRAM,
	sealVerdict,
	type Probe,
	type ProbeAnswer,
	type SealVerdict
} from '../sandbox/sealCheck';
import { docker, hasDisk, Machine, machineRefusal, makeDisk, removeDisks, type MachineDeps, type MachineSize } from './machine';
import { isSame, parseListing, ResultFiles } from './results';

/** Paths inside the machine, the same for every audit. The request names them. */
export const INSIDE = {
	source: '/audit/source',
	run: '/audit/run',
	skill: '/audit/skill',
	request: '/audit/run/prompt.md',
	script: '/audit/bin/sandbox.cjs'
} as const;

const CLAUDE = 'https://api.anthropic.com';
const DOOR = 'bfast-door';
const AGENTS = 'bfast-agent';
/** Commits the agents see of the past: the skill looks for defects that were fixed before. */
const HISTORY = 200;
const PULL_EVERY_MS = 2_000;
const ASK_AGAIN_MS = 30_000;

export interface TerminalRequest {
	name: string;
	executable: string;
	args: string[];
}

export interface IsolatedVmDeps {
	runner: ProcessRunner;
	/** Absolute paths, as shipped: `audit/vm`, and `sandbox.cjs`. */
	folder: string;
	sandboxScript: string;
	/** The Anthropic API key Claude works with. Read when an audit is handed over, and never kept. */
	apiKey(): Promise<string | undefined>;
	size(): MachineSize;
	openTerminal(terminal: TerminalRequest): void;
	/** Injected by a trial that has a stand-in for Claude. Never a setting: it is where the key goes. */
	claude?: string;
}

/** What goes into the machine with the agents. */
export interface HandOver {
	prompt: string;
	sentence: string;
	/** The folder whose history they may read. */
	checkout: string;
	skillFolder: string;
	workspace: string;
	/** How many agents it may start. */
	maxAgents: number;
}

/** What was brought out of one machine. */
interface Results {
	files: ResultFiles;
	/** When it was last looked at. */
	at: number;
	/** The look that is going on, or the last one. */
	look: Promise<unknown>;
}

export class IsolatedVm {
	private readonly machines = new Map<string, Machine>();
	private readonly results = new Map<string, Results>();
	private looked: { refusal: string | undefined; firstTime: boolean; at: number } | undefined;
	private looking = false;

	constructor(private readonly deps: IsolatedVmDeps) {}

	/** What is known of it now. `changed` is called once more is. */
	async state(changed: () => void): Promise<VmState> {
		// Asked again after a no, since Docker may only have been off. Not at once: `changed` leads back here.
		const old = this.looked?.refusal !== undefined && Date.now() - this.looked.at > ASK_AGAIN_MS;
		if (!this.looking && (!this.looked || old)) {
			this.looking = true;
			void Promise.all([machineRefusal(this.machineDeps()), hasDisk(this.machineDeps())])
				.then(
					([refusal, ready]) => ({ refusal, firstTime: !ready }),
					(error: unknown) => ({ refusal: errorMessage(error), firstTime: true })
				)
				.then((found) => {
					this.looked = { ...found, at: Date.now() };
					this.looking = false;
					changed();
				});
		}
		const apiKey = await this.deps.apiKey();
		return {
			checking: this.looked === undefined,
			firstTime: this.looked?.firstTime ?? false,
			...(this.looked?.refusal ? { refusal: this.looked.refusal } : {}),
			hasKey: apiKey !== undefined
		};
	}

	/** Makes a machine with a sealed copy in it, or rolls the one there back to how it was before anything ran. */
	async build(
		request: SandboxRequest,
		onStep: (step: SandboxStep) => void,
		signal: AbortSignal,
		log: (line: string) => void
	): Promise<Sandbox> {
		const { source } = request;
		if (source.kind === 'sandbox') {
			log('Rolling the virtual machine back to before the first attack');
			const there = this.machine(source.id);
			await there.requireLocked();
			await there.rollBack(signal);
			return { id: source.id, entry: '', digest: source.digest, services: [] };
		}
		const deps = this.machineDeps(log);
		const machine = new Machine(deps, request.id);
		this.machines.set(request.id, machine);
		let here: Listener | undefined;
		try {
			if (!(await hasDisk(deps))) {
				onStep('disk');
				await makeDisk(deps, signal);
				this.looked = this.looked && { ...this.looked, firstTime: false };
			}
			onStep('machine');
			await machine.start(request.workspace, this.deps.size(), signal);
			log('Debian is up, and its Docker answers');

			here = await listen();
			const probes = [...machineProbes(here.addresses, here.port), ...OUTSIDE_PROBES, METADATA_PROBE];
			// An ordinary container shows that each of these can be reached at all.
			const ordinary = await probe((args, stdin) => docker(deps, args, { stdin, signal }), 'bridge', probes);
			// Without the name: the machine would remember it, and answer it with no network at all.
			const open = await probe(
				(args, stdin) => machine.docker(args, { stdin, signal }),
				'host',
				probes.filter(({ target }) => !('lookup' in target))
			);

			const sandbox = await buildSandbox(
				{
					runner: this.deps.runner,
					log,
					dockerHost: await machine.host(),
					listen: () => listenInside(machine),
					// Its networks are no routes of this computer, so nobody can be cut off.
					inUse: async () => undefined
				},
				{ ...request, journal: undefined, agents: undefined },
				onStep,
				signal
			);

			onStep('lock');
			await machine.lock(signal);
			const locked = await probe((args, stdin) => machine.docker(args, { stdin, signal }), 'host', probes);
			const verdict = isolationVerdict(probes, ordinary, open, locked);
			if (!verdict.sealed) {
				throw new SandboxError(verdict.message);
			}
			log('The virtual machine has no network, and reaches nothing');
			await machine.keep(signal);
			return sandbox;
		} catch (error) {
			this.forget(request.id);
			await removeSandbox({ runner: this.deps.runner }, request.id).catch((failure) =>
				log(`The virtual machine could not be removed: ${errorMessage(failure)}`)
			);
			signal.throwIfAborted();
			throw error instanceof SandboxError ? error : new SandboxError(errorMessage(error));
		} finally {
			here?.close();
		}
	}

	/** Puts the agents in, with the request, the skill, the history and the one door to the copy. */
	async handOver(id: string, input: HandOver, signal: AbortSignal): Promise<void> {
		const machine = this.machine(id);
		const apiKey = await this.deps.apiKey();
		if (!apiKey) {
			throw new Error(NO_API_KEY);
		}
		await machine.requireLocked();
		const stage = await mkdtemp(path.join(os.tmpdir(), 'bfast-audit-'));
		try {
			const put = async (file: string, text: string | Buffer, mode = 0o644): Promise<void> => {
				const target = path.join(stage, 'audit', ...file.split('/'));
				await mkdir(path.dirname(target), { recursive: true });
				await writeFile(target, text, { mode });
			};
			const shipped = (file: string): Promise<Buffer> => readFile(path.join(this.deps.folder, file));
			await put('door/door.cjs', await shipped('door.cjs'));
			await put('door/files.cjs', await shipped('files.cjs'));
			await put('door/sandbox.cjs', await readFile(this.deps.sandboxScript));
			await put('bin/sandbox.cjs', await shipped('client.cjs'));
			await put('bin/relay.cjs', await shipped('relay.cjs'));
			await put('bin/start.sh', await shipped('start.sh'), 0o755);
			await put('bin/tmux.conf', await shipped('tmux.conf'));
			await put('bin/sentence', input.sentence);
			await put('bin/agent-limit.cjs', await shipped('agent-limit.cjs'));
			await put('bin/managed-settings.json', JSON.stringify(managedSettings(input.maxAgents)));
			await put('run/prompt.md', input.prompt);
			await put('claude/.claude.json', JSON.stringify(FIRST_START));
			await put('claude/settings.json', JSON.stringify(AGENT_SETTINGS));

			const run = (...args: string[]): Promise<string> => machine.docker(args, { signal });
			await run(
				...['run', '-d', '--name', DOOR, '--restart', 'always', '--network', 'host'],
				...['-v', '/var/run/docker.sock:/var/run/docker.sock', '-v', '/audit:/audit'],
				...['-v', `${sourceVolume(projectName(id))}:/source`, 'bfast-door', 'sh', '-c'],
				'until [ -e /audit/door/go ]; do sleep 0.1; done; exec node /audit/door/door.cjs'
			);
			await run('cp', `${path.join(stage, 'audit')}/.`, `${DOOR}:/audit`);
			await run('cp', `${input.skillFolder}/.`, `${DOOR}:/audit/skill`);
			if (await copyHistory(this.deps.runner, input.checkout, path.join(stage, 'history'), signal)) {
				await run('cp', path.join(stage, 'history', '.git'), `${DOOR}:/source/.git`);
			}
			await run('exec', DOOR, 'sh', '-c', SETTLE);

			await run(
				...['run', '-d', '--init', '--name', AGENTS, '--restart', 'always', '--network', 'none'],
				...['--user', '2000:1000', '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges'],
				...['--pids-limit', '1024', '--tmpfs', '/tmp:size=1g,mode=1777', '--tmpfs', '/home/agent:size=256m,uid=2000,mode=0700'],
				...['-v', `${sourceVolume(projectName(id))}:${INSIDE.source}:ro`],
				...['-v', '/audit/run:/audit/run', '-v', '/audit/journal:/audit/run/sandbox:ro', '-v', '/audit/claude:/audit/claude'],
				...['-v', '/audit/skill:/audit/skill:ro', '-v', '/audit/bin:/audit/bin:ro', '-v', '/audit/sockets:/run/bfast:ro'],
				...['-v', '/audit/bin/managed-settings.json:/etc/claude-code/managed-settings.json:ro'],
				...['bfast-agent', 'node', '/audit/bin/relay.cjs']
			);
			await machine.openGate(input.workspace, apiKey, this.deps.claude ?? CLAUDE, signal);
			// The agents are in, and it is still as closed as it was checked to be.
			await machine.requireLocked();
		} finally {
			await rm(stage, { recursive: true, force: true, maxRetries: 3 });
		}
	}

	/** Ends its line to Claude. The machine and what is in it stay, for what was written to be read. */
	async cutOff(id: string): Promise<void> {
		await this.machine(id).closeGate();
	}

	/** Opens a terminal on Claude Code in there. Again after it was closed: it runs on without one. */
	open(id: string, label: string): void {
		this.deps.openTerminal({
			name: `Claude Code in the VM — ${label}`,
			executable: 'docker',
			args: [
				...['exec', '-it', this.machine(id).name, 'bfast-vm', 'ssh', '-tt'],
				`docker exec -it -e TERM ${AGENTS} /audit/bin/start.sh`
			]
		});
	}

	/**
	 * Brings what was written in there to the run's folder: a look's worth of it,
	 * or with `now` all there is. Answers what stays there, being too big.
	 */
	pull(id: string, folder: string, { now = false } = {}): Promise<readonly string[]> {
		const known = this.results.get(id) ?? { files: new ResultFiles(folder), at: 0, look: Promise.resolve() };
		this.results.set(id, known);
		// One after another: each goes on from what the one before has written down.
		const look = known.look
			.catch(() => undefined)
			.then(async () => {
				if (now || Date.now() - known.at >= PULL_EVERY_MS) {
					await this.look(this.machine(id), known.files, now);
					known.at = Date.now();
				}
				return known.files.leftOut;
			});
		known.look = look;
		return look;
	}

	private async look(machine: Machine, files: ResultFiles, everything: boolean): Promise<void> {
		let listing = parseListing(
			await machine.docker(['exec', DOOR, 'node', '/audit/door/files.cjs', 'list']).catch(async (error: unknown) => {
				// What `docker` says is that a socket does not answer, which is not why.
				await machine.requireRunning();
				throw error;
			})
		);
		do {
			const wanted = files.wanted(listing);
			if (wanted.length === 0) {
				return;
			}
			const answer = await machine.docker(['exec', '-i', DOOR, 'node', '/audit/door/files.cjs', 'read'], {
				stdin: JSON.stringify(wanted)
			});
			const came = await files.take(listing, wanted, answer);
			// What did not come is gone, or is being written. It must not hold up what is behind it.
			const missed = wanted.filter((entry) => !came.some((one) => isSame(one, entry)));
			listing = listing.filter((entry) => !missed.some((one) => isSame(one, entry)));
		} while (everything);
	}

	/** What `sandbox.cjs` needs to work on the copy in there from here. */
	async environment(id: string, journal: string): Promise<NodeJS.ProcessEnv> {
		return { DOCKER_HOST: await this.machine(id).host(), BFAST_AUDIT_JOURNAL: journal };
	}

	/** Lets go of a machine that is about to be removed: what removes any sealed copy removes it. */
	forget(id: string): void {
		this.machines.get(id)?.close();
		this.machines.delete(id);
		this.results.delete(id);
	}

	/** Deletes the disk audits start from. Refused while a machine stands on it. */
	async removeDisk(workspace: string): Promise<void> {
		if ((await listSandboxes({ runner: this.deps.runner }, workspace)).length > 0) {
			throw new Error('An audit is using it. End that audit first.');
		}
		await removeDisks(this.machineDeps());
		this.looked = undefined;
	}

	dispose(): void {
		for (const machine of this.machines.values()) {
			machine.close();
		}
		this.machines.clear();
	}

	private machine(id: string): Machine {
		let machine = this.machines.get(id);
		if (!machine) {
			// One that a window before this one made.
			machine = new Machine(this.machineDeps(), id);
			this.machines.set(id, machine);
		}
		return machine;
	}

	private machineDeps(log?: (line: string) => void): MachineDeps {
		return { runner: this.deps.runner, folder: this.deps.folder, ...(log ? { log } : {}) };
	}
}

/** The copy's own check looks another name up in there, before this one. */
const OUTSIDE_PROBES: readonly Probe[] = INTERNET_PROBES.map((entry) =>
	'lookup' in entry.target ? { ...entry, target: { lookup: 'example.org' } } : entry
);

export const NO_API_KEY =
	'An Isolated VM needs an Anthropic API key. Make one in the Claude Console, then run “BFAST: Set API Key for Isolated VM”.';

/** Claude Code asks these the first time, and nobody is there to answer. The machine is the reason they are safe. */
const FIRST_START = {
	hasCompletedOnboarding: true,
	bypassPermissionsModeAccepted: true,
	projects: { [INSIDE.source]: { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true } }
};

const AGENT_SETTINGS = { skipDangerousModePermissionPrompt: true };

/** Settings nobody in there can change. A deny and a hook count in every permission mode. */
export function managedSettings(maxAgents: number): object {
	return {
		permissions: {
			deny: [
				// Both work on Anthropic's side, so the gate would turn them away: better they are not offered.
				...['WebFetch', 'WebSearch'],
				// Both start agents that the hook below does not see.
				...['Workflow', 'Bash(claude *)']
			]
		},
		hooks: {
			PreToolUse: [
				{
					matcher: 'Agent|Task',
					hooks: [{ type: 'command', command: `node /audit/bin/agent-limit.cjs ${maxAgents}` }]
				}
			]
		}
	};
}

/** Who owns what in there: 2000 is the agents' user. */
const SETTLE = [
	'cd /audit',
	'mkdir -p run/agents run/sandbox journal claude sockets',
	'chown -R 2000:1000 run journal claude',
	'chmod -R u=rwX,go=rX bin skill door',
	'chmod 755 bin/start.sh && chmod 2775 run run/agents',
	// git reads a repository only for the one who owns it.
	'chown 2000:1000 /source && if [ -e /source/.git ]; then chown -R 2000:1000 /source/.git; fi',
	'touch door/go'
].join(' && ');

/**
 * Whether the machine is isolated. Each probe got through from an ordinary
 * container, or failing from the machine would prove nothing; an address of this
 * computer never answered the machine, not even while it had the Internet; and
 * now nothing does.
 */
export function isolationVerdict(
	probes: readonly Probe[],
	ordinary: ProbeAnswer | undefined,
	open: ProbeAnswer | undefined,
	locked: ProbeAnswer | undefined
): SealVerdict {
	const leak = probes.find((entry) => entry.group === 'machine' && open?.open.includes(entry.name));
	if (leak) {
		return { sealed: false, kind: 'open', message: `The virtual machine reached ${leak.name} while your stack was built.` };
	}
	// It always has a route: to QEMU, where it ends.
	return sealVerdict(probes, ordinary, [
		{ container: 'the virtual machine', answer: locked && { ...locked, routes: 0 } }
	]);
}

async function probe(
	run: (args: string[], stdin: string) => Promise<string>,
	network: 'bridge' | 'host',
	probes: readonly Probe[]
): Promise<ProbeAnswer | undefined> {
	try {
		return parseProbeAnswer(
			await run(
				[
					...['run', '--rm', '-i', '--network', network, '--user', '65534:65534', '--read-only', '--cap-drop', 'ALL'],
					...['--security-opt', 'no-new-privileges', '--memory', '256m', ATTACKER_IMAGE],
					...['node', '--input-type=module', '-', JSON.stringify(probes)]
				],
				PROBE_PROGRAM
			)
		);
	} catch {
		return undefined;
	}
}

/** For the copy's own seal check, `this machine` is the virtual one: a listener on each of its addresses. */
async function listenInside(machine: Machine): Promise<Listener> {
	const name = 'bfast-listener';
	const port = 45_999;
	await machine.docker([
		...['run', '-d', '--name', name, '--network', 'host', ATTACKER_IMAGE, 'node', '-e'],
		`require('net').createServer((socket) => socket.on('error', () => {}).end()).listen(${port}, '0.0.0.0', () => console.log('up'))`
	]);
	const addresses = await machine.docker([
		...['exec', name, 'node', '-e'],
		"console.log(Object.values(require('os').networkInterfaces()).flat().filter((a) => a.family === 'IPv4' && !a.internal).map((a) => a.address).join(' '))"
	]);
	return {
		port,
		addresses: addresses.trim().split(' ').filter(Boolean),
		close: () => void machine.docker(['rm', '-f', name]).catch(() => undefined)
	};
}

/** The last commits of `checkout` as a repository of its own, with no word of where it came from. */
async function copyHistory(
	runner: ProcessRunner,
	checkout: string,
	to: string,
	signal: AbortSignal
): Promise<boolean> {
	const git = (cwd: string, ...args: string[]): Promise<string | undefined> => gitLine(runner, cwd, args, signal);
	const cloned = await git(
		checkout,
		...['clone', '--quiet', '--no-checkout', '--no-tags', '--single-branch', '--depth', String(HISTORY)],
		...['--template=', `file://${checkout}`, to]
	);
	if (cloned === undefined) {
		return false;
	}
	// The files come from the copy. This only tells git which of them it knows.
	await git(to, 'read-tree', 'HEAD');
	await git(to, 'remote', 'remove', 'origin');
	await rm(path.join(to, '.git', 'logs'), { recursive: true, force: true });
	return true;
}
