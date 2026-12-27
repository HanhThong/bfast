#!/usr/bin/env node
'use strict';

// `sandbox.cjs` as the agents in an Isolated VM have it: the same words and the
// same answers, carried through the door. docs/audit/isolated-vm.md §The door.

const net = require('node:net');

const args = process.argv.slice(2);
const socket = net.connect({ path: '/run/bfast/door.sock', allowHalfOpen: true });
let left = Buffer.alloc(0);
let code;

socket.on('connect', () => {
	socket.write(`${JSON.stringify({ args })}\n`);
	// Only an attack reads: a shell that never closes its input would hang the rest.
	if (args[1] === 'attack') process.stdin.pipe(socket);
	else socket.end();
});
socket.on('data', (chunk) => {
	left = Buffer.concat([left, chunk]);
	while (left.length >= 5) {
		const size = left.readUInt32BE(1);
		if (left.length < 5 + size) return;
		const content = left.subarray(5, 5 + size);
		if (left[0] === 1) process.stdout.write(content);
		else if (left[0] === 2) process.stderr.write(content);
		else code = Number(content.toString());
		left = left.subarray(5 + size);
	}
});
socket.on('error', (error) => {
	console.error(`sandbox: the door does not answer (${error.code ?? error.message}).`);
	process.exit(64);
});
socket.on('close', () => {
	process.exitCode = code ?? 1;
	process.stdin.destroy();
});
