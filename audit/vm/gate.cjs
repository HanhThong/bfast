'use strict';

// The only way out of an Isolated VM, and it leads to Claude alone.
// docs/audit/isolated-vm.md §The gate is the spec.
//
// It runs in a container beside the machine, on a socket the machine is given.
// Three things make it a gate and not a proxy: it knows one address, it answers
// two paths, and it holds the API key, so nobody inside ever has it. What
// leaves is a message to the model. A message can also ask Anthropic's servers to
// open an address, run a search or call another server, which would carry anything
// anywhere: those are turned away.
//
// Plain Node, no dependency. It writes no content down, only that a request was
// made or refused.

const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');

const PATHS = new Set(['/v1/messages', '/v1/messages/count_tokens']);
const MAX_BODY = 40 * 1024 * 1024;
/** Tools the agent carries out itself. Every other typed tool runs on Anthropic's side. */
const OWN_TOOL = /^(custom|bash_\d+|text_editor_\d+|memory_\d+|tool_search_tool_\w+)$/;
/** Everything that says who is asking comes from here, and nothing of it from inside. */
const DROPPED = /^(authorization|x-api-key|cookie|proxy-.*|forwarded|x-forwarded-.*|host|connection|content-length|transfer-encoding|accept-encoding|expect|upgrade|keep-alive|te|trailer)$/i;

/** Why a request must not leave, or `undefined`. */
function refusal(method, url, headers, body) {
	const [path] = url.split('?', 1);
	if (method !== 'POST' || !PATHS.has(path)) return `${method} ${path.slice(0, 80)} is not a message to Claude`;
	if (headers['content-encoding']) return 'a body that is packed';
	let message;
	try {
		message = JSON.parse(body.toString('utf8'));
	} catch {
		return 'a body that is not JSON';
	}
	if (typeof message !== 'object' || message === null || Array.isArray(message)) return 'a body that is no message';
	if (message.mcp_servers !== undefined) return 'a message that names another server';
	if (message.container !== undefined) return 'a message that asks for a container';
	for (const tool of Array.isArray(message.tools) ? message.tools : []) {
		const type = tool?.type;
		if (type !== undefined && type !== null && !OWN_TOOL.test(String(type))) {
			return `a tool that runs outside: ${String(type).slice(0, 40)}`;
		}
	}
	return fetched(message.system) ?? fetched(message.messages);
}

/** Looks for a part whose content is somewhere else, which Anthropic would go and get. */
function fetched(value) {
	const left = [value];
	while (left.length > 0) {
		const next = left.pop();
		if (typeof next !== 'object' || next === null) continue;
		if (!Array.isArray(next)) {
			const source = next.source;
			if (typeof source === 'object' && source !== null && !Array.isArray(source)) {
				const type = source.type;
				if (type !== undefined && !['base64', 'text', 'content'].includes(type)) {
					return `a part that is somewhere else: ${String(type).slice(0, 40)}`;
				}
			}
			// What a tool was called with is the agent's own business, and only text to Claude.
			if (next.type === 'tool_use') continue;
		}
		left.push(...Object.values(next));
	}
	return undefined;
}

/** The headers as they leave: the client's own, but for whatever says who it is. */
function outgoing(headers, apiKey, length) {
	const kept = Object.fromEntries(Object.entries(headers).filter(([name]) => !DROPPED.test(name)));
	return { ...kept, 'content-length': length, 'x-api-key': apiKey };
}

function serve({ socket, keyFile, upstream, log }) {
	const { hostname, port, protocol } = new URL(upstream);
	const server = http.createServer((request, response) => {
		const refuse = (status, why) => {
			log(`refused: ${why}`);
			response.writeHead(status, { 'content-type': 'application/json' });
			response.end(
				JSON.stringify({ type: 'error', error: { type: 'permission_error', message: `BFAST lets nothing but messages to Claude out: ${why}.` } })
			);
		};
		const parts = [];
		let size = 0;
		request.on('data', (part) => {
			size += part.length;
			if (size <= MAX_BODY) parts.push(part);
		});
		request.on('error', () => response.destroy());
		request.on('end', () => {
			if (size > MAX_BODY) return refuse(413, 'a message over 40 MB');
			const body = Buffer.concat(parts);
			const why = refusal(request.method, request.url, request.headers, body);
			if (why) return refuse(403, why);
			let apiKey = '';
			try {
				apiKey = fs.readFileSync(keyFile, 'utf8').trim();
			} catch {
				// Said below, as an empty one is.
			}
			if (!apiKey) return refuse(401, 'there is no API key');
			const started = Date.now();
			const call = (protocol === 'http:' ? http : https).request(
				{
					hostname,
					port: port || undefined,
					method: 'POST',
					path: request.url,
					headers: outgoing(request.headers, apiKey, body.length)
				},
				(answer) => {
					log(`${answer.statusCode} ${request.url.split('?', 1)[0]} ${body.length} bytes, ${Date.now() - started} ms`);
					const headers = { ...answer.headers };
					delete headers['set-cookie'];
					delete headers.connection;
					response.writeHead(answer.statusCode, headers);
					answer.pipe(response);
					answer.on('error', () => response.destroy());
				}
			);
			call.on('error', (error) => {
				log(`Claude could not be reached: ${error.code ?? 'error'}`);
				if (response.headersSent) return response.destroy();
				response.writeHead(502, { 'content-type': 'application/json' });
				response.end(JSON.stringify({ type: 'error', error: { type: 'api_error', message: 'Claude could not be reached.' } }));
			});
			response.on('close', () => call.destroy());
			call.end(body);
		});
	});
	// An answer can take many minutes, and a request may wait behind a limit.
	server.requestTimeout = 0;
	server.on('connect', (request, client) => {
		log('refused: a tunnel');
		client.end('HTTP/1.1 403 Forbidden\r\n\r\n');
	});
	server.on('upgrade', (request, client) => client.end('HTTP/1.1 403 Forbidden\r\n\r\n'));
	fs.rmSync(socket, { force: true });
	server.listen(socket, () => {
		fs.chmodSync(socket, 0o666);
		log('open');
	});
	return server;
}

module.exports = { refusal, outgoing, serve };

if (process.env.BFAST_GATE) {
	serve({
		socket: '/gate/claude.sock',
		keyFile: '/secret/key',
		upstream: process.env.BFAST_GATE,
		log: (line) => console.log(line)
	});
}
