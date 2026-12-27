// An address range for a Docker network that hides nobody from this machine.
//
// A bridge network puts a route to its whole range on the machine. Docker takes
// the next free range of its pools and avoids only what it can see: its own
// networks, and the links of this machine. Somebody connected over SSH from behind
// the default gateway is neither. Once the pools reach the range they are in,
// every answer to them goes into the bridge and their connection dies, in the
// middle of whatever they had asked for.
//
// `vscode`-free, IPv4 only: that is all Docker hands out unasked.

import { createHash } from 'crypto';
import * as dns from 'dns';
import { readFile } from 'fs/promises';
import * as os from 'os';

/** As `docker info` answers `DefaultAddressPools`. */
export interface AddressPool {
	Base: string;
	Size: number;
}

/**
 * Private, because an app may treat any other address as the Internet's, and in
 * corners few networks use. A network here is 256 addresses and not Docker's
 * 65,536, so there is little of anybody else's it could cover.
 */
const POOLS: readonly AddressPool[] = [
	{ Base: '10.213.0.0/16', Size: 24 },
	{ Base: '172.30.0.0/16', Size: 24 },
	{ Base: '192.168.224.0/19', Size: 24 }
];

export const NO_SUBNET_MESSAGE =
	'Docker has no addresses left that nobody on this machine uses. Remove networks you no longer need with `docker network rm`, or give Docker more under `default-address-pools`.';

interface Range {
	first: number;
	last: number;
	bits: number;
}

/** `10.0.0.0/8`, or one address. `undefined` for anything else, IPv6 included. */
function rangeOf(text: string): Range | undefined {
	const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?:\/(\d{1,2}))?$/.exec(text.trim());
	const parts = match?.slice(1, 5).map(Number) ?? [];
	const bits = Number(match?.[5] ?? 32);
	if (!match || bits > 32 || parts.some((part) => part > 255)) {
		return undefined;
	}
	const size = 2 ** (32 - bits);
	const address = parts.reduce((sum, part) => sum * 256 + part, 0);
	const first = Math.floor(address / size) * size;
	return { first, last: first + size - 1, bits };
}

const addressOf = (value: number): string =>
	[24, 16, 8, 0].map((shift) => Math.floor(value / 2 ** shift) % 256).join('.');

/**
 * A range none of `taken` is in, or `undefined` when there is none. `seed` is
 * where in a pool to start looking, so that two callers who cannot see each
 * other's choice yet do not make the same one.
 */
export function freeSubnet(
	taken: readonly string[],
	seed: number,
	pools: readonly AddressPool[] = POOLS
): string | undefined {
	const used = taken.flatMap((entry) => rangeOf(entry) ?? []);
	for (const { Base, Size } of pools) {
		const pool = rangeOf(Base);
		if (!pool || !(Size >= pool.bits && Size <= 30)) {
			continue;
		}
		const count = 2 ** (Size - pool.bits);
		const size = 2 ** (32 - Size);
		for (let i = 0; i < count; i++) {
			const first = pool.first + ((seed + i) % count) * size;
			if (!used.some((range) => range.first <= first + size - 1 && first <= range.last)) {
				return `${addressOf(first)}/${Size}`;
			}
		}
	}
	return undefined;
}

/** A place to start looking that is the same for the same name, and spread out over names. */
export const seedOf = (name: string): number =>
	parseInt(createHash('sha256').update(name).digest('hex').slice(0, 8), 16);

/** Those of `addresses` that are in one of `ranges`. */
export function within(addresses: readonly string[], ranges: readonly string[]): string[] {
	const places = ranges.flatMap((entry) => rangeOf(entry) ?? []);
	return addresses.filter((entry) => {
		const address = rangeOf(entry);
		return address && places.some((place) => place.first <= address.first && address.last <= place.last);
	});
}

export interface AddressesHere {
	/** This machine's own, and where its routes lead. Docker keeps clear of these by itself. */
	here: string[];
	/** Its name servers, and whoever is connected to it right now. Docker does not look at them. */
	others: string[];
}

/** Every address a new network must not cover, `undefined` where that cannot be seen. */
export async function addressesInUse(): Promise<string[] | undefined> {
	const addresses = await addressesHere();
	return addresses && [...addresses.here, ...addresses.others];
}

/**
 * `undefined` where Docker runs in a machine of its own, as on macOS and Windows:
 * its networks are no routes here, and what it must avoid cannot be seen.
 */
export async function addressesHere(): Promise<AddressesHere | undefined> {
	if (process.platform !== 'linux') {
		return undefined;
	}
	const [routes, ...connections] = await Promise.all(
		['route', 'tcp', 'tcp6'].map((name) => readFile(`/proc/net/${name}`, 'latin1').catch(() => ''))
	);
	return {
		here: [
			...Object.values(os.networkInterfaces()).flatMap((entries) =>
				(entries ?? []).flatMap((entry) => (entry.family === 'IPv4' && entry.cidr ? [entry.cidr] : []))
			),
			...routesOf(routes)
		],
		others: [
			...dns.getServers(),
			// Whoever started the server this runs in. They may be on their way back.
			...(process.env.SSH_CONNECTION ?? '').split(' '),
			...connections.flatMap(peersOf)
		]
	};
}

/** The ranges `/proc/net/route` leads to, without the default route, which leads everywhere. */
export function routesOf(table: string): string[] {
	return rows(table).flatMap(([, destination, , , , , , mask]) => {
		const bits = (hexAddress(mask) ?? '')
			.split('.')
			.map((part) => Number(part).toString(2).replace(/0/g, '').length)
			.reduce((sum, ones) => sum + ones, 0);
		const base = hexAddress(destination);
		return base && bits > 0 ? [`${base}/${bits}`] : [];
	});
}

/** Who is at the other end of each open connection in `/proc/net/tcp` or `tcp6`. */
export function peersOf(table: string): string[] {
	const peers = rows(table).flatMap(([, , remote, state]) => {
		// A server that listens on IPv6 has its IPv4 callers in `tcp6`, behind this prefix.
		const address = remote?.split(':')[0].replace(/^0{16}FFFF0000(?=.{8}$)/i, '');
		return state === '01' ? (hexAddress(address) ?? []) : [];
	});
	return [...new Set(peers)];
}

const rows = (table: string): string[][] =>
	table
		.split('\n')
		.slice(1)
		.map((line) => line.trim().split(/\s+/));

/** `0540A8C0` is 192.168.64.5: the kernel prints the bytes the way it holds them. */
function hexAddress(hex: string | undefined): string | undefined {
	return hex && /^[0-9a-f]{8}$/i.test(hex)
		? [6, 4, 2, 0].map((at) => parseInt(hex.slice(at, at + 2), 16)).join('.')
		: undefined;
}
