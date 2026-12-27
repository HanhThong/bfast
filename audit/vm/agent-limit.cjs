'use strict';

// Asked by Claude Code before each agent it starts in an Isolated VM: a hook in
// settings that nobody in there can change. docs/audit/isolated-vm.md §The limit.
//
// A folder for each agent, because making one either works or does not, however
// many start at once. Exit 2 turns the agent away, and Claude reads why.

const fs = require('node:fs');
const path = require('node:path');

/** Whether one more may start, and it is counted. Never true when that cannot be told. */
function admit(folder, limit) {
	fs.mkdirSync(folder, { recursive: true });
	for (let n = 1; n <= limit; n++) {
		try {
			fs.mkdirSync(path.join(folder, String(n)));
			return true;
		} catch (error) {
			if (error.code !== 'EEXIST') throw error;
		}
	}
	return false;
}

module.exports = { admit };

if (require.main === module) {
	const limit = Number(process.argv[2]);
	let why = `The user allowed ${limit} agents for this audit, and all of them were started. Start no more: ` +
		'finish with what there is, and record what was not looked at.';
	try {
		if (admit('/audit/claude/agents-started', limit)) process.exit(0);
	} catch (error) {
		why = `This agent could not be counted (${error.code ?? 'error'}), so it was not started.`;
	}
	console.error(why);
	process.exit(2);
}
