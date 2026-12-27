// Writes THIRD_PARTY_NOTICES.txt, which goes into the VSIX: the licence of every
// package that package.json names and the webview bundles hold, and of what was
// taken from elsewhere by hand. What those packages bring along is not listed.
//
// From esbuild's own list of what it bundled, so a new dependency is in it, or
// stops the packaging when it has no licence text to quote. `npm run package`
// runs it; the file is not in git.

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const OUTPUT = path.join(ROOT, 'THIRD_PARTY_NOTICES.txt');

/** Not from npm: taken from elsewhere. */
const COPIED = [
	{
		name: 'Codicons',
		source: 'https://github.com/microsoft/vscode-codicons',
		license: 'CC-BY-4.0',
		text: [
			'Copyright (c) Microsoft Corporation. The icons in media/ and some in the webviews are Codicons, licensed',
			'under the Creative Commons Attribution 4.0 International License:',
			'https://creativecommons.org/licenses/by/4.0/legalcode',
			'Changes: they were given fixed colours, and some were made part of the source code.'
		].join('\n')
	},
	{
		name: 'security-audit-skill',
		source: 'https://github.com/cloudflare/security-audit-skill',
		license: 'MIT',
		file: 'vendor/security-audit-skill/LICENSE',
		note:
			'Shipped unchanged in vendor/security-audit-skill/, without its tests and examples. Cloudflare is a trademark of Cloudflare, Inc. BFAST is not ' +
			'affiliated with, sponsored by or endorsed by Cloudflare.'
	}
];

const LICENSE_FILE = /^(licen[cs]e|copying|notice)([.-].*)?$/i;

/** `node_modules/d3-array/node_modules/internmap/src/index.js` -> the folder of `internmap`. */
function packageFolder(input) {
	const at = input.lastIndexOf('node_modules/');
	if (at < 0) return undefined;
	const [scope, name] = input.slice(at + 'node_modules/'.length).split('/');
	return input.slice(0, at) + 'node_modules/' + (scope.startsWith('@') ? `${scope}/${name}` : scope);
}

/** Where the packages that package.json names are, links followed: pnpm keeps every package elsewhere. */
function directFolders() {
	const { dependencies, devDependencies } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
	return new Set(
		Object.keys({ ...dependencies, ...devDependencies })
			.map((name) => path.join(ROOT, 'node_modules', ...name.split('/')))
			.filter((folder) => fs.existsSync(folder))
			.map((folder) => fs.realpathSync(folder))
	);
}

function describe(folder) {
	const about = JSON.parse(fs.readFileSync(path.join(ROOT, folder, 'package.json'), 'utf8'));
	const repository = typeof about.repository === 'string' ? about.repository : about.repository?.url;
	const read = (name) => fs.readFileSync(path.join(ROOT, folder, name), 'utf8').trim();
	const names = fs.readdirSync(path.join(ROOT, folder));
	const files = names.filter((name) => LICENSE_FILE.test(name)).sort();
	// Some keep it in their README alone, as its last section.
	const readme = names.find((name) => /^readme(\..*)?$/i.test(name));
	const section = files.length === 0 && readme ? /^#+ *licen[cs]e\s*$([\s\S]+)/im.exec(read(readme))?.[1] : undefined;
	return {
		name: `${about.name} ${about.version}`,
		source: (repository ?? about.homepage ?? `https://www.npmjs.com/package/${about.name}`)
			.replace(/^git\+/, '')
			.replace(/\.git$/, ''),
		license: typeof about.license === 'string' ? about.license : 'see below',
		text: files.length > 0 ? files.map(read).join('\n\n') : (section ?? '').trim()
	};
}

function writeNotices(metafile) {
	const direct = directFolders();
	const folders = new Set(
		Object.values(metafile.outputs)
			.flatMap(({ inputs }) => Object.entries(inputs))
			// Looked at and then left out is not in the bundle.
			.filter(([, { bytesInOutput }]) => bytesInOutput > 0)
			.map(([input]) => packageFolder(input))
			.filter((folder) => folder && direct.has(fs.realpathSync(path.join(ROOT, folder))))
	);
	const packages = [...folders].map(describe);
	const silent = packages.filter(({ text }) => !text).map(({ name }) => name);
	if (silent.length > 0) {
		throw new Error(`No licence text to quote for: ${silent.join(', ')}. Add it to scripts/third-party-notices.js.`);
	}
	const copied = COPIED.map(({ file, note, ...rest }) => ({
		...rest,
		text: [note, rest.text ?? fs.readFileSync(path.join(ROOT, file), 'utf8').trim()].filter(Boolean).join('\n\n')
	}));
	const seen = new Set();
	const all = [...copied, ...packages.sort((a, b) => a.name.localeCompare(b.name))].filter(
		({ name }) => !seen.has(name) && seen.add(name)
	);
	fs.writeFileSync(
		OUTPUT,
		[
			'BFAST is licensed under the Apache License 2.0, in LICENSE. What it uses of others directly is listed here,',
			'with its licences.',
			'',
			...all.flatMap(({ name, source, license, text }) => [
				'='.repeat(80),
				name,
				`License: ${license}`,
				source,
				'',
				text,
				''
			])
		].join('\n')
	);
	console.log(`THIRD_PARTY_NOTICES.txt: ${all.length} entries`);
	return all;
}

module.exports = { packageFolder, writeNotices };
