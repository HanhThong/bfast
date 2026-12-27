// Where audits are kept: `<workspace>/.bfast/security/audit/<runId>/`, a folder
// BFAST and the coding agent both write in. docs/audit/full-audit.md §What BFAST
// reads is the spec.
//
// BFAST owns `audit.json`, `prompt.md`, `sandbox/`, `replays/` and
// `replays.jsonl`; the rest is the agent's. Nothing of the agent's is shown as a
// finding until the skill's own validator has passed it.
//
// `vscode`-free.

import { createHash } from 'crypto';
import { appendFile, cp, mkdir, readdir, readFile, rename, rm, stat, utimes, writeFile } from 'fs/promises';
import * as path from 'path';
import {
	parseAuditRecord,
	parseFindings,
	parseLedger,
	parseMetadata,
	parseReplays,
	type AuditFiles,
	type AuditRecord,
	type FileCheck,
	type KeptChecks,
	type ReplayRecord
} from './auditRun';
import { runScript, type ScriptDeps } from './auditScripts';
import { closeSecurityFolder, makeSecurityFolder, SECURITY_FOLDER } from './securityFolder';

/** Beside the reviews' targets, none of which a ticket id can be. */
export const AUDIT_FOLDER = 'audit';
export const SKILL_COPY_FOLDER = 'skill';

/** What moves while an audit is going. */
const WATCHED = [
	'run-metadata.json',
	'architecture.md',
	'coverage-ledger.json',
	'findings.json',
	'if-proven.json',
	'REPORT.md',
	'agents',
	'sandbox/events.jsonl'
];

/** What the skill has a validator for. */
const CHECKED = ['coverage-ledger.json', 'findings.json'];

const RECORD_FILE = 'audit.json';
const RUN_ID = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.\d{3}Z$/;

export interface StoredAudit {
	runId: string;
	record: AuditRecord;
}

/** The code a run's files are about. */
export interface AuditedCode {
	/** The folder with it, which only a validator needs: it can cost a checkout. */
	checkout(): Promise<string>;
	/** What the validators said when the run ended. */
	checks?: KeptChecks;
}

export interface AuditStoreDeps extends ScriptDeps {
	root(): string | undefined;
}

export class AuditStore {
	/** A file's check, kept until the file changes: a validator is a process. */
	private readonly checks = new Map<string, { key: string; check: Promise<FileCheck> }>();

	private saving: Promise<void> = Promise.resolve();

	constructor(private readonly deps: AuditStoreDeps) {}

	/** A run's folder, absolute. */
	folder(runId: string): string {
		return path.join(this.root(), AUDIT_FOLDER, runId);
	}

	/** The same, relative to the workspace, as a hand-over names it. */
	relative(runId: string, file: string): string {
		return `${SECURITY_FOLDER}/${AUDIT_FOLDER}/${runId}/${file}`;
	}

	get skillCopy(): string {
		return path.join(this.root(), SKILL_COPY_FOLDER);
	}

	async begin(record: AuditRecord): Promise<string> {
		const root = this.root();
		// First, so nothing is ever in a folder that git or somebody else still sees.
		await makeSecurityFolder(root);
		await mkdir(path.join(root, AUDIT_FOLDER), { recursive: true });
		const runId = record.createdAt.replace(/:/g, '-');
		await mkdir(this.folder(runId));
		await this.save(runId, record);
		return runId;
	}

	/** One after another, so that the last one asked for is the one that stays. */
	save(runId: string, record: AuditRecord): Promise<void> {
		const saving = this.saving.then(async () => {
			// Whole or not at all: what reads it meanwhile takes a run without a record for none.
			const partial = `${RECORD_FILE}.${process.pid}.partial`;
			await this.write(runId, partial, `${JSON.stringify(record, undefined, '\t')}\n`);
			await rename(path.join(this.folder(runId), partial), path.join(this.folder(runId), RECORD_FILE));
		});
		this.saving = saving.catch(() => undefined);
		return saving;
	}

	/** Says that this window is still busy with a run that is not handed over yet. */
	async beat(runId: string): Promise<void> {
		const now = new Date();
		await utimes(path.join(this.folder(runId), RECORD_FILE), now, now);
	}

	/** When a window last said so, in milliseconds; 0 for a run that is not there. */
	async lastBeat(runId: string): Promise<number> {
		return modified(path.join(this.folder(runId), RECORD_FILE));
	}

	async write(runId: string, file: string, text: string): Promise<void> {
		const target = path.join(this.folder(runId), ...file.split('/'));
		await mkdir(path.dirname(target), { recursive: true });
		await writeFile(target, text);
	}

	async discard(runId: string): Promise<void> {
		await rm(this.folder(runId), { recursive: true, force: true });
	}

	/** Whether the request a run was handed over with is there. */
	async hasRequest(runId: string): Promise<boolean> {
		return exists(path.join(this.folder(runId), 'prompt.md'));
	}

	/** Whether nothing came of a run: neither the agent nor an attack wrote anything. */
	async isEmpty(runId: string): Promise<boolean> {
		return (await this.stamp(runId)).split(' ').every((entry) => entry === '-');
	}

	/** Whether this workspace has ever started an audit. */
	async used(): Promise<boolean> {
		return this.deps.root() !== undefined && exists(path.join(this.root(), AUDIT_FOLDER));
	}

	/** Closes the folder an earlier version left open to the other users of this machine. */
	async close(): Promise<void> {
		if (this.deps.root()) {
			await closeSecurityFolder(this.root());
		}
	}

	/** Every audit kept, newest first. Never throws. */
	async list(): Promise<StoredAudit[]> {
		if (!this.deps.root()) {
			return [];
		}
		const names = await readdir(path.join(this.root(), AUDIT_FOLDER)).catch(() => []);
		const found = await Promise.all(
			names
				.filter((name) => RUN_ID.test(name))
				.map(async (runId) => ({ runId, record: await this.record(runId) }))
		);
		return found
			.filter((run): run is StoredAudit => run.record !== undefined)
			.sort((a, b) => b.runId.localeCompare(a.runId));
	}

	async record(runId: string): Promise<AuditRecord | undefined> {
		return RUN_ID.test(runId) && this.deps.root()
			? parseAuditRecord(await this.read(runId, RECORD_FILE))
			: undefined;
	}

	/** What the agent has written so far, checked. */
	async files(runId: string, code: AuditedCode): Promise<AuditFiles> {
		const folder = this.folder(runId);
		const [metadata, ledger, findings, guesses, report, agents, ...times] = await Promise.all([
			this.read(runId, 'run-metadata.json'),
			this.read(runId, 'coverage-ledger.json'),
			this.read(runId, 'findings.json'),
			this.read(runId, 'if-proven.json'),
			exists(path.join(folder, 'REPORT.md')),
			readdir(path.join(folder, 'agents'), { withFileTypes: true }).catch(() => []),
			...WATCHED.map((file) => modified(path.join(folder, ...file.split('/'))))
		]);
		const [ledgerCheck, findingsCheck] = await Promise.all([
			ledger ? this.check(runId, 'coverage-ledger.json', ledger, code) : undefined,
			findings ? this.check(runId, 'findings.json', findings, code) : undefined
		]);
		const parsedMetadata = parseMetadata(metadata);
		const units = parseLedger(ledger);
		const parsedFindings = parseFindings(findings, guesses);
		const lastWrite = Math.max(...times);
		return {
			...(parsedMetadata ? { metadata: parsedMetadata } : {}),
			...(units ? { units } : {}),
			...(ledgerCheck ? { ledgerCheck } : {}),
			...(parsedFindings ? { findings: parsedFindings } : {}),
			...(findingsCheck ? { findingsCheck } : {}),
			hasReport: report,
			agents: agents.filter((entry) => entry.isDirectory()).length,
			...(lastWrite > 0 ? { lastWrite } : {})
		};
	}

	/** What the validators say of the files as they are now, to be kept with a run that is over. */
	async keptChecks(runId: string, code: AuditedCode): Promise<KeptChecks> {
		const kept: Record<string, KeptChecks[string]> = {};
		for (const file of CHECKED) {
			const text = await this.read(runId, file);
			if (text) {
				const check = await this.check(runId, file, text, code);
				kept[file] = { sha256: sha256(text), ...(check.ok ? {} : { message: check.message }) };
			}
		}
		return kept;
	}

	/** What would change if the files were read again: their times and sizes. */
	async stamp(runId: string): Promise<string> {
		const folder = this.folder(runId);
		const stamps = await Promise.all(
			WATCHED.map((file) => stamp(path.join(folder, ...file.split('/'))))
		);
		return stamps.join(' ');
	}

	async replays(runId: string): Promise<ReplayRecord[]> {
		return parseReplays(await this.read(runId, 'replays.jsonl'));
	}

	async addReplay(runId: string, replay: ReplayRecord): Promise<void> {
		await appendFile(path.join(this.folder(runId), 'replays.jsonl'), `${JSON.stringify(replay)}\n`);
	}

	/** A file a record names, or `undefined` when it is not in the run's folder. */
	inside(runId: string, file: string): string | undefined {
		const folder = this.folder(runId);
		const resolved = path.resolve(folder, ...file.split('/'));
		return resolved.startsWith(folder + path.sep) ? resolved : undefined;
	}

	/**
	 * Puts the shipped skill where every coding agent may read it, inside the
	 * workspace, and puts it there anew each time: the last agent could write here.
	 */
	async refreshSkill(): Promise<void> {
		await rm(this.skillCopy, { recursive: true, force: true, maxRetries: 3 });
		await cp(this.deps.skillFolder, this.skillCopy, { recursive: true });
	}

	private check(runId: string, file: string, text: string, code: AuditedCode): Promise<FileCheck> {
		const kept = code.checks?.[file];
		if (kept?.sha256 === sha256(text)) {
			return Promise.resolve(
				kept.message === undefined ? { ok: true } : { ok: false, message: kept.message }
			);
		}
		const target = path.join(this.folder(runId), file);
		return stamp(target).then((key) => {
			const known = this.checks.get(target);
			if (known?.key === key) {
				return known.check;
			}
			const check = this.validate(file, target, code);
			this.checks.set(target, { key, check });
			return check;
		});
	}

	private async validate(file: string, target: string, audited: AuditedCode): Promise<FileCheck> {
		try {
			const checkout = await audited.checkout();
			const [script, args] =
				file === 'findings.json'
					? ['validate-findings.cjs', ['--repo', checkout, target]]
					: ['validate-coverage-ledger.cjs', [target, '--repo', checkout]];
			const { code, stderr, message } = await runScript(
				// What it prints can hold a finding's title, and a log gets pasted into issues.
				{ runner: this.deps.runner, skillFolder: this.deps.skillFolder },
				script as string,
				args as string[],
				checkout,
				new AbortController().signal
			);
			return code === 0 ? { ok: true } : { ok: false, message: validatorMessage(stderr) || message };
		} catch (error) {
			return { ok: false, message: error instanceof Error ? error.message : String(error) };
		}
	}

	private async read(runId: string, file: string): Promise<string> {
		return readFile(path.join(this.folder(runId), file), 'utf8').catch(() => '');
	}

	private root(): string {
		const root = this.deps.root();
		if (!root) {
			throw new Error('An audit needs a workspace folder.');
		}
		return path.join(root, ...SECURITY_FOLDER.split('/'));
	}
}

/** `ERROR: $[1].trace[1].line: 999 is past the last line…` without where in the JSON it is. */
export function validatorMessage(stderr: string): string {
	const lines = stderr.split('\n').filter((line) => line.trim());
	const first = lines.find((line) => line.startsWith('ERROR: ')) ?? lines[0] ?? '';
	return first
		.replace(/^ERROR: /, '')
		.replace(/^\$[^:]*: /, '')
		.trim()
		.slice(0, 300);
}

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

async function exists(file: string): Promise<boolean> {
	return stat(file).then(
		() => true,
		() => false
	);
}

async function modified(file: string): Promise<number> {
	return stat(file).then(
		(about) => about.mtimeMs,
		() => 0
	);
}

async function stamp(file: string): Promise<string> {
	return stat(file).then(
		(about) => `${about.mtimeMs}:${about.size}`,
		() => '-'
	);
}
