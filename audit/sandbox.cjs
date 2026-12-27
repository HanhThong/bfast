#!/usr/bin/env node
'use strict';

// The one way into a Security Audit's sandbox: the command a coding agent is
// given instead of `docker`. docs/audit/sandbox.md §The script is the spec.
//
//   node sandbox.cjs <id> attack <finding> --agent <id> [--for <text>] < script
//                         run --agent <id> [--for <text>] [--in <service>] -- <command…>
//                         logs <service> --agent <id>
//                         restart <service> --agent <id>
//                         status
//
// It ships in the extension, outside the workspace, so the code under audit
// cannot change it. It has no dependency and trusts no file: a container is
// found by its label, where the journal lies is a label too, and the seal is
// checked again before every command. Only a copy in a virtual machine has no such
// label, and there the environment says it: docs/audit/isolated-vm.md §The door.

const { spawn, spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const LIMIT_S = 120;
const MAX_OUTPUT = 200_000;
const MAX_SCRIPT = 64 * 1024;
const MIN_FREE = 5 * 1024 ** 3;
const EXIT_SHOWN = 10;
const EXIT_NOT_SHOWN = 11;
/** Refused before anything ran. No command inside is likely to answer it. */
const EXIT_REFUSED = 64;

const LABEL = 'bfast.audit';
const GATEWAY = 'com.docker.network.bridge.gateway_mode_ipv4';

class Refused extends Error {}
const refuse = (message) => {
	throw new Refused(message);
};

function docker(...args) {
	const result = spawnSync('docker', args, {
		encoding: 'utf8',
		maxBuffer: 64 * 1024 * 1024,
		windowsHide: true
	});
	if (result.error) refuse(`docker could not be run: ${result.error.message}`);
	if (result.status !== 0) refuse(`docker ${args[0]} failed: ${result.stderr.trim()}`);
	return result.stdout;
}

/** Everything of this sandbox, or a refusal when it is gone or no longer sealed. */
function sandbox(id) {
	if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(id ?? '')) refuse('the first argument is not a sandbox id.');
	const ids = docker('ps', '-aq', '--no-trunc', '--filter', `label=${LABEL}=${id}`)
		.split('\n')
		.filter(Boolean);
	if (ids.length === 0) refuse('this sandbox is gone. The audit may have been ended in BFAST.');
	const containers = JSON.parse(docker('inspect', ...ids));

	const names = new Set(containers.flatMap((c) => Object.keys(c.NetworkSettings.Networks ?? {})));
	if (names.size === 0) refuse('not sealed: no network.');
	for (const network of JSON.parse(docker('network', 'inspect', ...names))) {
		if (
			!network.Internal ||
			network.Options?.[GATEWAY] !== 'isolated' ||
			network.Labels?.[LABEL] !== id
		) {
			refuse(`not sealed: the network ${network.Name}.`);
		}
	}
	for (const c of containers) {
		const host = c.HostConfig;
		if (
			c.Config.Labels?.[LABEL] !== id ||
			host.Privileged ||
			c.Mounts.some((mount) => mount.Type !== 'volume' && mount.Type !== 'tmpfs') ||
			Object.values(host.PortBindings ?? {}).some((bindings) => bindings?.length) ||
			/^(host|container:)/.test(host.NetworkMode)
		) {
			refuse(`not sealed: the container ${c.Name.slice(1)}.`);
		}
	}
	const attacker = containers.find((c) => c.Config.Labels['bfast.audit.role'] === 'attacker');
	if (!attacker?.State.Running) refuse('the attacker container is not running.');
	return { containers, attacker };
}

const serviceOf = (container) =>
	container === undefined || container.Config.Labels['bfast.audit.role'] === 'attacker'
		? undefined
		: container.Config.Labels['com.docker.compose.service'];

function service(box, name) {
	return (
		box.containers.find((c) => serviceOf(c) !== undefined && serviceOf(c) === name) ??
		refuse(
			`no service called ${JSON.stringify(name ?? '')} here. There is: ${box.containers.map(serviceOf).filter(Boolean).join(', ')}.`
		)
	);
}

/** Takes `--name value` out of the words before `--`. */
function option(words, name) {
	const end = words.indexOf('--');
	const at = words.indexOf(name);
	if (at < 0 || (end >= 0 && at > end)) return undefined;
	const [, value] = words.splice(at, 2);
	if (value === undefined || value === '--') refuse(`${name} needs a value.`);
	return value;
}

/** A finding's name as a folder: `../` in it stays a name, and one too long becomes its hash. */
function folderName(fingerprint) {
	const encoded = encodeURIComponent(fingerprint).replace(/\*/g, '%2A').replace(/^\.+/, (dots) =>
		'%2E'.repeat(dots.length)
	);
	return encoded.length <= 120
		? encoded
		: createHash('sha256').update(fingerprint).digest('hex').slice(0, 40);
}

/** The script's first comment is its title. */
function titleOf(script) {
	for (const line of script.toString('utf8').split('\n', 5)) {
		const comment = /^\s*(?:#(?!!)|\/\/)\s*(.+?)\s*$/.exec(line);
		if (comment) return comment[1].slice(0, 200);
	}
	return undefined;
}

/** The first number nobody has. Two commands at the same moment get two. */
function claim(folder, name, start = 1) {
	fs.mkdirSync(folder, { recursive: true });
	for (let n = start; ; n++) {
		try {
			return { n, file: path.join(folder, name(n)), fd: fs.openSync(path.join(folder, name(n)), 'wx') };
		} catch (error) {
			if (error.code !== 'EEXIST') throw error;
		}
	}
}

/** Where the numbering has got to, so a long journal is not probed from 1 every time. */
function lastNumber(folder) {
	try {
		return fs.readdirSync(folder).reduce((max, name) => Math.max(max, parseInt(name, 10) || 0), 0);
	} catch {
		return 0;
	}
}

function main(argv) {
	const [id, verb, ...words] = argv;
	const box = sandbox(id);

	if (verb === 'status') {
		for (const c of box.containers) {
			const health = c.State.Health ? ` (${c.State.Health.Status})` : '';
			console.log(`${serviceOf(c) ?? 'attacker'}: ${c.State.Status}${health}`);
		}
		return;
	}

	const about = option(words, '--for');
	const agent = option(words, '--agent');
	if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(agent ?? '')) {
		refuse('--agent <id> is missing, or is not an agent id such as hunter-1.');
	}

	// Never the environment where the label is: the agent may set that one.
	const labels = box.attacker.Config.Labels;
	const journal = labels['bfast.audit.journal'] ?? process.env.BFAST_AUDIT_JOURNAL;
	const agents = labels['bfast.audit.journal'] ? labels['bfast.audit.agents'] : process.env.BFAST_AUDIT_AGENTS;
	if (!journal) refuse('this sandbox has no journal.');
	fs.mkdirSync(journal, { recursive: true });
	const disk = fs.statfsSync(journal);
	if (disk.bavail * disk.bsize < MIN_FREE) refuse('less than 5 GB of disk is free.');

	let args;
	let script;
	let event;
	const inside = (container, command) => [
		'exec',
		...(script ? ['-i'] : []),
		container.Id,
		// Killed in the container: ending the `docker exec` alone would leave it running.
		...['timeout', '-s', 'KILL', String(LIMIT_S)],
		...command
	];

	switch (verb) {
		case 'attack': {
			const fingerprint = words.shift();
			if (!/^[A-Za-z0-9][A-Za-z0-9._:/@+-]*$/.test(fingerprint ?? '') || words.length > 0) {
				refuse('usage: attack <finding> --agent <id> < script');
			}
			script = fs.readFileSync(0);
			if (script.toString('utf8').trim().length === 0) refuse('the script is empty. Give it on standard input.');
			if (script.length > MAX_SCRIPT) refuse('the script is over 64 KB.');
			// Kept before it runs, byte for byte: this file is what BFAST runs again.
			const folder = `attacks/${folderName(fingerprint)}`;
			const kept = claim(path.join(journal, folder), (n) => `${n}.script`);
			fs.writeSync(kept.fd, script);
			fs.closeSync(kept.fd);
			const title = titleOf(script);
			event = {
				fingerprint,
				attempt: kept.n,
				script: `${folder}/${kept.n}.script`,
				...(title ? { title } : {})
			};
			const node = /^#!.*\bnode\b/.test(script.toString('utf8', 0, 80));
			args = inside(box.attacker, node ? ['node', '--input-type=module', '-'] : ['sh', '-s']);
			break;
		}
		case 'run': {
			const name = option(words, '--in');
			if (words.shift() !== '--' || words.length === 0) {
				refuse('usage: run --agent <id> [--in <service>] -- <command…>');
			}
			event = { command: `${name ? `--in ${name} ` : ''}${words.join(' ')}`.slice(0, 2000) };
			args = inside(name === undefined ? box.attacker : service(box, name), words);
			break;
		}
		case 'logs':
		case 'restart': {
			const [name, ...rest] = words;
			if (name === undefined || rest.length > 0) refuse(`usage: ${verb} <service> --agent <id>`);
			const target = service(box, name);
			event = { command: name };
			args = verb === 'logs' ? ['logs', '--tail', '500', target.Id] : ['restart', target.Id];
			break;
		}
		default:
			refuse('unknown command. There is: attack, run, logs, restart, status.');
	}

	const logs = path.join(journal, 'log');
	const log = claim(logs, (n) => `${String(n).padStart(4, '0')}.txt`, lastNumber(logs) + 1);
	const write = (entry) =>
		fs.appendFileSync(
			path.join(journal, 'events.jsonl'),
			`${JSON.stringify({ n: log.n, at: new Date().toISOString(), ...entry })}\n`
		);
	write({ event: 'start', kind: verb, agent, ...(about ? { for: about.slice(0, 200) } : {}), ...event });

	const started = Date.now();
	const child = spawn('docker', args, {
		stdio: [script ? 'pipe' : 'ignore', 'pipe', 'pipe'],
		windowsHide: true
	});
	if (script) {
		child.stdin.on('error', () => undefined);
		child.stdin.end(script);
	}
	let size = 0;
	const take = (from, to) =>
		from.on('data', (chunk) => {
			if (size >= MAX_OUTPUT) return;
			const part = chunk.subarray(0, MAX_OUTPUT - size);
			size += part.length;
			fs.writeSync(log.fd, part);
			to.write(part);
			if (size >= MAX_OUTPUT) {
				const cut = `\n[cut at ${MAX_OUTPUT} characters]\n`;
				fs.writeSync(log.fd, cut);
				to.write(cut);
			}
		});
	take(child.stdout, process.stdout);
	take(child.stderr, process.stderr);

	// A docker client that hangs must not hold the agent for ever.
	const giveUp = setTimeout(() => child.kill('SIGKILL'), (LIMIT_S + 15) * 1000);
	child.on('error', (error) => {
		clearTimeout(giveUp);
		write({ event: 'end', ms: Date.now() - started });
		fs.closeSync(log.fd);
		console.error(`sandbox: ${error.message}`);
		process.exitCode = EXIT_REFUSED;
	});
	child.on('close', (code) => {
		clearTimeout(giveUp);
		const result =
			verb !== 'attack'
				? undefined
				: code === EXIT_SHOWN
					? 'shown'
					: code === EXIT_NOT_SHOWN
						? 'not shown'
						: 'broke, which is not an answer';
		write({ event: 'end', ...(code === null ? {} : { code }), ms: Date.now() - started });
		fs.closeSync(log.fd);
		let evidence = '';
		if (agents) {
			// Where the skill looks for evidence, and nobody but this script writes it.
			const own = path.join(agents, agent, 'artifacts');
			const name = `sandbox-${String(log.n).padStart(4, '0')}.txt`;
			fs.mkdirSync(own, { recursive: true });
			fs.copyFileSync(log.file, path.join(own, name), fs.constants.COPYFILE_EXCL);
			evidence = ` · agents/${agent}/artifacts/${name}`;
		}
		const timedOut = code === 137 && Date.now() - started >= LIMIT_S * 1000;
		console.log(
			`\nsandbox: ${result ?? `exit ${code}`}${timedOut ? ` · stopped after ${LIMIT_S} s` : ''}${evidence}`
		);
		process.exitCode = code ?? 1;
	});
}

try {
	main(process.argv.slice(2));
} catch (error) {
	// A full disk or a folder that cannot be written is no answer about the app either.
	console.error(`sandbox: ${error.message}`);
	process.exitCode = EXIT_REFUSED;
}
