// The Scan tab's section for security reviews and audits: `audit.cloudflare`.
//
// In SonarQube's tab because both belong to the Code Quality section, and a
// section of its own because no scan setting applies to it. `effort` and
// `maxDiffBytes` are set by hand only: docs/audit/configuration.md.

import { modeText, profileText } from '../../../audit/auditText';
import { AUDIT_SKILLS } from '../../../audit/auditSkills';
import { failOnText } from '../../../audit/reviewText';
import {
	AUDIT_MODES,
	AUDIT_PROFILES,
	CONFIDENCE_LEVELS,
	DEFAULT_AUDIT_AGENTS,
	DEFAULT_AUDIT_MODE,
	DEFAULT_AUDIT_PROFILE,
	DEFAULT_FAIL_ON,
	DEFAULT_MIN_CONFIDENCE,
	DEFAULT_VM_CPUS,
	DEFAULT_VM_MEMORY,
	FAIL_ON_LEVELS,
	MAX_AUDIT_AGENTS,
	MAX_VM_CPUS,
	MAX_VM_MEMORY,
	MIN_AUDIT_AGENTS,
	MIN_VM_CPUS,
	MIN_VM_MEMORY,
	runsSecondCheck,
	type AuditMode,
	type AuditProfile,
	type Confidence,
	type FailOn
} from '../../../settings/auditSettings';
import { ModelSelect } from '../modelSelect';
import { ExperimentalTitle } from '../securityParts';
import { AUDIT_SECTION_ID } from './shared';
import type { SettingsFormState } from './useSettingsForm';

const CONFIDENCE_LABEL: Record<Confidence, string> = {
	high: 'Sure',
	medium: 'Fairly confident',
	low: 'Unsure'
};

export function AuditSection({ form }: { form: SettingsFormState }) {
	const { settings, updateAudit, auditError } = form;
	const audit = settings.audit?.cloudflare;
	const skill = AUDIT_SKILLS.cloudflare;
	const failOn = audit?.failOn ?? DEFAULT_FAIL_ON;
	const checkable = runsSecondCheck({ failOn, secondCheck: true });

	return (
		<details className="settings-section" id={AUDIT_SECTION_ID} open>
			<summary className="settings-summary">
				<ExperimentalTitle>Security reviews and audits</ExperimentalTitle>
			</summary>
			<p className="settings-hint">
				Both use the open-source <a href={skill.repository}>{skill.name}</a> by {skill.author} BFAST is not
				affiliated with Cloudflare.
			</p>

			<h3 className="settings-subheading">Review</h3>

			<div className="settings-field">
				<label className="settings-label" htmlFor="auditFailOn">
					Needs attention at
				</label>
				<select
					id="auditFailOn"
					className="settings-input"
					value={failOn}
					onChange={(event) => updateAudit({ failOn: event.target.value as FailOn })}
				>
					{FAIL_ON_LEVELS.map((level) => (
						<option key={level} value={level}>
							{failOnText(level)}
						</option>
					))}
				</select>
				<p className="settings-hint">
					Less severe findings are still listed.
				</p>
			</div>

			<div className="settings-field">
				<label className="settings-label" htmlFor="auditMinConfidence">
					Only when the reviewer is at least
				</label>
				<select
					id="auditMinConfidence"
					className="settings-input"
					value={audit?.minConfidence ?? DEFAULT_MIN_CONFIDENCE}
					onChange={(event) => updateAudit({ minConfidence: event.target.value as Confidence })}
				>
					{CONFIDENCE_LEVELS.map((level) => (
						<option key={level} value={level}>
							{CONFIDENCE_LABEL[level]}
						</option>
					))}
				</select>
			</div>

			<div className="settings-field">
				<label className="settings-label" htmlFor="auditSecondCheck">
					<input
						id="auditSecondCheck"
						type="checkbox"
						disabled={!checkable}
						checked={checkable && audit?.secondCheck === true}
						onChange={(event) => updateAudit({ secondCheck: event.target.checked || undefined })}
					/>{' '}
					Ask a second agent to check what needs attention
				</label>
				<p className="settings-hint">
					{checkable
						? 'It can only take a finding off the list of what needs attention, never add one. It costs a second run.'
						: 'Only when medium or low severity needs attention. Above that it drops too many real findings.'}
				</p>
			</div>

			<div className="settings-field">
				<label className="settings-label" htmlFor="auditBaseRef">
					Compare with
				</label>
				<input
					id="auditBaseRef"
					className="settings-input"
					type="text"
					spellCheck={false}
					value={audit?.baseRef ?? ''}
					placeholder="The branch the environment was created from"
					onChange={(event) => updateAudit({ baseRef: event.target.value })}
				/>
				<p className="settings-hint">
					A branch such as <code>main</code> or <code>origin/develop</code>. Used for the workspace,
					and for an environment that does not say which branch it was created from.
				</p>
			</div>

			<div className="settings-field">
				<label className="settings-label" htmlFor="auditModel">
					Model
				</label>
				<ModelSelect
					id="auditModel"
					className="settings-input"
					value={audit?.model}
					defaultLabel={`Same as the AI assistant${settings.ai?.model ? ` (${settings.ai.model})` : ''}`}
					onChange={(model) => updateAudit({ model })}
				/>
			</div>

			<h3 className="settings-subheading">Audit</h3>
			<p className="settings-hint">What the setup screen starts on.</p>
			<div className="settings-field">
				<label className="settings-label" htmlFor="auditMode">
					Where it runs
				</label>
				<select
					id="auditMode"
					className="settings-input"
					value={audit?.mode ?? DEFAULT_AUDIT_MODE}
					onChange={(event) => updateAudit({ mode: event.target.value as AuditMode })}
				>
					{AUDIT_MODES.map((mode) => (
						<option key={mode} value={mode}>
							{modeText(mode).label}
						</option>
					))}
				</select>
				<p className="settings-hint">{modeText(audit?.mode ?? DEFAULT_AUDIT_MODE).about}</p>
			</div>
			<div className="settings-field">
				<label className="settings-label" htmlFor="auditProfile">
					Depth
				</label>
				<select
					id="auditProfile"
					className="settings-input"
					value={audit?.profile ?? DEFAULT_AUDIT_PROFILE}
					onChange={(event) => updateAudit({ profile: event.target.value as AuditProfile })}
				>
					{AUDIT_PROFILES.map((profile) => (
						<option key={profile} value={profile}>
							{profileText(profile).label}
						</option>
					))}
				</select>
			</div>
			<div className="settings-field">
				<label className="settings-label" htmlFor="auditMaxAgents">
					Most agents in one audit
				</label>
				<input
					id="auditMaxAgents"
					className="settings-input settings-input-compact"
					type="number"
					min={MIN_AUDIT_AGENTS}
					max={MAX_AUDIT_AGENTS}
					value={audit?.maxAgents ?? ''}
					placeholder={String(DEFAULT_AUDIT_AGENTS)}
					onChange={(event) =>
						updateAudit({
							maxAgents: event.target.value === '' ? undefined : Number(event.target.value)
						})
					}
				/>
			</div>

			<h3 className="settings-subheading">Isolated VM</h3>
			<p className="settings-hint">
				Needs Docker on a Linux machine with KVM, and an Anthropic API key.
			</p>
			<div className="settings-field">
				<label className="settings-label" htmlFor="auditVmCpus">
					Processors
				</label>
				<input
					id="auditVmCpus"
					className="settings-input settings-input-compact"
					type="number"
					min={MIN_VM_CPUS}
					max={MAX_VM_CPUS}
					value={audit?.vmCpus ?? ''}
					placeholder={String(DEFAULT_VM_CPUS)}
					onChange={(event) =>
						updateAudit({ vmCpus: event.target.value === '' ? undefined : Number(event.target.value) })
					}
				/>
			</div>
			<div className="settings-field">
				<label className="settings-label" htmlFor="auditVmMemory">
					Memory, in GB
				</label>
				<input
					id="auditVmMemory"
					className="settings-input settings-input-compact"
					type="number"
					min={MIN_VM_MEMORY}
					max={MAX_VM_MEMORY}
					value={audit?.vmMemory ?? ''}
					placeholder={String(DEFAULT_VM_MEMORY)}
					onChange={(event) =>
						updateAudit({ vmMemory: event.target.value === '' ? undefined : Number(event.target.value) })
					}
				/>
				<p className="settings-hint">For your whole stack and the agents together.</p>
			</div>

			<h3 className="settings-subheading">Sandbox</h3>
			<div className="settings-field">
				<label className="settings-label" htmlFor="auditSandbox">
					<input
						id="auditSandbox"
						type="checkbox"
						checked={audit?.sandbox !== 'none'}
						onChange={(event) =>
							updateAudit({ sandbox: event.target.checked ? undefined : 'none' })
						}
					/>{' '}
					Attack a sealed copy of the stack
				</label>
				<p className="settings-hint">
					For Local Docker; an Isolated VM always has one. Without it nothing can be confirmed.
				</p>
			</div>
			<div className="settings-field">
				<label className="settings-label" htmlFor="auditEnvFile">
					Test values for the copy
				</label>
				<input
					id="auditEnvFile"
					className="settings-input"
					type="text"
					spellCheck={false}
					value={audit?.sandboxEnvFile ?? ''}
					placeholder="For example .env.audit"
					onChange={(event) => updateAudit({ sandboxEnvFile: event.target.value })}
				/>
				<p className="settings-hint">
					Only for a stack that does not start without a <code>.env</code>. Use made-up values, never
					real ones.
				</p>
			</div>
			{auditError && <p className="settings-error">{auditError}</p>}
		</details>
	);
}
