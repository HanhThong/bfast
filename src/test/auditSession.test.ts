// A whole audit without a model or Docker: a scripted agent writes the files,
// the skill's own validators check them, and a script of ours stands in for
// `sandbox.cjs`.

import * as assert from 'assert';
import { chmodSync, existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs';
import * as path from 'path';
import { runProcess } from '../platform/runProcess';
import type { AuditSetup } from '../audit/auditRun';
import { AuditSession, type AuditSessionDeps, type AuditVm, type SandboxEngine } from '../audit/auditSession';
import { AuditStore, validatorMessage } from '../audit/auditStore';
import type { AuditScreen, VmState } from '../audit/auditView';
import { projectFolder } from '../audit/agentLog';
import { ReviewStore } from '../audit/reviewStore';
import { sandboxId, type SandboxRequest } from '../audit/sandbox/sandboxRunner';
import { ImplementError } from '../implement/codingAgent';
import {
	confirmed,
	FINGERPRINT,
	metadata,
	needsValidation,
	rejected,
	unit,
	writeAgentFile
} from './auditFixtures';
import { scratchRepository, SKILL, type Scratch } from './auditScratch';
import { FakeCodingAgent, type FakeCodingAgentOptions } from './fakeCodingAgent';

const SETUP: AuditSetup = {
	skillId: 'cloudflare',
	mode: 'local-docker',
	scopes: [],
	profile: 'quick',
	maxAgents: 40,
	sandbox: true,
	followLinks: false
};

/** Stands in for `sandbox.cjs`: runs nothing, answers what the test said, and keeps a journal. */
const FAKE_SCRIPT = `
const fs = require('fs'), path = require('path');
const [id, , fingerprint] = process.argv.slice(2);
const read = (name) => JSON.parse(fs.readFileSync(path.join(__dirname, name), 'utf8'));
const { journal } = read(id + '.json');
const codes = read('codes.json');
const code = codes.shift();
fs.writeFileSync(path.join(__dirname, 'codes.json'), JSON.stringify(codes));
if (code === 64) { console.error('sandbox: refused.'); process.exit(64); }
fs.mkdirSync(path.join(journal, 'log'), { recursive: true });
const n = fs.readdirSync(path.join(journal, 'log')).length + 1;
fs.writeFileSync(path.join(journal, 'log', String(n).padStart(4, '0') + '.txt'), 'ran ' + fs.readFileSync(0, 'utf8'));
const line = (entry) => fs.appendFileSync(path.join(journal, 'events.jsonl'), JSON.stringify({ n, at: new Date().toISOString(), ...entry }) + '\\n');
line({ event: 'start', kind: 'attack', agent: 'bfast', fingerprint, attempt: 1 });
line({ event: 'end', code, ms: 5 });
process.exit(code);
`;

/** A session of Claude Code's that was handed `sentence` and has started that many agents. */
function agentsAtWork(folder: string, sentence: string, agents: number): void {
	const line = (type: string, content: unknown): string =>
		`${JSON.stringify({ type, timestamp: new Date().toISOString(), message: { content } })}\n`;
	if (!existsSync(path.join(folder, 'session.jsonl'))) {
		writeAgentFile(folder, 'session.jsonl', line('user', sentence));
	}
	for (let n = 1; n <= agents; n++) {
		const file = `session/subagents/agent-${n}.jsonl`;
		if (!existsSync(path.join(folder, ...file.split('/')))) {
			writeAgentFile(folder, file, line('assistant', [{ type: 'text', text: 'Looking' }]));
		}
	}
}

suite('audit session', function () {
	this.timeout(20_000);
	let scratch: Scratch;
	let store: AuditStore;
	let agent: FakeCodingAgent;
	let session: AuditSession;
	let up: Map<string, SandboxRequest>;
	let did: string[];
	let buildError: Error | undefined;
	let removeError: Error | undefined;
	/** Holds a build where it is until the test lets it go on. */
	let building: Promise<void> | undefined;
	let digest: string;

	function make(extra: Partial<AuditSessionDeps> = {}, options: FakeCodingAgentOptions = {}): AuditSession {
		agent = new FakeCodingAgent(options);
		const engine: SandboxEngine = {
			build: async (request, onStep, signal, log) => {
				onStep('copy');
				log('building');
				did.push(`build ${request.source.kind}`);
				// Up from here on, as Docker's would be: a failure has to be cleaned up.
				up.set(request.id, request);
				if (buildError) {
					up.delete(request.id);
					throw buildError;
				}
				await (building ?? new Promise((done) => setTimeout(done, 5)));
				if (signal.aborted) {
					up.delete(request.id);
				}
				signal.throwIfAborted();
				if (request.source.kind === 'sandbox') {
					assert.ok(up.delete(request.source.id), 'its source has to be there still');
				}
				writeFileSync(path.join(scratch.root, `${request.id}.json`), JSON.stringify(request));
				return {
					id: request.id,
					entry: 'http://web',
					services: ['web'],
					digest: request.source.kind === 'sandbox' ? request.source.digest : digest
				};
			},
			remove: async (id) => {
				if (removeError) {
					throw removeError;
				}
				did.push('remove');
				up.delete(id);
			},
			list: async () => [...up.keys()].map((id) => ({ id, createdAt: new Date().toISOString() }))
		};
		session = new AuditSession({
			store,
			runner: runProcess,
			agent,
			skillFolder: SKILL,
			skills: { cloudflare: { commit: 'c0ffee', date: '' } },
			sandboxScript: path.join(scratch.root, 'fake.cjs'),
			root: () => scratch.repo,
			worktrees: () => path.join(scratch.root, 'worktrees'),
			settings: () => ({
				trackerFolder: '.tracker',
				cloudflare: undefined,
				environments: undefined,
				services: [{ id: 'api', folder: 'src', name: 'API' }]
			}),
			sandbox: engine,
			pollMs: 20,
			settleMs: 0,
			transcripts: path.join(scratch.root, 'claude'),
			...extra
		});
		return session;
	}

	setup(() => {
		scratch = scratchRepository();
		scratch.write(scratch.repo, 'src/server.mjs', 'one\ntwo\nthree\nfour\nfive\n');
		scratch.git(scratch.repo, 'add', '-A');
		scratch.git(scratch.repo, 'commit', '--quiet', '-m', 'server');
		writeFileSync(path.join(scratch.root, 'fake.cjs'), FAKE_SCRIPT);
		codes(10);
		store = new AuditStore({ root: () => scratch.repo, runner: runProcess, skillFolder: SKILL });
		up = new Map();
		did = [];
		buildError = undefined;
		removeError = undefined;
		building = undefined;
		digest = 'd1';
		make();
	});
	teardown(() => {
		session.dispose();
		scratch.dispose();
	});

	const codes = (...list: number[]): void =>
		writeFileSync(path.join(scratch.root, 'codes.json'), JSON.stringify(list));

	async function until<T extends AuditScreen['kind']>(
		runId: string,
		kind: T,
		also: (screen: Extract<AuditScreen, { kind: T }>) => boolean = () => true
	): Promise<Extract<AuditScreen, { kind: T }>> {
		for (let i = 0; i < 400; i++) {
			const screen = await session.screen(runId);
			if (screen?.kind === kind && also(screen as Extract<AuditScreen, { kind: T }>)) {
				return screen as Extract<AuditScreen, { kind: T }>;
			}
			await new Promise((done) => setTimeout(done, 20));
		}
		throw new Error(`never got to ${kind}: ${JSON.stringify(await session.screen(runId))} ${session.failure ?? ''}`);
	}
	const idle = async (): Promise<void> => {
		for (let i = 0; session.busyWith && i < 400; i++) {
			await new Promise((done) => setTimeout(done, 20));
		}
		assert.strictEqual(session.busyWith, undefined);
	};

	/** What the agent leaves in the sandbox's journal after one attack that worked. */
	function attacked(runId: string, fingerprint = FINGERPRINT): void {
		const folder = store.folder(runId);
		const script = `attacks/${encodeURIComponent(fingerprint)}/1.script`;
		writeAgentFile(folder, `sandbox/${script}`, '# It leaks\nexit 10\n');
		writeAgentFile(
			folder,
			'sandbox/events.jsonl',
			`${JSON.stringify({
				n: 1,
				at: new Date().toISOString(),
				event: 'start',
				kind: 'attack',
				agent: 'hunter-1',
				fingerprint,
				attempt: 1,
				script,
				title: 'It leaks'
			})}\n${JSON.stringify({ n: 1, event: 'end', code: 10, ms: 9 })}\n`
		);
	}
	function finished(runId: string, findings: unknown[] = [rejected(), needsValidation(), confirmed()]): void {
		const folder = store.folder(runId);
		writeAgentFile(folder, 'coverage-ledger.json', [unit('candidate')]);
		writeAgentFile(folder, 'findings.json', findings);
		writeAgentFile(folder, 'REPORT.md', '# Report');
		writeAgentFile(folder, 'run-metadata.json', metadata('complete'));
	}

	test('from the first click to a finding that BFAST reproduced itself', async () => {
		const runId = await session.start(SETUP);
		const handover = await until(runId, 'handover', () => agent.requests.length > 0);
		assert.strictEqual(agent.requests.length, 1);
		assert.strictEqual(agent.requests[0].message, handover.sentence);
		assert.match(handover.sentence, /\.bfast\/security\/audit\/[^ ]+\/prompt\.md/);
		assert.strictEqual(scratch.git(scratch.repo, 'status', '--porcelain'), '', 'git sees nothing of it');
		assert.ok(existsSync(path.join(store.skillCopy, 'SKILL.md')));

		attacked(runId);
		writeAgentFile(store.folder(runId), 'run-metadata.json', metadata('in_progress'));
		const running = await until(runId, 'running', (screen) => screen.attacks.length > 0);
		assert.strictEqual(running.attacks[0].state, 'shown');
		assert.strictEqual(await session.scriptFile(runId, 1).then((file) => readFileSync(file!, 'utf8')), '# It leaks\nexit 10\n');

		finished(runId);
		await until(runId, 'results', ({ record }) => record.endedAt !== undefined);
		await idle();
		const { status, replays } = await until(runId, 'results');
		assert.strictEqual(status, 'complete');
		assert.deepStrictEqual(
			replays.map(({ answer, sameCode }) => [answer, sameCode]),
			[['shown', true]]
		);
		assert.strictEqual(
			await session.output(runId, { kind: 'replay', fingerprint: FINGERPRINT, at: replays[0].at }),
			'ran # It leaks\nexit 10\n',
			'the same script, byte for byte'
		);
		assert.deepStrictEqual(did, ['build checkout', 'build sandbox', 'remove', 'remove']);
		assert.strictEqual(up.size, 0, 'no sandbox is left');
	});

	test('Reproduce copies today’s code, and says when it no longer shows', async () => {
		const runId = await session.start(SETUP);
		await until(runId, 'handover');
		attacked(runId);
		finished(runId);
		await until(runId, 'results', ({ record }) => record.endedAt !== undefined);
		await idle();

		did = [];
		digest = 'd2';
		codes(11, 11);
		await session.reproduce(runId, [FINGERPRINT]);
		const { replays } = await until(runId, 'results');
		assert.deepStrictEqual([replays[1].answer, replays[1].sameCode], ['not-shown', false]);
		assert.deepStrictEqual(did, ['build checkout', 'remove', 'build checkout', 'remove'], 'a second try, alone');
		assert.strictEqual(up.size, 0);

		codes(64);
		await session.reproduce(runId);
		assert.deepStrictEqual(
			(({ answer, message }) => [answer, message])((await until(runId, 'results')).replays[2]),
			['not-replayed', 'BFAST could not run it: refused.']
		);
	});

	test('an attack that comes before the app is up is run again, and only the last answer counts', async () => {
		const about: (string | undefined)[] = [];
		make({
			pause: async () => {
				const screen = await session.screen(runId);
				about.push(
					screen?.kind === 'results'
						? screen.replaying?.steps.find((step) => step.state === 'now')?.about
						: undefined
				);
			}
		});
		const runId = await session.start(SETUP);
		await until(runId, 'handover', () => agent.requests.length > 0);
		attacked(runId);
		codes(1, 1, 10);
		finished(runId);
		await until(runId, 'results', ({ record }) => record.endedAt !== undefined);
		await idle();
		const { replays } = await until(runId, 'results');
		assert.deepStrictEqual(replays.map(({ answer, log }) => [answer, log?.slice(-8)]), [['shown', '0003.txt']]);
		assert.strictEqual(about.length, 2);
		assert.match(about[0]!, /may still be starting/);
		assert.deepStrictEqual(did, ['build checkout', 'build sandbox', 'remove', 'remove'], 'on one copy');
	});

	suite('in an Isolated VM', () => {
		const IN_VM: AuditSetup = { ...SETUP, mode: 'isolated-vm' };
		let put: Parameters<AuditVm['handOver']>[1][];
		let opened: string[];
		let trouble: Error | undefined;
		let cutOffError: Error | undefined;
		let state: VmState;
		let pulls: string[];
		/** Holds a fetch where it is. */
		let pulling: ((now: boolean) => Promise<void> | undefined) | undefined;
		let leftOut: string[];

		const makeVm = (): AuditVm => ({
			state: async () => state,
			build: async (request, onStep, signal) => {
				did.push(`vm ${request.source.kind}`);
				up.set(request.id, request);
				if (request.source.kind === 'sandbox') {
					assert.strictEqual(request.id, request.source.id, 'rolled back, not made again');
				} else {
					assert.ok(request.journal === undefined || !request.journal.startsWith('/audit'));
					onStep('disk');
					onStep('machine');
				}
				await new Promise((done) => setTimeout(done, 5));
				signal.throwIfAborted();
				if (buildError) {
					up.delete(request.id);
					throw buildError;
				}
				return { id: request.id, entry: 'http://web', services: ['web'], digest };
			},
			handOver: async (_, input) => void put.push(input),
			open: (id) => void opened.push(id),
			pull: async (id, _, { now = false } = {}) => {
				pulls.push(now ? 'all' : 'a look');
				await pulling?.(now);
				if (trouble) {
					throw trouble;
				}
				assert.ok(up.has(id), 'the machine is there while something is fetched from it');
				return leftOut;
			},
			environment: async (id, journal) => {
				writeFileSync(path.join(scratch.root, `${id}.json`), JSON.stringify({ journal }));
				return { DOCKER_HOST: 'unix:///there' };
			},
			forget: (id) => void did.push(`forget ${up.has(id) ? 'one' : 'none'}`),
			removeDisk: async () => undefined,
			cutOff: async () => {
				did.push('cut off');
				if (cutOffError) {
					throw cutOffError;
				}
			},
			dispose: () => undefined
		});

		setup(() => {
			put = [];
			opened = [];
			trouble = undefined;
			cutOffError = undefined;
			pulls = [];
			pulling = undefined;
			leftOut = [];
			state = { checking: false, firstTime: false, hasKey: true };
			session.dispose();
			make({ vm: makeVm() });
		});

		test('the agents go in with the request, and the user’s own agent hears nothing of it', async () => {
			const runId = await session.start(IN_VM);
			const screen = await until(runId, 'handover', () => opened.length > 0);
			assert.strictEqual(agent.requests.length, 0);
			assert.strictEqual(screen.record.agent, 'Claude Code');
			assert.strictEqual(screen.command, undefined, 'there is nothing to allow');
			const [{ prompt, sentence }] = put;
			assert.match(sentence, /\/audit\/run\/prompt\.md/);
			assert.match(prompt, /You run in a virtual machine/);
			assert.match(prompt, /node \/audit\/bin\/sandbox\.cjs \S+ attack/);
			assert.ok(!prompt.includes(scratch.root), 'no path of this machine goes in');
			await session.handOverAgain(runId);
			assert.strictEqual(opened.length, 2);

			attacked(runId);
			finished(runId);
			await until(runId, 'results', ({ record }) => record.endedAt !== undefined);
			await idle();
			const { replays } = await until(runId, 'results');
			assert.deepStrictEqual(replays.map(({ answer, sameCode }) => [answer, sameCode]), [['shown', true]]);
			assert.deepStrictEqual(did.slice(0, 2), ['vm checkout', 'vm sandbox']);
			assert.strictEqual(up.size, 0, 'no machine is left');
		});

		test('Reproduce makes one machine, and rolls it back for a second try', async () => {
			const runId = await session.start(IN_VM);
			await until(runId, 'handover', () => opened.length > 0);
			attacked(runId);
			finished(runId);
			await until(runId, 'results', ({ record }) => record.endedAt !== undefined);
			await idle();
			did = [];
			digest = 'd2';
			codes(11, 11);
			await session.reproduce(runId, [FINGERPRINT]);
			assert.deepStrictEqual(did.filter((entry) => entry.startsWith('vm')), ['vm checkout', 'vm sandbox']);
			assert.strictEqual((await until(runId, 'results')).replays[1].answer, 'not-shown');
			assert.strictEqual(up.size, 0);
		});

		test('what stands in the way is said before anything is made', async () => {
			state = { checking: false, firstTime: true, hasKey: false };
			await assert.rejects(session.start(IN_VM), /API key/);
			state = { checking: false, firstTime: true, hasKey: true, refusal: 'This machine has no KVM.' };
			await assert.rejects(session.start(IN_VM), /no KVM/);
			assert.strictEqual((await session.setup()).vm?.refusal, 'This machine has no KVM.');
			assert.deepStrictEqual(await store.list(), []);

			state = { checking: false, firstTime: true, hasKey: true };
			buildError = new Error('Docker has 3 GB of disk left.');
			const runId = await session.start(IN_VM);
			await until(runId, 'refused');
			await session.continueWithout(runId);
			assert.strictEqual((await session.screen(runId))?.kind, 'refused', 'never on, unprotected, instead');
		});

		test('far more agents than allowed, and it loses Claude', async () => {
			const runId = await session.start({ ...IN_VM, maxAgents: 2 });
			const { sentence } = await until(runId, 'handover', () => opened.length > 0);
			const sessions = path.join(store.folder(runId), 'sessions', projectFolder('/audit/source'));
			agentsAtWork(sessions, sentence, 3);
			const { overLimit } = await until(runId, 'running', (screen) => screen.overLimit !== undefined);
			assert.match(overLimit!.headline, /^3 agents started/);
			assert.strictEqual(session.overLimit?.limit, 2);
			assert.ok(!did.includes('cut off'), 'one too many can be Claude Code’s own');
			agentsAtWork(sessions, sentence, 5);
			await until(runId, 'running', (screen) => /has cut it off/.test(screen.overLimit?.detail ?? ''));
			assert.strictEqual(did.filter((entry) => entry === 'cut off').length, 1);
		});

		test('a machine that cannot be read is said, once that goes on', async () => {
			const runId = await session.start(IN_VM);
			await until(runId, 'handover', () => opened.length > 0);
			writeAgentFile(store.folder(runId), 'run-metadata.json', metadata('in_progress'));
			await until(runId, 'running', (screen) => screen.trouble === undefined);
			trouble = new Error('The virtual machine stopped.');
			assert.match((await until(runId, 'running', (screen) => screen.trouble !== undefined)).trouble!.detail, /stopped/);
			trouble = undefined;
			await until(runId, 'running', (screen) => screen.trouble === undefined);
			await session.end(runId);
			assert.strictEqual(up.size, 0);
		});

		test('an agent that could not be cut off is said to go on, and is cut off at the next look', async () => {
			const lines: string[] = [];
			session.dispose();
			make({ vm: makeVm(), log: (line) => lines.push(line) });
			const runId = await session.start({ ...IN_VM, maxAgents: 2 });
			const { sentence } = await until(runId, 'handover', () => opened.length > 0);
			cutOffError = new Error('Docker does not answer');
			agentsAtWork(path.join(store.folder(runId), 'sessions', projectFolder('/audit/source')), sentence, 5);
			const { overLimit } = await until(runId, 'running', (screen) => /could not cut it off/.test(screen.overLimit?.detail ?? ''));
			assert.match(overLimit!.detail, /still uses your API key\. Docker does not answer\. BFAST keeps trying\. End the audit/);
			for (let i = 0; did.filter((entry) => entry === 'cut off').length < 3 && i < 200; i++) {
				await new Promise((done) => setTimeout(done, 10));
			}
			const said = (): string[] => [...session.log].filter((line) => /cut off from Claude/.test(line));
			assert.strictEqual(said().length, 1, 'once, not at every look');
			assert.match(said()[0], /could not be cut off/);

			cutOffError = undefined;
			await until(runId, 'running', (screen) => /has cut it off/.test(screen.overLimit?.detail ?? ''));
			assert.match(said()[1], /so it was cut off/);
			const tries = did.filter((entry) => entry === 'cut off').length;
			await new Promise((done) => setTimeout(done, 100));
			assert.strictEqual(did.filter((entry) => entry === 'cut off').length, tries, 'and then no more');
		});

		test('ending waits for the last results, and nothing else starts or finishes meanwhile', async () => {
			const runId = await session.start(IN_VM);
			await until(runId, 'handover', () => opened.length > 0);
			let goOn = (): void => undefined;
			// A look is going on when End is pressed, and what it brings says that the audit is over.
			pulling = (now) => (now ? new Promise((done) => (goOn = done)) : undefined);
			const ending = session.end(runId);
			for (let i = 0; !pulls.includes('all') && i < 200; i++) {
				await new Promise((done) => setTimeout(done, 5));
			}
			attacked(runId);
			finished(runId);
			const looks = pulls.length;
			await assert.rejects(session.start(IN_VM), /still going/);
			assert.match(session.cannotDelete(runId)!, /still going/);
			await new Promise((done) => setTimeout(done, 100));
			assert.strictEqual(pulls.length, looks, 'no look beside it');
			assert.strictEqual(up.size, 1);
			goOn();
			await ending;
			assert.strictEqual(up.size, 0);
			assert.strictEqual(session.busyWith, undefined);
			assert.strictEqual((await store.record(runId))?.endedByUser, true);
			assert.ok(!did.includes('vm sandbox'), 'an audit the user ended runs no attacks');
		});

		test('End does not throw results away unasked', async () => {
			const runId = await session.start(IN_VM);
			await until(runId, 'handover', () => opened.length > 0);
			trouble = new Error('ENOSPC: no space left on device');
			await assert.rejects(session.end(runId), /still there\. ENOSPC: no space left on device\. End the audit again/);
			assert.strictEqual(up.size, 1, 'the machine stays');
			assert.strictEqual(session.busyWith, runId);
			await session.end(runId);
			assert.strictEqual(up.size, 0);
			assert.strictEqual((await store.record(runId))?.endedByUser, true);
		});

		test('a machine that cannot be removed is no ended audit: the agent in it goes on', async () => {
			const runId = await session.start(IN_VM);
			await until(runId, 'handover', () => opened.length > 0);
			removeError = new Error('Docker does not answer');
			await assert.rejects(session.end(runId), /could not be removed, so Claude Code goes on in it\. Docker/);
			const { trouble: said } = await until(runId, 'running', (screen) => screen.trouble !== undefined);
			assert.match(said!.headline, /goes on in it/);
			assert.strictEqual((await store.record(runId))?.endedAt, undefined);
			removeError = undefined;
			await idle();
			assert.strictEqual(up.size, 0, 'the next look removed it');
			assert.strictEqual((await store.record(runId))?.endedByUser, true);

			const other = await session.start(IN_VM);
			await until(other, 'handover', () => opened.length > 1);
			removeError = new Error('Docker does not answer');
			await assert.rejects(session.end(other));
			await session.end(other);
			assert.strictEqual(session.busyWith, undefined, 'asked for twice, it is let go');
			assert.ok((await store.record(other))?.endedAt);
			assert.strictEqual(up.size, 1);
		});

		test('what is too big to fetch is said once', async () => {
			const runId = await session.start(IN_VM);
			await until(runId, 'handover', () => opened.length > 0);
			leftOut = ['core', 'dump.bin'];
			const said = (): string[] => session.log.filter((line) => /Too big to fetch/.test(line));
			for (let i = 0; said().length === 0 && i < 200; i++) {
				await new Promise((done) => setTimeout(done, 10));
			}
			await new Promise((done) => setTimeout(done, 100));
			assert.strictEqual(said().length, 1);
			assert.match(said()[0], /2 files/);
		});
	});

	suite('when the end cannot be saved', () => {
		let full: boolean;
		let runId: string;
		setup(async () => {
			full = false;
			const { save } = store;
			store.save = (id, record) =>
				full && record.endedAt ? Promise.reject(new Error('ENOSPC: no space left on device')) : save.call(store, id, record);
			runId = await session.start(SETUP);
			await until(runId, 'handover', () => agent.requests.length > 0);
			attacked(runId);
			full = true;
		});

		test('an audit that is done says so, and is over as soon as it can be', async () => {
			finished(runId);
			const { trouble, replays, files } = await until(runId, 'results', (screen) => screen.trouble !== undefined);
			assert.match(trouble!.detail, /^ENOSPC: no space left on device\. BFAST keeps trying/);
			assert.ok(files.findings!.length > 0 && replays.length === 1, 'the results are there meanwhile');
			await new Promise((done) => setTimeout(done, 100));
			full = false;
			await idle();
			assert.ok((await store.record(runId))?.endedAt);
			assert.strictEqual((await store.replays(runId)).length, 1, 'the attacks are not run at every try');
			assert.strictEqual(did.filter((entry) => entry === 'build sandbox').length, 1);
		});

		test('ending it by hand is tried again, and a second time lets go of it', async () => {
			await assert.rejects(session.end(runId), /could not be saved\. ENOSPC/);
			assert.strictEqual(session.busyWith, runId);
			await until(runId, 'running', (screen) => screen.trouble !== undefined);
			await assert.rejects(session.end(runId), /could not be saved/);
			assert.strictEqual(session.busyWith, undefined);
			await session.delete(runId);
			assert.deepStrictEqual(await store.list(), []);
		});
	});

	test('an unproven finding can be handed over and run again like a confirmed one', async () => {
		const open = 'auth:rate-limit';
		const runId = await session.start(SETUP);
		await until(runId, 'handover', () => agent.requests.length > 0);
		attacked(runId, open);
		finished(runId);
		writeAgentFile(store.folder(runId), 'if-proven.json', { [open]: 'high' });
		const { files } = await until(runId, 'results', ({ record }) => record.endedAt !== undefined);
		assert.strictEqual(files.findings!.find((entry) => entry.fingerprint === open)!.ifProven, 'high');
		await idle();
		const answers = async (): Promise<string[]> =>
			(await until(runId, 'results')).replays.map((entry) => `${entry.fingerprint} ${entry.answer}`);
		assert.deepStrictEqual(await answers(), [`${FINGERPRINT} no-attack`], 'the audit replays what it confirmed');

		codes(10);
		await session.reproduce(runId, [open]);
		assert.deepStrictEqual((await answers()).slice(1), [`${open} shown`]);
		await session.reproduce(runId, ['auth:empty-name']);
		assert.strictEqual((await answers()).length, 2, 'a rejected one is not run');

		await session.fix(runId, open);
		const text = readFileSync(path.join(scratch.repo, agent.requests[1].handoffPath), 'utf8');
		assert.match(text, /could not prove it/);
		assert.match(text, /1\.script/);
	});

	test('results that do not pass their check are not findings, and the agent can still fix them', async () => {
		const runId = await session.start(SETUP);
		await until(runId, 'handover');
		finished(runId, [confirmed({ title: '' })]);
		const screen = await until(runId, 'running', ({ status }) => status === 'unchecked');
		assert.ok(screen.files.findingsCheck && !screen.files.findingsCheck.ok);
		assert.strictEqual(up.size, 1, 'the sandbox stays for the agent');

		finished(runId, []);
		const { status } = await until(runId, 'results', ({ record }) => record.endedAt !== undefined);
		assert.strictEqual(status, 'complete');
		await idle();
		assert.strictEqual(up.size, 0);
	});

	test('a sandbox that cannot be made is the user’s to go on without', async () => {
		buildError = new Error('web: `privileged` is not something a sealed copy can have');
		const runId = await session.start(SETUP);
		assert.match((await until(runId, 'refused')).message, /privileged/);
		assert.strictEqual(agent.requests.length, 0, 'nothing was handed over');
		await session.continueWithout(runId);
		const screen = await until(runId, 'handover');
		assert.strictEqual(screen.command, undefined);
		assert.strictEqual(screen.record.sandbox, false);
		const prompt = readFileSync(path.join(store.folder(runId), 'prompt.md'), 'utf8');
		assert.match(prompt, /Nothing can be\s+`confirmed`/);
		assert.ok(!prompt.includes('fake.cjs'));
	});

	test('going on without a sandbox that fails is a question again, not a preparation without end', async () => {
		buildError = new Error('web: `privileged` is not something a sealed copy can have');
		const runId = await session.start(SETUP);
		await until(runId, 'refused');
		const { save } = store;
		store.save = async (id, record) => {
			if (!record.sandbox) {
				throw new Error('ENOSPC: no space left on device');
			}
			await save.call(store, id, record);
		};
		await session.continueWithout(runId);
		const { message, record } = await until(runId, 'refused');
		assert.match(message, /privileged.*\. The audit could not go on without it: ENOSPC: no space left on device\.$/);
		assert.strictEqual(record.sandbox, true);

		// Stopped while it is saved, it is gone.
		store.save = async () => {
			session.stop(runId);
			throw new Error('ENOSPC: no space left on device');
		};
		const again = session.continueWithout(runId);
		await again;
		assert.strictEqual(session.busyWith, undefined);
		assert.strictEqual(session.failure, undefined);
		assert.deepStrictEqual(await store.list(), []);

		store.save = save;
	});

	test('stopping a preparation leaves neither a sandbox nor a run', async () => {
		const runId = await session.start(SETUP);
		await until(runId, 'preparing', ({ steps }) => steps.length === 5);
		session.stop(runId);
		await idle();
		assert.strictEqual(await session.screen(runId), undefined);
		assert.deepStrictEqual(await store.list(), []);
		assert.strictEqual(session.failure, undefined, 'a stop is not a failure');
	});

	test('an agent that cannot be opened still leaves the sentence to paste', async () => {
		make({}, { failWith: new ImplementError('unsupported', 'Renamed.') });
		const runId = await session.start(SETUP);
		const screen = await until(runId, 'handover', ({ error }) => error !== undefined);
		assert.strictEqual(screen.error, 'Renamed.');
		assert.ok(screen.sentence);
	});

	test('one at a time, and ending one by hand frees the place', async () => {
		const runId = await session.start(SETUP);
		await until(runId, 'handover');
		await assert.rejects(session.start(SETUP), /still going/);
		assert.match(session.cannotReproduce()!, /still going/);
		assert.strictEqual((await session.setup()).busy?.runId, runId);
		await session.end(runId);
		assert.strictEqual(up.size, 0);
		const screen = await until(runId, 'results');
		assert.strictEqual(screen.status, 'ended');
		assert.strictEqual(screen.record.endedByUser, true);
	});

	test('a new window goes on with the audit that was going, and clears what nobody needs', async () => {
		const runId = await session.start(SETUP);
		await until(runId, 'handover');
		session.dispose();
		assert.strictEqual(up.size, 1, 'closing the window does not take the agent’s sandbox away');

		const left = `${sandboxId(scratch.repo, runId)}-r1`;
		up.set(left, up.values().next().value!);
		make();
		await session.resume();
		assert.strictEqual(session.busyWith, runId);
		assert.deepStrictEqual([...up.keys()], [sandboxId(scratch.repo, runId)]);
		attacked(runId);
		finished(runId);
		const { replays } = await until(runId, 'results', ({ record }) => record.endedAt !== undefined);
		assert.strictEqual(replays[0].answer, 'shown');
	});

	test('a window that closed in the middle of a look does not finish the audit', async () => {
		let goOn = (): void => undefined;
		let gate: Promise<void> | undefined;
		let held = 0;
		make({
			runner: (request) => {
				const wait = gate;
				if (!wait) {
					return runProcess(request);
				}
				held++;
				return { completed: wait.then(() => runProcess(request).completed), cancel: () => undefined };
			}
		});
		const runId = await session.start(SETUP);
		await until(runId, 'handover');
		gate = new Promise((done) => (goOn = done));
		attacked(runId);
		finished(runId);
		for (let i = 0; held === 0 && i < 200; i++) {
			await new Promise((done) => setTimeout(done, 10));
		}
		assert.ok(held > 0, 'the results are being checked');
		session.dispose();
		gate = undefined;
		goOn();
		// As long as the next window needs to finish it, and then some.
		await new Promise((done) => setTimeout(done, 1_500));
		assert.deepStrictEqual(did, ['build checkout'], 'the attacks and the copy are the next window’s');
		assert.strictEqual((await store.record(runId))?.endedAt, undefined);
	});

	/** The window whose connection went: it runs on, and nobody sees it. */
	const loseWindow = (extra: Partial<AuditSessionDeps> = {}): AuditSession => {
		const old = session;
		make(extra);
		return old;
	};
	const copyBegun = async (): Promise<void> => {
		for (let i = 0; up.size === 0 && i < 200; i++) {
			await new Promise((done) => setTimeout(done, 10));
		}
		assert.strictEqual(up.size, 1);
	};
	const letGo = async (old: AuditSession): Promise<void> => {
		for (let i = 0; old.busyWith && i < 200; i++) {
			await new Promise((done) => setTimeout(done, 20));
		}
		assert.strictEqual(old.busyWith, undefined, 'the old window lets go');
		old.dispose();
	};

	test('an audit that was ready when the connection went is handed over from the next window', async () => {
		make({}, { hangs: true });
		const runId = await session.start(SETUP);
		const before = await until(runId, 'handover');
		const old = loseWindow();
		await session.resume();
		const screen = await until(runId, 'handover');
		assert.strictEqual(screen.takenOver, true, 'whether the agent opened there is not known');
		assert.deepStrictEqual([screen.sentence, screen.command], [before.sentence, before.command]);
		assert.ok(existsSync(path.join(store.folder(runId), 'prompt.md')));
		assert.deepStrictEqual([up.size, did], [1, ['build checkout']], 'with the copy it was given');
		await letGo(old);

		await session.handOverAgain(runId);
		assert.strictEqual(agent.requests[0].message, before.sentence);
		assert.strictEqual((await until(runId, 'handover')).takenOver, undefined);
		attacked(runId);
		finished(runId);
		const { replays } = await until(runId, 'results', ({ record }) => record.endedAt !== undefined);
		assert.strictEqual(replays.length, 1, 'and only one of the two windows ran the attacks again');
	});

	test('one still being prepared then goes on in the next window once it is ready', async () => {
		let goOn = (): void => undefined;
		building = new Promise((done) => (goOn = done));
		const runId = await session.start(SETUP);
		await copyBegun();
		const old = loseWindow();
		await session.resume();
		const { steps } = await until(runId, 'preparing');
		assert.match(steps[0].title, /Another VS Code window/);
		assert.strictEqual(up.size, 1, 'nothing is taken from under the window that builds it');
		await assert.rejects(session.start(SETUP), /still going/);
		goOn();
		assert.ok((await until(runId, 'handover')).command);
		await letGo(old);
		assert.deepStrictEqual([up.size, did], [1, ['build checkout']]);
	});

	test('stopping it from the next window stops it in the old one', async () => {
		let goOn = (): void => undefined;
		building = new Promise((done) => (goOn = done));
		const runId = await session.start(SETUP);
		await copyBegun();
		const old = loseWindow();
		await session.resume();
		session.stop(runId);
		assert.strictEqual(session.busyWith, undefined);
		await new Promise((done) => setTimeout(done, 100));
		goOn();
		await letGo(old);
		assert.deepStrictEqual([await store.list(), up.size], [[], 0], 'no run comes back, and no copy stays');
	});

	test('a window that went silent before it was ready leaves nothing to wait for', async () => {
		building = new Promise(() => undefined);
		const runId = await session.start(SETUP);
		await copyBegun();
		const old = loseWindow({ lostMs: 300 });
		await session.resume();
		assert.strictEqual(session.busyWith, runId);
		old.dispose();
		await idle();
		assert.match(session.failure ?? '', /is gone, and it was not ready/);
		assert.deepStrictEqual([await store.list(), up.size], [[], 0]);
	});

	test('a refused sandbox is still the user’s to answer after the connection went', async () => {
		buildError = new Error('web: `privileged` is not something a sealed copy can have');
		const runId = await session.start(SETUP);
		await until(runId, 'refused');
		const old = loseWindow();
		await session.resume();
		assert.match((await until(runId, 'refused')).message, /privileged/);
		await letGo(old);
		await session.continueWithout(runId);
		assert.strictEqual((await until(runId, 'handover')).command, undefined);
		assert.strictEqual((await store.record(runId))?.refused, undefined);
	});

	test('the request names what was chosen, and the only way in', async () => {
		const runId = await session.start({ ...SETUP, scopes: ['src'], maxAgents: 12, profile: 'deep' });
		const { command, record } = await until(runId, 'handover');
		assert.strictEqual(record.label, 'API');
		const prompt = readFileSync(path.join(store.folder(runId), 'prompt.md'), 'utf8');
		for (const part of [
			store.skillCopy,
			store.folder(runId),
			record.head,
			'`deep`',
			'only these folders: `src`',
			'**12**',
			'http://web',
			`${command} attack <finding> --agent <id> < script`,
			'--skip-symlinks',
			'`if-proven.json`'
		]) {
			assert.ok(prompt.includes(part.replace(/\\/g, '/')), part);
		}
	});

	test('a scope cannot leave the repository', async () => {
		for (const scope of ['..', '../other', 'src/../../x', 'a\nb']) {
			await assert.rejects(session.start({ ...SETUP, scopes: [scope] }), /not a folder/);
		}
		await assert.rejects(session.preview(['..'], undefined, new AbortController().signal), /not a folder/);
	});

	test('the setup screen says what it takes, and what would be in the copy', async () => {
		scratch.write(scratch.repo, '.env', 'KEY=1');
		scratch.git(scratch.repo, 'add', '-f', '.env');
		const preview = await session.preview([], undefined, new AbortController().signal);
		assert.ok(preview.units > 0 && preview.agents >= preview.units);
		assert.deepStrictEqual(preview.secrets, ['.env']);
		assert.strictEqual(preview.dirty, true);
		const { scopes, noSandbox, skills, defaults } = await session.setup();
		assert.strictEqual(skills.cloudflare.commit, 'c0ffee');
		assert.strictEqual(defaults.skillId, 'cloudflare');
		assert.deepStrictEqual(scopes, [{ label: 'API', folder: 'src' }]);
		assert.strictEqual(noSandbox, undefined);
	});

	test('an audit needs a skill there is', async () => {
		const setup = { ...SETUP, skillId: 'theirs' } as unknown as AuditSetup;
		await assert.rejects(session.start(setup), /Choose the skill/);
		assert.deepStrictEqual(await store.list(), []);
	});

	/** A branch with a `server.mjs` of its own, which is not checked out anywhere. */
	function branch(): string {
		scratch.git(scratch.repo, 'switch', '--quiet', '-c', 'feat/export');
		scratch.write(scratch.repo, 'src/server.mjs', '1\n2\n3\n4\n5\n6\n7\n8\n9\n10\n');
		scratch.git(scratch.repo, 'commit', '--quiet', '-am', 'export');
		scratch.git(scratch.repo, 'switch', '--quiet', 'main');
		// Too short for the findings, so only the branch's own file passes their check.
		scratch.write(scratch.repo, 'src/server.mjs', 'one\n');
		scratch.git(scratch.repo, 'commit', '--quiet', '-am', 'shorter');
		return scratch.git(scratch.repo, 'rev-parse', 'feat/export').trim();
	}
	const REF = 'refs/heads/feat/export';
	const codeFolders = (): string[] => {
		const home = path.join(scratch.root, 'worktrees', 'audit');
		return existsSync(home) ? readdirSync(home) : [];
	};
	const noCode = async (): Promise<void> => {
		for (let i = 0; codeFolders().length > 0 && i < 200; i++) {
			await new Promise((done) => setTimeout(done, 20));
		}
		assert.deepStrictEqual(codeFolders(), []);
	};

	test('another branch is audited at its last commit, and its results outlive its folder', async () => {
		const head = branch();
		const { branch: open, branches } = await session.setup();
		assert.strictEqual(open, 'main');
		assert.deepStrictEqual(branches.map(({ ref }) => ref).sort(), [REF, 'refs/heads/story/ST-1']);
		const preview = await session.preview([], REF, new AbortController().signal);
		assert.deepStrictEqual([preview.head, preview.branch, preview.dirty], [head, 'feat/export', false]);

		const runId = await session.start({ ...SETUP, ref: REF });
		const { record, checkout } = await until(runId, 'handover', () => agent.requests.length > 0);
		assert.deepStrictEqual([record.head, record.branch, record.ref, record.label], [head, 'feat/export', REF, 'app']);
		assert.ok(checkout && readFileSync(path.join(checkout, 'src', 'server.mjs'), 'utf8').endsWith('10\n'));
		const [copied] = up.values();
		assert.ok(copied.source.kind === 'checkout' && copied.source.folder === checkout, 'the copy is of the branch');
		const prompt = readFileSync(path.join(store.folder(runId), 'prompt.md'), 'utf8');
		assert.ok(prompt.includes(`| Target | \`${checkout.replace(/\\/g, '/')}\` |`));
		assert.match(prompt, /The target is not the folder you run in/);

		attacked(runId);
		finished(runId);
		await until(runId, 'results', (screen) => screen.record.endedAt !== undefined);
		await idle();
		await noCode();

		// The next window, where nothing is left of the branch but its commit.
		session.dispose();
		store = new AuditStore({ root: () => scratch.repo, runner: runProcess, skillFolder: SKILL });
		make();
		const { files } = await until(runId, 'results');
		assert.deepStrictEqual(files.findingsCheck, { ok: true });
		assert.strictEqual((await session.rows())[0].files.findings?.length, 3);
		assert.deepStrictEqual(codeFolders(), [], 'and reading them checked nothing out');
		assert.deepStrictEqual(await session.codeFor(runId), { commit: head });

		await session.fix(runId, FINGERPRINT);
		const fix = readFileSync(path.join(scratch.repo, agent.requests[0].handoffPath), 'utf8');
		assert.match(fix, /The audit was of `feat\/export`/);
		assert.match(fix, /not committed there is not tried/);
	});

	test('Reproduce takes the last commit of the branch it was, and says when there is none', async () => {
		branch();
		const runId = await session.start({ ...SETUP, ref: REF });
		await until(runId, 'handover', () => agent.requests.length > 0);
		attacked(runId);
		finished(runId);
		await until(runId, 'results', ({ record }) => record.endedAt !== undefined);
		await idle();

		scratch.git(scratch.repo, 'switch', '--quiet', 'feat/export');
		scratch.git(scratch.repo, 'commit', '--quiet', '--allow-empty', '-m', 'fix');
		const fixed = scratch.git(scratch.repo, 'rev-parse', 'HEAD').trim();
		scratch.git(scratch.repo, 'switch', '--quiet', 'main');
		digest = 'd2';
		codes(11, 11);
		await session.reproduce(runId, [FINGERPRINT]);
		const { replays } = await until(runId, 'results');
		assert.deepStrictEqual([replays[1].answer, replays[1].head], ['not-shown', fixed]);
		await noCode();

		scratch.git(scratch.repo, 'branch', '--quiet', '-D', 'feat/export');
		await assert.rejects(session.reproduce(runId, [FINGERPRINT]), /feat\/export is not there any more/);
		assert.strictEqual(session.busyWith, undefined);
	});

	test('looking through branches leaves one folder, and leaving the screen none', async () => {
		branch();
		for (const ref of ['refs/heads/story/ST-1', REF]) {
			await session.preview([], ref, new AbortController().signal);
		}
		for (let i = 0; codeFolders().length > 1 && i < 200; i++) {
			await new Promise((done) => setTimeout(done, 20));
		}
		assert.strictEqual(codeFolders().length, 1);
		session.leaveSetup();
		await noCode();
	});

	test('the copy is in the Environments section from the first moment until it is gone', async () => {
		const states = async (): Promise<string[]> =>
			(await session.copies()).map(({ state, about }) => `${state}: ${about}`);
		assert.deepStrictEqual(await states(), []);
		let goOn = (): void => undefined;
		building = new Promise((done) => (goOn = done));
		const runId = await session.start(SETUP);
		assert.deepStrictEqual(await states(), ['preparing: Preparing…'], 'before Docker knows of it');
		goOn();
		await until(runId, 'handover');
		assert.deepStrictEqual(await states(), ['running: Running · press Enter in Fake agent']);
		const [{ projectName, label, branch: of }] = await session.copies();
		assert.deepStrictEqual(
			[projectName, label, of],
			[`bfast-audit-${sandboxId(scratch.repo, runId)}`, 'app', 'main']
		);
		writeAgentFile(store.folder(runId), 'run-metadata.json', metadata('in_progress'));
		await until(runId, 'running');
		assert.deepStrictEqual(await states(), ['running: Running · under attack']);

		// A window that has just opened has not taken it over yet, and must not offer to remove it.
		session.dispose();
		make();
		assert.deepStrictEqual(await states(), ['running: Running']);
		await session.resume();
		const request = up.values().next().value!;
		await session.end(runId);
		assert.deepStrictEqual(await states(), []);
		up.set(sandboxId(scratch.repo, runId), request);
		assert.deepStrictEqual(await states(), ['left: Left over']);
	});

	test('results stay when the code they are about has changed since', async () => {
		const runId = await session.start(SETUP);
		await until(runId, 'handover');
		attacked(runId);
		finished(runId);
		await until(runId, 'results', ({ record }) => record.endedAt !== undefined);
		await idle();
		rmSync(path.join(scratch.repo, 'src', 'server.mjs'));
		session.dispose();
		store = new AuditStore({ root: () => scratch.repo, runner: runProcess, skillFolder: SKILL });
		make();
		assert.strictEqual((await until(runId, 'results')).status, 'complete');
		// What was checked is that very text. Anything else is checked anew.
		writeAgentFile(store.folder(runId), 'findings.json', [confirmed({ title: 'Another' })]);
		assert.strictEqual((await until(runId, 'results', ({ status }) => status !== 'complete')).status, 'unchecked');
	});

	test('what the agent does shows from Enter on, before it has written a single file', async () => {
		const runId = await session.start(SETUP);
		const { sentence } = await until(runId, 'handover');
		const say = (type: string, content: unknown, extra: object = {}): void =>
			writeAgentFile(
				path.join(scratch.root, 'claude', projectFolder(scratch.repo)),
				'session.jsonl',
				(said += `${JSON.stringify({ type, timestamp: new Date().toISOString(), message: { content, ...extra } })}\n`)
			);
		let said = '';
		say('user', sentence);
		say('assistant', [{ type: 'tool_use', id: 'a', name: 'Read', input: { file_path: 'SKILL.md' } }]);
		const running = await until(runId, 'running', ({ activity }) => activity?.now !== undefined);
		assert.strictEqual(running.status, 'running');
		assert.strictEqual(running.activity?.now?.text, 'Read SKILL.md');
		const [row] = await session.rows();
		assert.strictEqual(row.files.started, true, 'the sidebar knows it too');

		say('assistant', [{ type: 'text', text: 'Shall I start 38 agents?' }], { stop_reason: 'end_turn' });
		const { activity } = await until(runId, 'running', (screen) => screen.activity?.asks !== undefined);
		assert.strictEqual(activity?.asks, 'Shall I start 38 agents?');

		// The next window finds the same record.
		session.dispose();
		make();
		await session.resume();
		assert.ok((await until(runId, 'running')).activity?.lines.length);
		attacked(runId);
		finished(runId);
		await until(runId, 'results', ({ record }) => record.endedAt !== undefined);
	});

	test('on this machine too many agents are said, and that only the user can stop them', async () => {
		const runId = await session.start({ ...SETUP, maxAgents: 2 });
		const { sentence } = await until(runId, 'handover');
		agentsAtWork(path.join(scratch.root, 'claude', projectFolder(scratch.repo)), sentence, 2);
		assert.strictEqual((await until(runId, 'running')).overLimit, undefined);
		agentsAtWork(path.join(scratch.root, 'claude', projectFolder(scratch.repo)), sentence, 9);
		const { overLimit } = await until(runId, 'running', (screen) => screen.overLimit !== undefined);
		assert.match(overLimit!.detail, /BFAST cannot stop/);
	});

	test('the setup screen says why the agent may not ask', async () => {
		assert.strictEqual((await session.setup()).unasked, undefined);
		session.dispose();
		make({ unasked: async () => ['It starts in auto mode.'] });
		assert.deepStrictEqual((await session.setup()).unasked, ['It starts in auto mode.']);
	});

	test('what is kept is closed to the other users of the machine, also what an earlier version made', async function () {
		if (process.platform === 'win32') {
			this.skip();
		}
		const mode = (): string => (statSync(path.join(scratch.repo, '.bfast', 'security')).mode & 0o777).toString(8);
		const runId = await session.start(SETUP);
		await until(runId, 'handover');
		assert.strictEqual(mode(), '700');
		chmodSync(path.join(scratch.repo, '.bfast', 'security'), 0o775);
		session.dispose();
		make();
		await session.resume();
		await until(runId, 'handover', () => mode() === '700');
	});

	test('a hand-over whose request is gone is not waited for', async () => {
		const runId = await session.start(SETUP);
		// The agent is opened last, so by then the hand-over is on disk.
		await until(runId, 'handover', () => agent.requests.length > 0);
		session.dispose();
		rmSync(path.join(store.folder(runId), 'prompt.md'));
		make();
		await session.resume();
		assert.strictEqual(session.busyWith, undefined);
		assert.deepStrictEqual([await store.list(), up.size], [[], 0]);
	});

	test('an audit is deleted with all that came of it, but not while it is going', async () => {
		const kept = await session.start(SETUP);
		await until(kept, 'handover');
		await assert.rejects(session.delete(kept), /still going. End it/);
		assert.ok(await store.isEmpty(kept), 'the request alone is no result');
		attacked(kept);
		assert.strictEqual(await store.isEmpty(kept), false);
		await session.end(kept);

		const gone = await session.start(SETUP);
		await until(gone, 'handover');
		await session.end(gone);
		// Left over, as after a clean-up that failed.
		up.set(sandboxId(scratch.repo, gone), up.values().next().value!);
		await session.delete(gone);
		assert.strictEqual(up.size, 0, 'its copy goes too');
		assert.ok(!existsSync(store.folder(gone)));
		assert.strictEqual(await session.screen(gone), undefined);
		assert.deepStrictEqual((await store.list()).map(({ runId }) => runId), [kept], 'and only that one');
	});

	test('only an audit can be deleted, and only when its copy is gone', async () => {
		const runId = await session.start(SETUP);
		await until(runId, 'handover');
		await session.end(runId);
		for (const name of ['', '.', '..', '../skill', '2026-12-24T05-39-10.370Z']) {
			await assert.rejects(session.delete(name), /not there any more/);
		}
		assert.ok(existsSync(store.skillCopy));

		up.set(sandboxId(scratch.repo, runId), {} as SandboxRequest);
		removeError = new Error('Docker does not answer.');
		await assert.rejects(session.delete(runId), /does not answer/);
		assert.ok(await store.record(runId), 'its row is the only way to remove the copy later');
	});

	test('a finding is handed over to be fixed as a file, with its attack beside it', async () => {
		const runId = await session.start(SETUP);
		await until(runId, 'handover');
		attacked(runId);
		finished(runId);
		await until(runId, 'results', ({ record }) => record.endedAt !== undefined);
		await idle();
		await session.fix(runId, FINGERPRINT);
		const { handoffPath } = agent.requests[1];
		const text = readFileSync(path.join(scratch.repo, handoffPath), 'utf8');
		assert.match(text, /src\/server\.mjs:4/);
		assert.match(text, /1\.script/);
		await assert.rejects(session.fix(runId, 'other'), /not there/);
	});

	test('the audits are not taken for reviews of a ticket', async () => {
		const runId = await session.start(SETUP);
		await until(runId, 'handover');
		assert.deepStrictEqual(await new ReviewStore(() => scratch.repo).targets(), []);
		assert.deepStrictEqual(readdirSync(path.join(scratch.repo, '.bfast', 'security')).sort(), [
			'.gitignore',
			'audit',
			'skill'
		]);
		assert.strictEqual((await session.rows())[0].run.runId, runId);
	});

	test('a file named by a record stays in its folder', () => {
		assert.ok(store.inside('r', 'replays/x'));
		assert.strictEqual(store.inside('r', '../other'), undefined);
		assert.strictEqual(
			validatorMessage('ERROR: $[1].trace[1].line: 999 is past the last line\nFAIL: 1\n'),
			'999 is past the last line'
		);
	});
});
