// The JUnit report a suite wrote, taken into its run: which tests there were,
// and how each did. docs/tests/services.md §The tests of a suite is the spec.
//
// No `vscode` import.

import * as fs from 'fs/promises';
import * as path from 'path';
import { errorMessage } from '../platform/errors';
import type { SuiteTestFile } from '../shared/suiteTests';
import { workspacePath } from './coverageFile';
import { filesOf, readJunit, type JunitTest, type TestSource } from './junitReport';
import { readWrittenFile, type FileStamp } from './writtenFile';

/** Never rejects: whatever is wrong with the report is a sentence on the run, not its outcome. */
export async function takeSuiteTests(request: {
	/** Absolute: the folder the command ran in. Paths are made relative to it. */
	cwd: string;
	/** The configured file, relative to `cwd`. */
	file: string;
	/** The file as it was before the command ran: `stampFile`. */
	before: FileStamp;
}): Promise<{ tests?: SuiteTestFile[]; warnings: string[] }> {
	const { cwd, file, before } = request;
	const warn = (why: string) => ({ warnings: [`Test report: ${why}`] });
	try {
		const written = await readWrittenFile(cwd, file, before);
		if ('problem' in written) {
			return warn(written.problem);
		}
		const tests = readJunit(written.text);
		return tests === undefined
			? warn(`${file} is not a JUnit report.`)
			: { tests: filesOf(tests, await findSources(cwd, tests)), warnings: [] };
	} catch (error) {
		return warn(`${file} could not be read: ${errorMessage(error)}`);
	}
}

/** The files the report names another way than the board does: by an absolute path, or by a class. */
async function findSources(
	cwd: string,
	tests: readonly JunitTest[]
): Promise<(test: JunitTest) => TestSource | undefined> {
	// A tool reports absolute paths as the OS resolves them, and the folder VS
	// Code was opened on may itself be reached through a link.
	const roots = [cwd, await fs.realpath(cwd).catch(() => cwd)];
	const classes = new Map<string, TestSource | undefined>();
	for (const { isFile, className } of tests) {
		if (!isFile && !classes.has(className)) {
			classes.set(className, await classSource(cwd, className));
		}
	}
	return ({ group, isFile, className }) => {
		if (!isFile) {
			return classes.get(className);
		}
		const own = /^(\/|[a-zA-Z]:\/)/.test(group) ? workspacePath(group, cwd, roots) : undefined;
		return own === undefined ? undefined : { path: own };
	};
}

/** Where a class is kept: pytest's under the folder it ran in, Maven's and Gradle's under their own. */
const CLASS_FILES = [
	(name: string) => `${name}.py`,
	(name: string) => `src/test/java/${name}.java`,
	(name: string) => `src/test/kotlin/${name}.kt`
];
const MAX_CLASS_NAME = 300;

/**
 * The file of a dotted class: `tests.test_login.TestLogin` is `TestLogin` in
 * `tests/test_login.py`, and only the disk can say where the path ends and the
 * class begins. `undefined` when there is none.
 */
async function classSource(cwd: string, className: string): Promise<TestSource | undefined> {
	// Identifiers and dots, so no part of it can climb out of the folder.
	if (className.length > MAX_CLASS_NAME || !/^[\p{L}\p{N}_$-]+(\.[\p{L}\p{N}_$-]+)*$/u.test(className)) {
		return undefined;
	}
	// A nested Java class is `FooTest$Nested`.
	const parts = className.split(/[.$]/).filter((part) => part !== '');
	for (let take = parts.length; take > 0; take--) {
		for (const fileOf of CLASS_FILES) {
			const candidate = fileOf(parts.slice(0, take).join('/'));
			const found = await fs.stat(path.join(cwd, candidate)).catch(() => undefined);
			if (found?.isFile()) {
				const inside = parts.slice(take).join(' > ');
				return { path: candidate, ...(inside === '' ? {} : { inside }) };
			}
		}
	}
	return undefined;
}
