// The security audit tab. docs/audit/full-audit.md §The screens is the spec.
//
// The host sends the whole screen each time something moved, and this draws it:
// an audit is the coding agent's, runs for hours, and is on disk, so there is
// nothing to keep here but what the user picked and typed.

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import type { AuditSetup } from '../../audit/auditRun';
import { AUDIT_SKILL_IDS, AUDIT_SKILLS, shortDate, skillLink, type SkillVersions } from '../../audit/auditSkills';
import { checkBefore, modeText, profileText, setupText } from '../../audit/auditText';
import type { AuditBranch, AuditPreview, AuditScreen, VmState } from '../../audit/auditView';
import { count } from '../../audit/reviewReport';
import {
	AUDIT_MODES,
	AUDIT_PROFILES,
	isAgentCount,
	MAX_AUDIT_AGENTS,
	MIN_AUDIT_AGENTS,
	type AuditProfile
} from '../../settings/auditSettings';
import type { AuditToHost, HostToAudit } from '../../shared/protocol';
import { channel, getState, setState } from '../vscodeApi';
import { AuditResults } from './auditResults';
import { AuditRunning } from './auditRunning';
import { CheckIcon } from './icons';
import {
	Elapsed,
	ExperimentalTitle,
	ExperimentalNotice,
	Facts,
	Link,
	Notice,
	SkillCredit,
	Steps,
	type Fact,
	type UsedSkill
} from './securityParts';

const { onMessage, postMessage } = channel<AuditToHost, HostToAudit>();

export type Send = (message: AuditToHost) => void;
export type ScreenOf<K extends AuditScreen['kind']> = Extract<AuditScreen, { kind: K }>;
type View = Extract<HostToAudit, { type: 'auditView' }>;

/** Texts asked for by name, kept while the tab is open: what a command printed, and what it ran. */
export type Texts = Readonly<Record<string, string | undefined>>;

/** The skill this screen's audit follows, for the header each screen draws itself. None while it is being chosen. */
const Skill = createContext<UsedSkill | undefined>(undefined);

export function AuditApp() {
	const [view, setView] = useState<View>();
	const [preview, setPreview] = useState<Extract<HostToAudit, { type: 'auditPreview' }>>();
	const [texts, setTexts] = useState<Texts>({});

	useEffect(() => {
		const unsubscribe = onMessage((message) => {
			switch (message.type) {
				case 'auditView':
					setView(message);
					setState({ ...getState(), auditRun: message.runId ?? '' });
					break;
				case 'auditPreview':
					setPreview(message);
					break;
				case 'auditOutput':
					setTexts((known) => ({ ...known, [JSON.stringify(message.of)]: message.text }));
					break;
				case 'auditScript':
					setTexts((known) => ({ ...known, [`script ${message.n}`]: message.text }));
					break;
			}
		});
		postMessage({ type: 'auditReady' });
		return unsubscribe;
	}, []);

	if (!view) {
		return <div className="generate empty">Loading…</div>;
	}
	const { screen } = view;
	const used =
		screen.kind === 'setup' ? undefined : { id: screen.record.skillId, commit: screen.record.skill };
	return (
		<Skill.Provider value={used}>
			<div className="generate review audit tests">
				{screen.kind === 'setup' && <Setup screen={screen} preview={preview} failure={view.failure} />}
				{screen.kind === 'preparing' && <Preparing screen={screen} activity={view.activity} />}
				{screen.kind === 'refused' && <Refused screen={screen} />}
				{screen.kind === 'handover' && <Handover screen={screen} />}
				{screen.kind === 'running' && <AuditRunning screen={screen} texts={texts} send={postMessage} />}
				{screen.kind === 'results' && (
					<AuditResults
						screen={screen}
						activity={view.activity}
						texts={texts}
						send={postMessage}
					/>
				)}
			</div>
		</Skill.Provider>
	);
}

export function Header({ sub, children }: { sub: ReactNode; children?: ReactNode }) {
	const skill = useContext(Skill);
	return (
		<header className="review-header">
			<div className="generate-header">
				<h1 className="generate-title">
					<ExperimentalTitle>Security Audit</ExperimentalTitle>
				</h1>
				<p className="generate-subtitle">{sub}</p>
				{skill && <SkillCredit {...skill} />}
			</div>
			{children && <div className="generate-actions">{children}</div>}
		</header>
	);
}

/** Something to press, and only that. */
export function Button({
	kind = 'secondary',
	disabled,
	title,
	onClick,
	children
}: {
	kind?: 'primary' | 'secondary' | 'danger';
	disabled?: boolean;
	title?: string;
	onClick: () => void;
	children: ReactNode;
}) {
	return (
		<button
			type="button"
			className={`button${kind === 'primary' ? '' : ` ${kind}`}`}
			disabled={disabled}
			title={title}
			onClick={onClick}
		>
			{children}
		</button>
	);
}

function Setup({
	screen,
	preview: answer,
	failure
}: {
	screen: ScreenOf<'setup'>;
	preview?: Extract<HostToAudit, { type: 'auditPreview' }>;
	failure?: string;
}) {
	const [setup, setSetup] = useState<AuditSetup>(screen.defaults);
	const [agents, setAgents] = useState(String(screen.defaults.maxAgents));
	const [typed, setTyped] = useState('');
	const [starting, setStarting] = useState(false);
	const scopes = [
		...setup.scopes,
		...typed
			.split(',')
			.map((folder) => folder.trim().replace(/^\.\/|\/+$/g, ''))
			.filter(Boolean)
	];
	const branch = screen.branches.find((entry) => entry.ref === setup.ref);
	// Without one it is the folder that is open here, work in progress included. A
	// branch that is gone is none either: what is estimated is what is audited.
	const ref = branch?.ref;
	const gone = setup.ref !== undefined && !branch;
	const key = [ref ?? '', ...scopes].join(',');

	useEffect(() => {
		// Typing a folder is not worth a read of the repository per letter.
		const timer = setTimeout(() => postMessage({ type: 'auditPreview', scopes, ref }), typed ? 500 : 0);
		return () => clearTimeout(timer);
	}, [key]);
	// The host answers a start with another screen, or with why there is none.
	useEffect(() => setStarting(false), [screen]);

	const current = answer && [answer.ref ?? '', ...answer.scopes].join(',') === key ? answer : undefined;
	const preview = current?.preview;
	const limit = Number(agents);
	const badLimit = !isAgentCount(limit);
	const inVm = setup.mode === 'isolated-vm';
	const sandbox = inVm || (setup.sandbox && !screen.noSandbox);
	const agent = inVm ? 'Claude Code' : screen.agent;
	const unasked = inVm ? [] : (screen.unasked ?? []);
	const blocked = inVm
		? !screen.vm || screen.vm.checking || screen.vm.refusal !== undefined || !screen.vm.hasKey
		: screen.unavailable !== undefined;
	const change = (patch: Partial<AuditSetup>): void => setSetup((now) => ({ ...now, ...patch }));

	return (
		<>
			<Header sub="Your coding agent attacks a sealed copy of this app.">
				<Link onClick={() => postMessage({ type: 'auditSettings' })}>Open settings</Link>
			</Header>
			<ExperimentalNotice>
				<strong>Security audits are experimental.</strong> A finding can be wrong, and a real defect can be
				missed. {checkBefore(setup.mode, agent, unasked.length > 0)}
			</ExperimentalNotice>
			{unasked.length > 0 && (
				<Notice tone="failed">
					<strong>{agent} may run commands on this machine without asking you.</strong> A sentence hidden in the
					code could talk an agent into one.
					<ul className="review-missing">
						{unasked.map((reason) => (
							<li key={reason}>
								<Marked text={reason} />
							</li>
						))}
					</ul>
					{screen.vm && 'Or choose Isolated VM, where an agent cannot reach this machine.'}
				</Notice>
			)}
			{failure && <Notice tone="failed">The audit was not started. {failure}</Notice>}
			{screen.busy && (
				<Notice tone="attention">
					The audit of {screen.busy.label} is still going, and there is one at a time.{' '}
					<Link
						onClick={() => postMessage({ type: 'auditShowRun', runId: screen.busy?.runId ?? '' })}
					>
						Open it
					</Link>
				</Notice>
			)}
			<div className="generate-columns">
				<div className="generate-main">
					<SkillChoice
						chosen={setup.skillId}
						versions={screen.skills}
						onChoose={(skillId) => change({ skillId })}
					/>
					{screen.vm && (
						<section className="generate-section">
							<h2 className="generate-heading">Where it runs</h2>
							<div className="audit-choices">
								{AUDIT_MODES.map((mode) => (
									<label className="audit-choice" key={mode}>
										<input
											type="radio"
											name="auditMode"
											checked={setup.mode === mode}
											onChange={() => change({ mode })}
										/>
										<span>
											{modeText(mode).label}
											<span className="review-sub">{modeText(mode).about}</span>
										</span>
									</label>
								))}
							</div>
							{inVm && <VmNotice vm={screen.vm} />}
						</section>
					)}
					{(screen.branches.length > 0 || gone) && (
						<section className="generate-section">
							<h2 className="generate-heading">Branch</h2>
							<select
								className="settings-input"
								aria-label="Branch"
								value={branch ? branch.ref : ''}
								onChange={(event) => change({ ref: event.target.value || undefined })}
							>
								<option value="">{screen.branch || 'No branch'} (open here)</option>
								<BranchGroup label="Local" branches={screen.branches.filter((entry) => !entry.remote)} />
								<BranchGroup label="Remote" branches={screen.branches.filter((entry) => entry.remote)} />
							</select>
							<p className="settings-hint">
								{branch
									? 'Its last commit is audited. The branch you have open stays as it is.'
									: 'The folder as it is now, with work you have not committed yet.'}
							</p>
							{gone && (
								<Notice tone="attention">
									The branch you chose is not there any more. Choose another one, or audit what is open here.
								</Notice>
							)}
							{preview?.uncommitted && (
								<Notice tone="attention">
									Work in <code>{preview.uncommitted}</code> is not committed, so it is not audited. Commit it
									first if it should be.
								</Notice>
							)}
						</section>
					)}
					<section className="generate-section">
						<h2 className="generate-heading">Scope</h2>
						{screen.scopes.length > 0 && (
							<div className="audit-choices">
								<label className="audit-choice">
									<input
										type="checkbox"
										checked={setup.scopes.length === 0 && !typed}
										onChange={() => {
											change({ scopes: [] });
											setTyped('');
										}}
									/>
									The whole repository
								</label>
								{screen.scopes.map(({ label, folder }) => (
									<label className="audit-choice" key={folder}>
										<input
											type="checkbox"
											checked={setup.scopes.includes(folder)}
											onChange={(event) =>
												change({
													scopes: event.target.checked
														? [...setup.scopes, folder]
														: setup.scopes.filter((entry) => entry !== folder)
												})
											}
										/>
										<span>
											{label}
											{label !== folder && <span className="review-sub">{folder}</span>}
										</span>
									</label>
								))}
							</div>
						)}
						<div className="settings-field">
							<label className="settings-label" htmlFor="auditFolders">
								{screen.scopes.length > 0 ? 'Other folders' : 'Folders'}
							</label>
							<input
								id="auditFolders"
								className="settings-input"
								value={typed}
								placeholder="src/api, src/auth"
								onChange={(event) => setTyped(event.target.value)}
							/>
							<p className="settings-hint">
								{screen.scopes.length === 0 && 'Leave it empty for the whole repository. '}A narrow scope
								costs far less.
							</p>
						</div>
					</section>
					<section className="generate-section">
						<h2 className="generate-heading">Depth</h2>
						<div className="audit-choices">
							{AUDIT_PROFILES.map((profile: AuditProfile) => (
								<label className="audit-choice" key={profile}>
									<input
										type="radio"
										name="auditProfile"
										checked={setup.profile === profile}
										onChange={() => change({ profile })}
									/>
									<span>
										{profileText(profile).label}
										<span className="review-sub">{profileText(profile).about}</span>
									</span>
								</label>
							))}
						</div>
						<div className="settings-field">
							<label className="settings-label" htmlFor="auditAgents">
								Agent limit
							</label>
							<input
								id="auditAgents"
								className="settings-input audit-number"
								type="number"
								min={MIN_AUDIT_AGENTS}
								max={MAX_AUDIT_AGENTS}
								value={agents}
								onChange={(event) => setAgents(event.target.value)}
							/>
							{badLimit && (
								<p className="settings-error">
									A whole number from {MIN_AUDIT_AGENTS} to {MAX_AUDIT_AGENTS}.
								</p>
							)}
						</div>
					</section>
					{!inVm && (
						<section className="generate-section">
							<h2 className="generate-heading">Sandbox</h2>
							<label className="audit-choice">
								<input
									type="checkbox"
									checked={sandbox}
									disabled={screen.noSandbox !== undefined}
									onChange={(event) => change({ sandbox: event.target.checked })}
								/>
								<span>
									Attack a sealed copy of the stack
									<span className="review-sub">
										{screen.noSandbox ??
											'BFAST builds it with Docker and cuts its network off. Your own stack is not touched.'}
									</span>
								</span>
							</label>
							{!sandbox && (
								<Notice tone="attention">
									Without it the agents only read. Nothing they suspect can be confirmed.
								</Notice>
							)}
						</section>
					)}
				</div>
				<div className="generate-side">
					<section className="generate-section">
						<h2 className="generate-heading">What it takes</h2>
						{current?.error ? (
							<Notice tone="failed">{current.error}</Notice>
						) : preview ? (
							<Estimate preview={preview} limit={badLimit ? undefined : limit} inVm={inVm} />
						) : (
							<p className="generate-idle">{branch ? 'Reading the branch…' : 'Reading the repository…'}</p>
						)}
					</section>
					{preview && sandbox && preview.secrets.length > 0 && (
						<Notice tone="attention">
							{count(preview.secrets.length, 'committed file')} may hold a secret, and the agents will
							see {preview.secrets.length === 1 ? 'it' : 'them'} in the copy:
							<FileList files={preview.secrets} />
						</Notice>
					)}
					{preview && preview.links.length > 0 && (
						<section className="generate-section">
							<h2 className="generate-heading">Symbolic links</h2>
							<FileList files={preview.links} />
							<label className="audit-choice">
								<input
									type="checkbox"
									checked={setup.followLinks}
									onChange={(event) => change({ followLinks: event.target.checked })}
								/>
								<span>
									Let the agents follow them
									<span className="review-sub">A link can lead out of the repository.</span>
								</span>
							</label>
						</section>
					)}
					{!inVm && screen.unavailable && <Notice tone="failed">{screen.unavailable}</Notice>}
					<div className="generate-actions">
						<Button
							kind="primary"
							disabled={
								starting ||
								badLimit ||
								!preview ||
								blocked ||
								screen.busy !== undefined
							}
							onClick={() => {
								setStarting(true);
								postMessage({
									type: 'auditStart',
									setup: { ...setup, ref, scopes, maxAgents: limit, sandbox }
								});
							}}
						>
							Prepare
						</Button>
						<span className="generate-status">
							Then {agent} opens{inVm && ' in a terminal'}. It starts when you press Enter there.
						</span>
					</div>
				</div>
			</div>
		</>
	);
}

/** What the audit begins with: whose method the agents follow, and where to read it. */
function SkillChoice({
	chosen,
	versions,
	onChoose
}: {
	chosen: AuditSetup['skillId'];
	versions: SkillVersions;
	onChoose: (id: AuditSetup['skillId']) => void;
}) {
	return (
		<section className="generate-section">
			<h2 className="generate-heading">Skill</h2>
			<div className="audit-choices">
				{AUDIT_SKILL_IDS.map((id) => {
					const { name, author, about, repository } = AUDIT_SKILLS[id];
					const { commit, date } = versions[id];
					const { url, version } = skillLink(id, commit);
					return (
						<label className="audit-choice" key={id}>
							<input
								type="radio"
								name="auditSkill"
								checked={chosen === id}
								onChange={() => onChoose(id)}
							/>
							<span>
								{name}
								<span className="review-sub">{about}</span>
								<span className="review-sub">
									<a href={url}>{repository.replace('https://', '')}</a> by {author}
									{version && `, version ${[version, shortDate(date)].filter(Boolean).join(' of ')}`}
								</span>
							</span>
						</label>
					);
				})}
			</div>
		</section>
	);
}

/** A sentence with `code` in it. */
function Marked({ text }: { text: string }) {
	return text.split('`').map((part, index) => (index % 2 ? <code key={index}>{part}</code> : part));
}

/** What stands between the user and an audit in a virtual machine, one thing at a time. */
function VmNotice({ vm }: { vm: VmState }) {
	if (vm.checking) {
		return <p className="generate-idle">Looking whether this machine can run one…</p>;
	}
	if (vm.refusal) {
		return <Notice tone="failed">{vm.refusal}</Notice>;
	}
	if (!vm.hasKey) {
		return (
			<Notice tone="attention">
				It needs an Anthropic API key, since your Claude plan’s sign-in stays on this machine. Make one in the
				Claude Console, then <Link onClick={() => postMessage({ type: 'auditSignIn' })}>add it here</Link>.
			</Notice>
		);
	}
	return vm.firstTime ? (
		<Notice tone="quiet">The first audit also makes the machine’s disk: about four minutes and 4 GB.</Notice>
	) : null;
}

function BranchGroup({ label, branches }: { label: string; branches: readonly AuditBranch[] }) {
	return branches.length === 0 ? null : (
		<optgroup label={label}>
			{branches.map(({ ref, name, when }) => (
				<option key={ref} value={ref}>
					{name}
					{when && ` (${when})`}
				</option>
			))}
		</optgroup>
	);
}

function Estimate({ preview, limit, inVm }: { preview: AuditPreview; limit?: number; inVm: boolean }) {
	const short = limit !== undefined && preview.agents > limit;
	const rows: Fact[] = [
		[
			'Code',
			<>
				commit {preview.head.slice(0, 7)}
				{preview.dirty && ' and uncommitted changes'}
				{preview.branch && (
					<>
						{' on '}
						<code>{preview.branch}</code>
					</>
				)}
			</>
		],
		[
			'Estimate',
			`${count(preview.units, 'unit')}, about ${count(preview.agents, 'agent')} and ${duration(preview.hours)}`,
			inVm ? 'Billed to your API key.' : undefined
		],
		[
			'Threat model',
			preview.threatModel ? (
				<code>{preview.threatModel}</code>
			) : (
				'None found, so the agents have to guess who might attack the app.'
			)
		]
	];
	return (
		<>
			<Facts rows={rows} />
			{short && (
				<Notice tone="attention">
					The limit of {limit} is lower than the estimate. The audit will cover a part of the scope, and
					say which.
				</Notice>
			)}
		</>
	);
}

function duration(hours: number): string {
	return hours < 1 ? `${Math.max(5, Math.round((hours * 60) / 5) * 5)} minutes` : `${hours} hours`;
}

function FileList({ files }: { files: readonly string[] }) {
	return (
		<ul className="review-missing">
			{files.slice(0, 8).map((file) => (
				<li key={file}>
					<code>{file}</code>
				</li>
			))}
			{files.length > 8 && <li>and {files.length - 8} more</li>}
		</ul>
	);
}

function Preparing({ screen, activity }: { screen: ScreenOf<'preparing'>; activity: readonly string[] }) {
	return (
		<>
			<Header sub={setupText(screen.record)} />
			<div className="generate-columns">
				<div className="generate-main">
					<section className="generate-section">
						<h2 className="generate-heading">Preparing</h2>
						<Steps steps={screen.steps} />
					</section>
					<div className="generate-actions">
						<Button kind="danger" onClick={() => postMessage({ type: 'auditStop' })}>
							Stop
						</Button>
						<Elapsed from={screen.record.createdAt} />
					</div>
				</div>
				<div className="generate-side">
					<Activity lines={activity} />
				</div>
			</div>
		</>
	);
}

export function Activity({ lines }: { lines: readonly string[] }) {
	const [box, setBox] = useState<HTMLDivElement | null>(null);
	useEffect(() => {
		// In braces: `scrollTo` answers a promise in newer editors, and React would call it to clean up.
		box?.scrollTo({ top: box.scrollHeight });
	}, [box, lines]);
	return (
		<section className="generate-section">
			<h2 className="generate-heading">Activity</h2>
			<div className="generate-log" ref={setBox}>
				{lines.length === 0 ? (
					<p className="generate-idle">What Docker does shows here.</p>
				) : (
					lines.map((line, index) => (
						<div className="generate-log-line" key={index}>
							{line}
						</div>
					))
				)}
			</div>
		</section>
	);
}

function Refused({ screen }: { screen: ScreenOf<'refused'> }) {
	const inVm = screen.record.mode === 'isolated-vm';
	return (
		<>
			<Header sub={setupText(screen.record)} />
			<section className="generate-section">
				<h2 className="generate-heading">
					The {inVm ? 'virtual machine' : 'sandbox'} could not be made
				</h2>
				<Notice tone="failed">{screen.message}</Notice>
				{!inVm && (
					<p className="review-text">
						You can go on without a sandbox: the agents then only read the code, and nothing they suspect can
						be confirmed.
					</p>
				)}
				<div className="generate-actions">
					{!inVm && (
						<Button onClick={() => postMessage({ type: 'auditContinueWithout' })}>
							Continue without it
						</Button>
					)}
					<Button onClick={() => postMessage({ type: 'auditEnd' })}>Back</Button>
					<Button onClick={() => postMessage({ type: 'auditShowLog' })}>Show Log</Button>
				</div>
			</section>
		</>
	);
}

function Handover({ screen }: { screen: ScreenOf<'handover'> }) {
	const { record, sentence, command, checkout, error, takenOver } = screen;
	const inVm = record.mode === 'isolated-vm';
	return (
		<>
			<Header sub={setupText(record)} />
			<div className="generate-columns">
				<div className="generate-main">
					<Notice tone="attention">
						<strong>Nothing runs yet.</strong> The audit starts when you press Enter in {record.agent}.
					</Notice>
					<section className="generate-section">
						<h2 className="generate-heading">Press Enter in {record.agent} to start</h2>
						{inVm ? (
							error ? (
								<Notice tone="failed">{error}</Notice>
							) : (
								<p className="generate-status">It is open in a terminal, in the virtual machine.</p>
							)
						) : error ? (
							<Notice tone="failed">
								{error} The request is written, so you can paste this sentence into it yourself:
							</Notice>
						) : (
							<p className="generate-status">
								{takenOver
									? `This audit was prepared before this window opened. If ${record.agent} is not open with this sentence, open it again:`
									: `${record.agent} is open with this sentence filled in:`}
							</p>
						)}
						{!inVm && <pre className="tests-output">{sentence}</pre>}
						<p className="review-text">
							It first asks how many agents it may start. Answer in {record.agent}, not here.
						</p>
						<p className="review-text">
							{inVm
								? 'You can close this tab, or VS Code, and come back later.'
								: `You can close this tab and come back later. Keep VS Code open: ${record.agent} stops with it.`}
						</p>
						<div className="generate-actions">
							<Button kind="primary" onClick={() => postMessage({ type: 'auditOpenAgent' })}>
								Open {record.agent} again
							</Button>
							{!inVm && (
								<Button onClick={() => postMessage({ type: 'auditCopy', what: 'sentence' })}>
									Copy sentence
								</Button>
							)}
						</div>
					</section>
				</div>
				<div className="generate-side">
					{inVm ? (
						<section className="generate-section">
							<h2 className="generate-heading">The machine is ready</h2>
							<ul className="audit-ready">
								{[
									<>
										The app answers at <code>{record.entry}</code>
									</>,
									'The machine has no network. BFAST tried it from inside',
									'The agents have no Docker, and no file of this machine but the copy',
									'Messages to Claude are the only thing that gets out'
								].map((line, index) => (
									<li key={index}>
										<CheckIcon />
										<span>{line}</span>
									</li>
								))}
							</ul>
							<p className="generate-status">
								Closing the terminal does not stop it.
							</p>
						</section>
					) : command ? (
						<>
							<section className="generate-section">
								<h2 className="generate-heading">Sandbox is ready</h2>
								<ul className="audit-ready">
									{[
										<>
											The app answers at <code>{record.entry}</code>
										</>,
										'No Internet',
										'No service on this machine can be reached',
										'The source is read-only'
									].map((line, index) => (
										<li key={index}>
											<CheckIcon />
											<span>{line}</span>
										</li>
									))}
								</ul>
							</section>
							<section className="generate-section">
								<h2 className="generate-heading">When it asks for permission</h2>
								<p className="review-text">
									Allow commands that start with this. It is the only way into the sandbox:
								</p>
								<pre className="tests-output">{command}</pre>
								<p className="review-text">
									Refuse <code>docker</code>. It never needs that, and it would reach the rest of your
									machine.
								</p>
								<div>
									<Link onClick={() => postMessage({ type: 'auditCopy', what: 'command' })}>
										Copy command
									</Link>
								</div>
							</section>
						</>
					) : (
						<Notice tone="quiet">
							There is no sandbox. The agents only read the code, and nothing can be confirmed.
						</Notice>
					)}
					{checkout && (
						<section className="generate-section">
							<h2 className="generate-heading">Let it read the branch</h2>
							<p className="review-text">
								The code of <code>{record.branch}</code> is outside the folder {record.agent} runs in, so it
								may ask before it reads there. Allow it for this session:
							</p>
							<pre className="tests-output">{checkout}</pre>
						</section>
					)}
					<section className="generate-section">
						<h2 className="generate-heading">Changed your mind?</h2>
						<p className="generate-status">
							{inVm
								? 'End audit removes the virtual machine, and Claude Code with it.'
								: command
									? 'End audit removes the sandbox and stops watching.'
									: 'End audit stops watching.'}
						</p>
						<div>
							<Button onClick={() => postMessage({ type: 'auditEnd' })}>End audit</Button>
						</div>
					</section>
				</div>
			</div>
		</>
	);
}
