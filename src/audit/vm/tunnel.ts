// A local socket that leads to the Docker inside an Isolated VM, so that
// everything BFAST does to a sealed copy with `docker` works on one in there.
// docs/audit/isolated-vm.md §Reaching it is the spec.
//
// Nothing listens on a network for it: each connection is a `docker exec` into
// the container around the machine, where a forwarded socket waits. `vscode`-free.

import { spawn } from 'child_process';
import { mkdtempSync, rmSync } from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';

export interface Tunnel {
	/** For `DOCKER_HOST`. */
	host: string;
	close(): void;
}

/** Opens the socket. Only this user can: it lies in a folder of its own. */
export async function openTunnel(container: string, env: NodeJS.ProcessEnv): Promise<Tunnel> {
	// Short, since a socket's path may have 108 characters at most.
	const folder = mkdtempSync(path.join(os.tmpdir(), 'bfast-vm-'));
	const file = path.join(folder, 'docker.sock');
	const children = new Set<ReturnType<typeof spawn>>();
	const server = net.createServer({ allowHalfOpen: true }, (client) => {
		const child = spawn(
			'docker',
			// Without `-t`, socat hangs up half a second after the client has said its last word.
			['exec', '-i', container, 'socat', '-t', '86400', '-', 'UNIX-CONNECT:/vm/docker.sock'],
			{ env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] }
		);
		children.add(child);
		child.on('error', () => client.destroy());
		child.on('close', () => {
			children.delete(child);
			client.end();
		});
		child.stdin.on('error', () => undefined);
		client.on('error', () => child.kill());
		client.on('close', () => child.kill());
		client.pipe(child.stdin);
		child.stdout.pipe(client, { end: false });
		child.stdout.on('end', () => client.end());
	});
	await new Promise<void>((resolve, reject) => {
		server.on('error', reject);
		server.listen(file, resolve);
	});
	// The extension host may end while it is open.
	server.unref();
	return {
		host: `unix://${file}`,
		close: () => {
			server.close();
			for (const child of children) {
				child.kill();
			}
			rmSync(folder, { recursive: true, force: true });
		}
	};
}
