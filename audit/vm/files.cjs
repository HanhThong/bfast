'use strict';

// Hands the results out of an Isolated VM. docs/audit/isolated-vm.md §The results.
//
//   list             every plain file, as JSON
//   read < [{root, file, from, most}]   a JSON line for each, its content as base64
//
// Follows no link. What comes out is checked again on the other side, which
// trusts none of this.

const fs = require('node:fs');
const path = require('node:path');

const ROOTS = { run: '/audit/run', journal: '/audit/journal', claude: '/audit/claude/projects' };
const MOST = 5000;

function walk(root, folder, found, depth) {
	for (const entry of fs.readdirSync(path.join(root, folder), { withFileTypes: true })) {
		if (found.length >= MOST) return;
		const file = folder ? `${folder}/${entry.name}` : entry.name;
		// The journal is mounted there, and is a root of its own.
		if (root === ROOTS.run && file === 'sandbox') continue;
		if (entry.isDirectory()) {
			if (depth < 8) walk(root, file, found, depth + 1);
		} else if (entry.isFile()) {
			const about = fs.lstatSync(path.join(root, file));
			found.push({ file, size: about.size, time: Math.round(about.mtimeMs) });
		}
	}
}

if (process.argv[2] === 'list') {
	const all = [];
	for (const [name, root] of Object.entries(ROOTS)) {
		const found = [];
		try {
			walk(root, '', found, 0);
		} catch {
			// Written to at this very moment. The next look sees it.
		}
		all.push(...found.map((entry) => ({ root: name, ...entry })));
	}
	console.log(JSON.stringify(all));
} else {
	const wanted = JSON.parse(fs.readFileSync(0, 'utf8'));
	for (const { root, file, from, most } of wanted) {
		try {
			const target = path.join(ROOTS[root], file);
			const fd = fs.openSync(target, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
			const content = Buffer.alloc(Math.min(Math.max(0, fs.fstatSync(fd).size - from), most));
			const size = fs.readSync(fd, content, 0, content.length, from);
			fs.closeSync(fd);
			console.log(JSON.stringify({ root, file, from, content: content.toString('base64', 0, size) }));
		} catch {
			// Gone, or being written. The next look sees it.
		}
	}
}
