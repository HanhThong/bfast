// Which addresses a compose stack's networks get, when Docker must not choose.
//
// `freeSubnet.ts` says why it matters: a new network can cover the person who is
// connected to this machine and cut them off. For a stack the user wrote there is
// more to mind than for a copy of BFAST's own, so this steps in only when
// somebody could be covered, and leaves every other stack to Docker as before.
//
// Two facts about Compose shape it, both tried on 5.8. A network whose addresses
// differ from the ones asked for is **removed and made again, with every container
// on it stopped**. So a network that exists keeps what it has, and one BFAST chose
// for says so in a label: the next `up` asks for the same again, whoever is
// connected by then. And a file may come in on stdin (`--file -`), so nothing is
// written into the user's repository.
//
// `vscode`-free, the process runner injected.

import {
	addressesHere,
	freeSubnet,
	NO_SUBNET_MESSAGE,
	seedOf,
	within,
	type AddressPool
} from './freeSubnet';
import type { ProcessRunner, RunningProcess } from './runProcess';

/** On a network BFAST chose the addresses of: which ones. */
const SUBNET_LABEL = 'bfast.subnet';
const PROJECT_LABEL = 'com.docker.compose.project';
const IDLE_MS = 30_000;

/** What Docker gives away when nobody set `default-address-pools`. */
const DOCKER_POOLS: readonly AddressPool[] = [
	{ Base: '172.16.0.0/12', Size: 16 },
	{ Base: '192.168.0.0/16', Size: 20 }
];

export interface ComposeStack {
	runner: ProcessRunner;
	project: string;
	files: readonly string[];
	cwd: string;
	env: NodeJS.ProcessEnv;
	/** So that a cancel reaches the questions asked here too. */
	track?: (child: RunningProcess) => void;
	/** Injected by tests, whose machine must not decide them. */
	addresses?: typeof addressesHere;
}

export interface NetworkOverride {
	/** A compose file, for `--file -`. */
	file: string;
	/** One line for the log. */
	note: string;
}

/** Nothing is left to choose from. The message is the whole of what the user is told. */
export class NoSubnetError extends Error {
	constructor() {
		super(NO_SUBNET_MESSAGE);
		this.name = 'NoSubnetError';
	}
}

type Json = Record<string, unknown>;
type Ask = (args: string[]) => Promise<string>;

/**
 * The file to layer over a stack's own for `up`, or `undefined` when Docker may
 * choose. A question that fails is no reason to stop: `up` asks Docker the same
 * and says what is wrong with it.
 */
export async function networkOverride(stack: ComposeStack): Promise<NetworkOverride | undefined> {
	const addresses = await (stack.addresses ?? addressesHere)();
	if (!addresses) {
		return undefined;
	}
	const ask: Ask = async (args) => {
		const child = stack.runner({
			executable: 'docker',
			args,
			cwd: stack.cwd,
			env: stack.env,
			idleTimeoutMs: IDLE_MS
		});
		stack.track?.(child);
		return (await child.completed).stdout;
	};

	let pools: AddressPool[] | undefined;
	let networks: Json[];
	let declared: Json;
	let atRisk: string[];
	try {
		pools = await dockerPools(ask);
		networks = await dockerNetworks(ask);
		// Docker keeps clear of this machine's own links by itself.
		const elsewhere = addresses.others.filter((address) => within([address], addresses.here).length === 0);
		atRisk = within(elsewhere, (pools ?? DOCKER_POOLS).map(({ Base }) => Base));
		const chosenBefore = networks.some(
			(network) => labelsOf(network)[PROJECT_LABEL] === stack.project && labelsOf(network)[SUBNET_LABEL]
		);
		if (atRisk.length === 0 && !chosenBefore) {
			return undefined;
		}
		const files = stack.files.flatMap((file) => ['--file', file]);
		declared = object(
			object(JSON.parse(await ask(['compose', '-p', stack.project, ...files, 'config', '--format', 'json']))).networks
		);
	} catch {
		return undefined;
	}

	const taken = [...addresses.here, ...addresses.others, ...networks.flatMap(subnetsOf)];
	const chosen: [string, string][] = [];
	for (const [key, value] of Object.entries(declared)) {
		const network = object(value);
		if (!isOpen(network)) {
			continue;
		}
		const made = networks.find(({ Name }) => Name === network.name);
		if (made) {
			const before = labelsOf(made)[SUBNET_LABEL];
			if (typeof before === 'string') {
				chosen.push([key, before]);
			}
			continue;
		}
		if (atRisk.length > 0) {
			const subnet = freeSubnet(taken, seedOf(`${stack.project}/${key}`), pools);
			if (!subnet) {
				throw new NoSubnetError();
			}
			taken.push(subnet);
			chosen.push([key, subnet]);
		}
	}
	if (chosen.length === 0) {
		return undefined;
	}
	return {
		file: JSON.stringify({
			networks: Object.fromEntries(
				chosen.map(([key, subnet]) => [
					key,
					{ labels: { [SUBNET_LABEL]: subnet }, ipam: { config: [{ subnet }] } }
				])
			)
		}),
		note: `Networks kept clear of whoever is connected to this machine: ${chosen
			.map(([key, subnet]) => `${key} ${subnet}`)
			.join(', ')}`
	};
}

/** Every network Docker has. Asked twice when one went away between the two questions. */
export async function dockerNetworks(ask: Ask): Promise<Json[]> {
	const read = async (): Promise<Json[]> => {
		const ids = (await ask(['network', 'ls', '-q'])).split(/\s+/).filter(Boolean);
		return ids.length === 0 ? [] : (JSON.parse(await ask(['network', 'inspect', ...ids])) as Json[]);
	};
	return read().catch(read);
}

/** The pools an administrator gave Docker, or `undefined` for its own. */
export async function dockerPools(ask: Ask): Promise<AddressPool[] | undefined> {
	const pools = JSON.parse(await ask(['info', '--format', '{{json .DefaultAddressPools}}'])) as unknown;
	return Array.isArray(pools) && pools.length > 0 ? (pools as AddressPool[]) : undefined;
}

export function subnetsOf(network: Json): string[] {
	const configs = object(network.IPAM).Config;
	return (Array.isArray(configs) ? configs : []).map((config) => String(object(config).Subnet));
}

/** Whether the user left a network's addresses to Docker, and they are routes of this machine. */
function isOpen(network: Json): boolean {
	const { config } = object(network.ipam) as { config?: unknown };
	return (
		!network.external &&
		// With IPv6 on, older engines want a range for that as well.
		!network.enable_ipv6 &&
		(network.driver === undefined || network.driver === 'bridge') &&
		!(Array.isArray(config) && config.length > 0)
	);
}

const labelsOf = (network: Json): Json => object(network.Labels);

function object(value: unknown): Json {
	return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Json) : {};
}
