'use strict';

// Holds the agents' container open. Claude Code speaks HTTP to an address and
// this container has no network, so its own loopback leads to the gate's socket.

const net = require('node:net');

net.createServer({ allowHalfOpen: true }, (client) => {
	const gate = net.connect({ path: '/run/bfast/claude.sock', allowHalfOpen: true });
	gate.on('error', () => client.destroy());
	client.on('error', () => gate.destroy());
	client.on('close', () => gate.destroy());
	client.pipe(gate).pipe(client);
}).listen(8377, '127.0.0.1');
