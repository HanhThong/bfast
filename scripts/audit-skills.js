// Gets the skills a Security Audit follows, and writes which version each is.
//
// Each is a git submodule under vendor/, so none of its code is in this
// repository, only the commit it is pinned to. Every build runs this first: a
// submodule that is not there yet (a plain clone, a new worktree) is cloned at
// that commit, and out/auditSkills.json records the commit and its date, since
// a packaged extension has no git to ask. docs/audit/skill.md is the spec.

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const OUTPUT = path.join(ROOT, 'out', 'auditSkills.json');

const git = (folder, ...args) =>
	execFileSync('git', args, { cwd: folder, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();

/** The paths in .gitmodules, all of which are skills. */
function skillModules() {
	return git(ROOT, 'config', '--file', '.gitmodules', '--get-regexp', '^submodule\\..*\\.path$')
		.split('\n')
		.map((line) => line.slice(line.indexOf(' ') + 1));
}

function version(module) {
	const folder = path.join(ROOT, module);
	// Asked in an empty folder, git answers for the repository around it.
	if (!fs.existsSync(path.join(folder, '.git'))) {
		console.log(`Cloning ${module}`);
		git(ROOT, 'submodule', 'update', '--init', '--depth', '1', '--', module);
	}
	if (git(folder, 'status', '--porcelain') !== '') {
		throw new Error(`${module} has changes of its own. A skill is used exactly as it is upstream.`);
	}
	const [commit, date] = git(folder, 'show', '-s', '--format=%H %cI', 'HEAD').split(' ');
	const pinned = git(ROOT, 'ls-files', '--stage', '--', module).split(' ')[1];
	if (pinned && pinned !== commit) {
		console.warn(`${module} is at ${commit}, and this repository pins ${pinned}. To go back: git submodule update`);
	}
	return { commit, date: new Date(date).toISOString() };
}

try {
	const versions = Object.fromEntries(skillModules().map((module) => [module, version(module)]));
	fs.mkdirSync(path.dirname(OUTPUT), { recursive: true });
	fs.writeFileSync(OUTPUT, `${JSON.stringify(versions, undefined, 2)}\n`);
} catch (error) {
	console.error(`The skills of a Security Audit are not ready: ${error.message}`);
	console.error('Each is a git submodule: see docs/audit/skill.md. This needs a git clone, not a source archive.');
	process.exit(1);
}
