// The security review tab, and the security audit's.
//
// One file per webview concern, joined in `index.ts`. See the note there.

// Node-free modules both, so nothing of the runner is bundled.
import type {
	ReviewOutcome,
	ReviewPreview,
	ReviewRecord,
	ReviewReport,
	ReviewStep
} from '../../audit/reviewReport';
import type { AuditSetup } from '../../audit/auditRun';
import type { AuditOutputOf, AuditPreview, AuditScreen } from '../../audit/auditView';
import type { FailOn } from '../../settings/auditSettings';

/** What this part of the webview sends to the extension host. */
export type ReviewToHost =
	| { type: 'reviewReady' }
	| { type: 'reviewStart' }
	| { type: 'reviewCancel' }
	/** Show the last finished review, from the setup screen. */
	| { type: 'openLastReview' }
	/**
	 * Open the place a finding names. The path was written by a model that read
	 * untrusted text, so the host joins it onto the checkout and refuses one that
	 * escapes.
	 */
	| { type: 'openFinding'; file: string; line: number }
	| { type: 'showReviewLog' }
	| { type: 'openReviewSettings' };

/** What the extension host sends back. */
export type HostToReview =
	/** What the tab is about. Sent on `reviewReady` and whenever it may have moved. */
	| {
			type: 'reviewContext';
			/** Absent for the workspace. */
			ticketId?: string;
			title?: string;
			/** Commit of the shipped skill. A finished review's own is in its record. */
			skill: string;
			available: boolean;
			/** Why a review cannot run, when it cannot. */
			unavailable?: string;
			failOn: FailOn;
			last?: { outcome: ReviewOutcome; finishedAt: string; text: string };
	  }
	/** What would be reviewed, a moment after the context: it reads the repository. */
	| { type: 'reviewPreview'; preview?: ReviewPreview; error?: string }
	/** A run is going, and this is where it has got to. */
	| { type: 'reviewStep'; step: ReviewStep; secondCheck: boolean }
	| { type: 'reviewLog'; line: string }
	/** The agent's heartbeat, replaced rather than appended. */
	| { type: 'reviewNote'; note: string }
	/** A finished review: this run's, or one read back from disk. */
	| {
			type: 'reviewReport';
			record: ReviewRecord;
			report: ReviewReport;
			message?: string;
			/** Set when the verdict could not be written onto the ticket. */
			recordError?: string;
	  }
	/** A run that ended with nothing to show for it. */
	| { type: 'reviewEnded'; outcome: ReviewOutcome; message?: string };

/** What the audit tab sends. Which audit it is about is the panel's to know. */
export type AuditToHost =
	| { type: 'auditReady' }
	/** Read what a scope holds, for the estimate. */
	| { type: 'auditPreview'; scopes: string[]; ref?: string }
	| { type: 'auditStart'; setup: AuditSetup }
	/** Stop preparing. */
	| { type: 'auditStop' }
	| { type: 'auditContinueWithout' }
	| { type: 'auditOpenAgent' }
	| { type: 'auditCopy'; what: 'sentence' | 'command' }
	/** Stop watching and remove the sandbox. From `refused`, back to the setup screen. */
	| { type: 'auditEnd' }
	| { type: 'auditOutput'; of: AuditOutputOf }
	/** A command's kept script: its text, or on the clipboard, or in an editor. */
	| { type: 'auditScript'; n: number; as: 'text' | 'copy' | 'open' }
	| { type: 'auditReproduce'; fingerprint: string }
	| { type: 'auditSkipReplay' }
	| { type: 'auditFix'; fingerprint: string }
	| { type: 'auditCreateTicket'; fingerprint: string }
	/** Like `openFinding`: the path is a model's, and the host checks it. */
	| { type: 'auditOpenPlace'; file: string; line: number }
	| { type: 'auditOpenReport' }
	| { type: 'auditOpenFolder' }
	| { type: 'auditShowRun'; runId: string }
	| { type: 'auditNew' }
	| { type: 'auditShowLog' }
	/** Give Claude a sign-in for the Isolated VM. */
	| { type: 'auditSignIn' }
	| { type: 'auditSettings' };

export type HostToAudit =
	/** The whole screen, each time something on it moved. */
	| {
			type: 'auditView';
			runId?: string;
			screen: AuditScreen;
			activity: readonly string[];
			/** Why the last preparation came to nothing. */
			failure?: string;
	  }
	| { type: 'auditPreview'; scopes: string[]; ref?: string; preview?: AuditPreview; error?: string }
	| { type: 'auditOutput'; of: AuditOutputOf; text: string }
	| { type: 'auditScript'; n: number; text: string };
