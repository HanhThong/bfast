'use strict';

// The door between the agents' container and the sealed copy, inside an Isolated
// VM. docs/audit/isolated-vm.md §The door is the spec.
//
// The agents have no Docker and no network. What they can do to the copy is what
// `sandbox.cjs` offers: this runs that very script for them, and nothing else. It
// also passes their requests on to Claude's gate, byte for byte.
//
//   client → {"args": [...]}\n, then what the script reads
//   server → frames: 1 byte (1 output, 2 error, 3 exit code), 4 bytes length, content

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');

/** Mounted into the agents' container, and the door's own folder is not. */
const FOLDER = '/audit/sockets';
const SCRIPT = '/audit/door/sandbox.cjs';
/** The agents' own user, so that what the script puts in their folders is theirs. */
const USER = 2000;
const MOST_AT_ONCE = 16;
const MAX_HEADER = 1024 * 1024;

/** The words of a call, or `undefined` when it is none. */
function wordsOf(line) {
	try {
		const { args } = JSON.parse(line);
		return Array.isArray(args) && args.length <= 1000 && args.every((word) => typeof word === 'string' && !word.includes('\0'))
			? args
			: undefined;
	} catch {
		return undefined;
	}
}

function frame(kind, content) {
	const head = Buffer.alloc(5);
	head[0] = kind;
	head.writeUInt32BE(content.length, 1);
	return Buffer.concat([head, content]);
}

function listen(name, handler) {
	const file = `${FOLDER}/${name}`;
	fs.rmSync(file, { force: true });
	const server = net.createServer({ allowHalfOpen: true }, (client) => {
		client.on('error', () => client.destroy());
		handler(client);
	});
	server.listen(file, () => fs.chmodSync(file, 0o666));
	return server;
}

let running = 0;

function call(client) {
	let head = Buffer.alloc(0);
	const refuse = (why) => {
		client.write(frame(2, Buffer.from(`sandbox: ${why}\n`)));
		client.end(frame(3, Buffer.from('64')));
	};
	const read = (chunk) => {
		head = Buffer.concat([head, chunk]);
		const end = head.indexOf(10);
		if (end < 0) {
			if (head.length > MAX_HEADER) client.destroy();
			return;
		}
		client.off('data', read);
		client.pause();
		const args = wordsOf(head.subarray(0, end).toString('utf8'));
		if (!args) return refuse('this is not a call.');
		if (running >= MOST_AT_ONCE) return refuse(`${MOST_AT_ONCE} commands are running already. Try again in a moment.`);
		running++;
		const child = spawn(process.execPath, [SCRIPT, ...args], {
			uid: USER,
			gid: fs.statSync('/var/run/docker.sock').gid,
			cwd: '/',
			env: {
				PATH: process.env.PATH,
				HOME: '/tmp',
				BFAST_AUDIT_JOURNAL: '/audit/journal',
				BFAST_AUDIT_AGENTS: '/audit/run/agents'
			}
		});
		child.stdin.on('error', () => undefined);
		if (args[1] === 'attack') {
			child.stdin.write(head.subarray(end + 1));
			client.pipe(child.stdin);
		} else {
			child.stdin.end();
			client.resume();
		}
		child.stdout.on('data', (chunk) => client.write(frame(1, chunk)));
		child.stderr.on('data', (chunk) => client.write(frame(2, chunk)));
		client.on('close', () => child.kill('SIGTERM'));
		child.on('error', () => undefined);
		child.on('close', (code) => {
			running--;
			client.end(frame(3, Buffer.from(String(code ?? 1))));
		});
	};
	client.on('data', read);
}

module.exports = { wordsOf, frame };

if (require.main === module) {
	listen('door.sock', call);
	listen('claude.sock', (client) => {
		// The machine around this one, where the gate's socket is.
		const gate = net.connect({ host: '10.0.2.2', port: 8080, allowHalfOpen: true });
		gate.on('error', () => client.destroy());
		client.on('close', () => gate.destroy());
		client.pipe(gate).pipe(client);
	});
}
