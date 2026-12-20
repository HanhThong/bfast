// Reads a JUnit XML report into files of tests — what Vitest, Jest, Playwright,
// pytest, gotestsum and Surefire can all write, each with its own idea of what
// goes in which attribute. docs/tests/services.md §The tests of a suite.
//
// Hand-rolled for the reason `yaml.ts` and `zipFile.ts` are: the host has no
// runtime dependency. It reads the few elements a report is made of and skips
// the rest, and forgives what is not well-formed. Pure; no `vscode`.

import type { SuiteTest, SuiteTestFile, SuiteTestOutcome } from '../shared/suiteTests';

/** Most of a failure's text that is kept: the assertion, not the whole diff of a page. */
const MAX_MESSAGE_CHARS = 1_000;

interface Tag {
	name: string;
	attributes: Record<string, string>;
	/** `<a>` opens, `</a>` closes, `<a/>` does both. */
	opens: boolean;
	closes: boolean;
}

/** One `<testcase>`, as the report has it: nothing here has looked at the disk. */
export interface JunitTest {
	/** What the board groups it under, until a file is found for it. */
	group: string;
	/** Whether the report means a file by `group`, rather than a class, a package or a title. */
	isFile: boolean;
	className: string;
	/** The suite's `hostname`: the machine, or with Playwright the project. */
	host?: string;
	name: string;
	outcome: SuiteTestOutcome;
	ms?: number;
	/** What its first `<failure>` or `<error>` says. */
	failure?: { summary: string; text: string };
}

/** The file a test is in, where the report did not name it outright. */
export interface TestSource {
	/** Relative to the service's folder, forward slashes. */
	path: string;
	/** The class inside it that the test belongs to. */
	inside?: string;
}

/** `undefined` when the text holds no `<testsuite>` at all: it is not a JUnit report. */
export function readJunit(text: string): JunitTest[] | undefined {
	const tests: JunitTest[] = [];
	const suites: Record<string, string>[] = [];
	let current: JunitTest | undefined;
	/** Inside `<failure>` or `<error>`, whose text is the message; any other text is not read. */
	let inFailure = false;
	let isReport = false;

	scan(text, {
		text: (chunk) => {
			if (inFailure && current?.failure) {
				current.failure.text += chunk;
			}
		},
		tag: ({ name, attributes, opens, closes }) => {
			switch (name) {
				case 'testsuites':
					isReport = true;
					break;
				case 'testsuite':
					isReport = true;
					if (opens) {
						suites.push(attributes);
					}
					if (closes) {
						suites.pop();
					}
					break;
				case 'testcase':
					if (opens) {
						const seconds = Number(attributes.time);
						const host = suites.at(-1)?.hostname;
						current = {
							...groupOf(attributes, suites.at(-1) ?? {}),
							className: attributes.classname ?? '',
							...(host ? { host } : {}),
							name: attributes.name || '(unnamed)',
							outcome: 'passed',
							...(attributes.time && Number.isFinite(seconds)
								? { ms: Math.round(seconds * 1000) }
								: {})
						};
						tests.push(current);
					}
					if (closes) {
						current = undefined;
					}
					break;
				case 'failure':
				case 'error':
					if (opens && current) {
						current.outcome = 'failed';
						// A test that failed twice says the first time why.
						inFailure = current.failure === undefined;
						current.failure ??= { summary: attributes.message?.trim() ?? '', text: '' };
					}
					if (closes) {
						inFailure = false;
					}
					break;
				case 'skipped':
					if (opens && current) {
						current.outcome = 'skipped';
					}
					break;
			}
		}
	});
	return isReport ? tests : undefined;
}

/**
 * What the board groups a test under. Best is a path, which a tool may put in
 * `file`, in the suite's name (Vitest, Playwright) or in the class name; next a
 * dotted class (pytest, Surefire); last the suite's name — a Go package, or
 * jest-junit's outer `describe`, where the class name is the whole title.
 */
function groupOf(
	attributes: Record<string, string>,
	suite: Record<string, string>
): Pick<JunitTest, 'group' | 'isFile'> {
	const given = attributes.file || suite.file;
	const name = suite.name ?? '';
	const group = attributes.classname ?? '';
	const chosen =
		given ||
		(isPath(name) ? name : '') ||
		(isPath(group) || (group.includes('.') && !/\s/.test(group)) ? group : '') ||
		name ||
		group ||
		'(no file)';
	const clean = chosen.trim().replace(/\\/g, '/').replace(/^\.\//, '');
	return { group: clean, isFile: Boolean(given) || (isPath(clean) && /\.\w+$/.test(clean)) };
}

const isPath = (value: string): boolean => /^\S+$/.test(value) && /[\\/]|\.[cm]?[jt]sx?$/.test(value);

/** The tests under their files, each with a name of its own there. */
export function filesOf(
	tests: readonly JunitTest[],
	/** What the disk says of a test's file; `undefined` leaves it as the report has it. */
	sourceOf: (test: JunitTest) => TestSource | undefined = () => undefined
): SuiteTestFile[] {
	const files = new Map<string, { isFile: boolean; tests: (SuiteTest & { host?: string })[] }>();
	for (const test of tests) {
		const source = sourceOf(test);
		const path = source?.path ?? test.group;
		const isFile = source !== undefined || test.isFile;
		const file = files.get(path) ?? { isFile, tests: [] };
		files.set(path, file);
		const line = test.failure && isFile ? failureLine(test.failure.text, path) : undefined;
		file.tests.push({
			name: source?.inside === undefined ? test.name : `${source.inside} > ${test.name}`,
			outcome: test.outcome,
			...(test.ms !== undefined ? { ms: test.ms } : {}),
			...(test.failure ? { message: reasonOf(test.failure) } : {}),
			...(line !== undefined ? { line } : {}),
			...(test.host !== undefined ? { host: test.host } : {})
		});
	}
	return [...files].map(([path, { isFile, tests: inside }]) => ({
		path,
		...(isFile ? {} : { noSource: true }),
		tests: nameApart(inside)
	}));
}

/**
 * Two tests of one file can share a name: one test in two browsers, or a table
 * of cases whose titles do not say which. The name is what the board picks a
 * test by and what finds it in an earlier run, so each gets one of its own: by
 * the suite's `hostname`, where Playwright puts the project, then by a number.
 */
function nameApart(tests: readonly (SuiteTest & { host?: string })[]): SuiteTest[] {
	const hosts = new Map<string, Set<string | undefined>>();
	for (const { name, host } of tests) {
		hosts.set(name, (hosts.get(name) ?? new Set()).add(host));
	}
	const taken = new Set<string>();
	const last = new Map<string, number>();
	return tests.map(({ host, ...test }) => {
		const base = host !== undefined && hosts.get(test.name)!.size > 1 ? `${test.name} [${host}]` : test.name;
		let name = base;
		for (let count = (last.get(base) ?? 1) + 1; taken.has(name); count++) {
			name = `${base} (${count})`;
			last.set(base, count);
		}
		taken.add(name);
		return { ...test, name };
	});
}

/** What ends a line number, for one that starts where `lastIndex` says. */
const LINE_NUMBER = /(\d+)(?=[:\s)]|$)/y;

/**
 * The line of the test's own file the failure points at. A stack frame
 * (`at …`, `❯ …`) before any other mention: Playwright's first line names the
 * test, and its frame the assertion.
 *
 * Looks for the file's name rather than for anything shaped like a path: a
 * failure can hold a page of one unbroken line, and this runs on the extension host.
 */
function failureLine(text: string, file: string): number | undefined {
	const name = file.split('/').pop();
	if (!name) {
		return undefined;
	}
	let mentioned: number | undefined;
	for (const line of text.split('\n')) {
		for (let at = line.indexOf(`${name}:`); at !== -1; at = line.indexOf(`${name}:`, at + 1)) {
			// `b.ts` is not mentioned by `ab.ts:3`.
			if (at > 0 && !/[\\/\s()'"]/.test(line[at - 1])) {
				continue;
			}
			LINE_NUMBER.lastIndex = at + name.length + 1;
			const found = LINE_NUMBER.exec(line)?.[1];
			if (found === undefined) {
				continue;
			}
			if (/^\s*(at|❯)\s/.test(line)) {
				return Number(found);
			}
			mentioned ??= Number(found);
		}
	}
	return mentioned;
}

/** What Go prints around a test's own output. */
const GO_FRAME = /^\s*(=== (RUN|PAUSE|CONT|NAME)\b|--- (FAIL|PASS|SKIP): )/;

/**
 * Why a test failed: the `message`, else the first line of the text. But
 * gotestsum's message is “Failed” whatever went wrong, and what the test printed
 * is all there is to say why, so that is shown instead, without Go's own lines.
 */
function reasonOf({ summary, text }: { summary: string; text: string }): string {
	if (!/^failed$/i.test(summary)) {
		return clip(summary || firstLine(text));
	}
	const lines = text.split('\n').filter((line) => !GO_FRAME.test(line));
	const indent = lines.reduce(
		(least, line) => (line.trim() === '' ? least : Math.min(least, line.search(/\S/))),
		Infinity
	);
	return clip(lines.map((line) => line.slice(indent)).join('\n')) || summary;
}

const firstLine = (text: string): string =>
	text
		.split('\n')
		.map((line) => line.trim())
		.find((line) => line !== '') ?? '';

function clip(text: string): string {
	const clean = text.replace(/\u001b\[[0-9;]*m/g, '').trim();
	return clean.length > MAX_MESSAGE_CHARS ? `${clean.slice(0, MAX_MESSAGE_CHARS)}…` : clean;
}

/** Every tag and every run of text, in order. Comments, declarations and the rest are passed over. */
function scan(source: string, on: { text: (chunk: string) => void; tag: (tag: Tag) => void }): void {
	let at = 0;
	while (at < source.length) {
		const start = source.indexOf('<', at);
		if (start === -1) {
			on.text(decode(source.slice(at)));
			return;
		}
		if (start > at) {
			on.text(decode(source.slice(at, start)));
		}
		if (source.startsWith('<![CDATA[', start)) {
			const end = source.indexOf(']]>', start);
			on.text(source.slice(start + 9, end === -1 ? undefined : end));
			at = end === -1 ? source.length : end + 3;
			continue;
		}
		const until = source.startsWith('<!--', start)
			? '-->'
			: source.startsWith('<?', start)
				? '?>'
				: source.startsWith('<!', start)
					? '>'
					: undefined;
		if (until !== undefined) {
			const end = source.indexOf(until, start);
			at = end === -1 ? source.length : end + until.length;
			continue;
		}
		const end = tagEnd(source, start + 1);
		on.tag(readTag(source.slice(start + 1, end)));
		at = end + 1;
	}
}

/** The `>` that ends a tag: one inside a quoted value does not. */
function tagEnd(source: string, from: number): number {
	let quote: string | undefined;
	for (let at = from; at < source.length; at++) {
		const char = source[at];
		if (quote !== undefined) {
			quote = char === quote ? undefined : quote;
		} else if (char === '"' || char === "'") {
			quote = char;
		} else if (char === '>') {
			return at;
		}
	}
	return source.length;
}

function readTag(body: string): Tag {
	const closing = body.startsWith('/');
	const name = /^\/?\s*([^\s/>]+)/.exec(body)?.[1] ?? '';
	const attributes: Record<string, string> = {};
	// A name starts after a space or a quote: tried from every character, a stray
	// `<` before a long word would cost the square of its length.
	for (const [, key, double, single] of body.matchAll(/(?<=[\s"'])([^\s=/"']+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
		attributes[key] = decode(double ?? single);
	}
	return { name, attributes, opens: !closing, closes: closing || body.endsWith('/') };
}

const ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

function decode(text: string): string {
	return text.replace(/&(?:#(\d+)|#x([0-9a-f]+)|(\w+));/gi, (whole, decimal, hex, name) => {
		if (name !== undefined) {
			return ENTITIES[name] ?? whole;
		}
		const code = decimal !== undefined ? Number(decimal) : parseInt(hex, 16);
		return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
	});
}
