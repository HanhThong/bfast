// Whether a sandbox is sealed: what is tried, and what the answers mean.
// docs/audit/sandbox.md §The seal check is the spec.
//
// A probe that fails proves nothing if it would have failed anyway. So each one
// runs from a service before the network is taken away, where it must get
// through, and from every container afterwards, where it must not. One that
// never got through is "could not be checked", and that is not a pass.
//
// Pure; `sandboxRunner.ts` runs the probes.

export type ProbeGroup = 'machine' | 'internet';

export interface Probe {
	name: string;
	group: ProbeGroup;
	/** An address and port to open, or a name to look up. */
	target: { host: string; port: number } | { lookup: string };
}

/** What one container's network answered. */
export interface ProbeAnswer {
	/** The probes that got through, by name. */
	open: string[];
	/** Ways out of the network: default routes and global IPv6 addresses. */
	routes: number;
	addresses6: number;
}

/** The cloud metadata address has no control: most machines have none. An answer is still a leak. */
export const METADATA_PROBE: Probe = {
	name: 'cloud metadata',
	group: 'internet',
	target: { host: '169.254.169.254', port: 80 }
};

export const INTERNET_PROBES: readonly Probe[] = [
	{ name: 'the Internet by address', group: 'internet', target: { host: '1.1.1.1', port: 443 } },
	{ name: 'a name lookup', group: 'internet', target: { lookup: 'example.com' } }
];

/** Every address this machine can be reached at, all leading to the one listener. */
export function machineProbes(addresses: readonly string[], port: number): Probe[] {
	return [...new Set(addresses)].map((host) => ({
		name: `this machine at ${host}`,
		group: 'machine',
		target: { host, port }
	}));
}

/**
 * Runs in Node inside a container's network, the probes as JSON in `argv`.
 * Prints one `ProbeAnswer`.
 */
export const PROBE_PROGRAM = `
import net from 'node:net';
import dns from 'node:dns/promises';
import os from 'node:os';
import fs from 'node:fs';
const probes = JSON.parse(process.argv[2]);
const connect = ({ host, port }) => new Promise((done) => {
	const socket = net.connect({ host, port, timeout: 2500 });
	const end = (open) => { socket.destroy(); done(open); };
	socket.on('connect', () => end(true)).on('timeout', () => end(false)).on('error', () => end(false));
});
const lookup = (name) => Promise.race([
	dns.lookup(name).then(() => true, () => false),
	new Promise((done) => setTimeout(done, 2500, false))
]);
const open = (await Promise.all(probes.map(async ({ name, target }) =>
	(await (target.lookup ? lookup(target.lookup) : connect(target))) ? [name] : []))).flat();
const addresses6 = Object.values(os.networkInterfaces()).flat()
	.filter((a) => a.family === 'IPv6' && !a.internal && !a.address.startsWith('fe80')).length;
const routes = fs.readFileSync('/proc/net/route', 'utf8').trim().split('\\n').slice(1)
	.filter((line) => line.split('\\t')[1] === '00000000').length;
console.log(JSON.stringify({ open, routes, addresses6 }));
process.exit();
`;

export function parseProbeAnswer(stdout: string): ProbeAnswer | undefined {
	try {
		const raw = JSON.parse(stdout.trim().split('\n').at(-1) ?? '') as Partial<ProbeAnswer>;
		return Array.isArray(raw.open) &&
			typeof raw.routes === 'number' &&
			typeof raw.addresses6 === 'number'
			? { open: raw.open.map(String), routes: raw.routes, addresses6: raw.addresses6 }
			: undefined;
	} catch {
		return undefined;
	}
}

export type SealVerdict =
	| { sealed: true }
	/** `unchecked` is a check that could not say, and `open` one that said no. */
	| { sealed: false; kind: 'open' | 'unchecked'; message: string };

const GROUP_LABEL: Record<ProbeGroup, string> = {
	machine: 'services of this machine',
	internet: 'the Internet'
};

export function sealVerdict(
	probes: readonly Probe[],
	before: ProbeAnswer | undefined,
	after: readonly { container: string; answer: ProbeAnswer | undefined }[]
): SealVerdict {
	for (const { container, answer } of after) {
		if (!answer) {
			return unchecked(`BFAST could not test the network of ${container}`);
		}
		if (answer.open.length > 0) {
			return { sealed: false, kind: 'open', message: `${container} still reaches ${answer.open[0]}.` };
		}
		if (answer.routes > 0 || answer.addresses6 > 0) {
			return { sealed: false, kind: 'open', message: `${container} still has a way out of its network.` };
		}
	}
	if (after.length === 0) {
		return unchecked('there was no container to test');
	}
	for (const group of ['machine', 'internet'] as const) {
		const controls = probes.filter((probe) => probe.group === group && probe !== METADATA_PROBE);
		if (!controls.some((probe) => before?.open.includes(probe.name))) {
			return unchecked(
				`${GROUP_LABEL[group]} could not be reached even before the network was cut off, so failing to reach them now proves nothing`
			);
		}
	}
	return { sealed: true };
}

function unchecked(why: string): SealVerdict {
	return { sealed: false, kind: 'unchecked', message: `The seal could not be checked: ${why}.` };
}
