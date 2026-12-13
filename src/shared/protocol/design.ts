// The board's design tabs: one technical design document at a time.
//
// One file per webview concern, joined in `index.ts`. See the note there.

// `designDocument.ts` is Node-free for the same reason `testReport.ts` is: the
// store that writes these files imports `vscode`, and this module is bundled
// into every webview.
import type { DesignDocument, DesignSummary } from '../../design/designDocument';

/** What this part of the webview sends to the extension host. */
export type DesignToHost =
	/**
	 * A story or criterion row on a parent's tab, or the selected test case's
	 * title: open that ticket's own board.
	 */
	/**
	 * The board's design tabs.
	 *
	 * `id` is always the board's ticket, the way the Tests tab's messages are
	 * keyed — a reply that lands after the board moved on is dropped. `design` is
	 * a document id (`ERD-1`), unique within its ticket.
	 *
	 * There is deliberately no `designList`: the list rides on `ticketDetail`, so
	 * the tab bar is right the moment the board paints.
	 */
	| { type: 'designOpen'; id: string; design: string }
	| {
			type: 'designSave';
			id: string;
			design: string;
			body: string;
			/**
			 * The document's own `updatedAt`, as the webview last saw it — never the
			 * ticket's. The store refuses the write when disk has moved on.
			 */
			baseUpdatedAt?: string;
			/** Provenance for the history entry, when the body came from a run. */
			aiNote?: string;
	  }
	| { type: 'designCreate'; id: string; style: string; title: string }
	| { type: 'designRename'; id: string; design: string; title: string }
	/** The host confirms before deleting: a webview cannot open a modal. */
	| { type: 'designDelete'; id: string; design: string }
	/**
	 * An HTML style's page (UI Design): make the newest draft the approved page —
	 * "export it to the ticket". `baseUpdatedAt` is the document's own token,
	 * refused when disk moved on, exactly as `designSave`.
	 */
	| {
			type: 'pageApprove';
			id: string;
			design: string;
			/**
			 * The draft on screen (`PageDraftView.runId`). Refused unless it is
			 * still the newest: a run that finished, or another window, may have
			 * filed one since, and Approve must write the page the user looked at.
			 */
			runId: string;
			baseUpdatedAt?: string;
	  }
	/** Throw every waiting draft away. The approved page, if any, stays. */
	| { type: 'pageDiscard'; id: string; design: string }
	/**
	 * Show a page outside the frame: in the user's browser, or its HTML in an
	 * editor tab. `which` names the page by role, never by path — the host
	 * resolves the file, the `openSkillResource` rule.
	 */
	| {
			type: 'pageOpen';
			id: string;
			design: string;
			which: 'approved' | 'draft';
			target: 'browser' | 'editor';
	  };

/**
 * A page the frame can show: its text, already carrying BFAST's page policy
 * (`stampPageCsp`). Text rather than a uri because the frame is a `srcdoc` —
 * `withScriptNonce` in `design/uiDesign.ts` says why nothing else works.
 */
export interface PageView {
	html: string;
	/** Changes whenever the page does: the frame's key. */
	version: string;
	/** ISO 8601 — when it was approved or drafted. */
	at?: string;
}

/** The draft waiting for approval, and what it was asked for. */
export interface PageDraftView extends PageView {
	/** Which run filed it — what `pageApprove` names. */
	runId: string;
	instruction: string;
	note?: string;
	/** Remote addresses the page tries to load, which its policy blocks. */
	remote: string[];
}

/** What the extension host sends back. */
export type HostToDesign =
	/** One design document's full body, in answer to `designOpen`. */
	| { type: 'designDocument'; id: string; document: DesignDocument }
	/** A create, save or rename landed. `designs` is the refreshed tab bar. */
	| {
			type: 'designSaved';
			id: string;
			document?: DesignDocument;
			designs: DesignSummary[];
	  }
	| { type: 'designError'; id: string; design?: string; message: string }
	/**
	 * An HTML style's page state: the approved page and the newest draft, either
	 * absent. Sent when such a document opens, after every run on it, and after
	 * an approve or a discard — one message, one handler, whatever moved.
	 */
	| {
			type: 'designPage';
			id: string;
			design: string;
			approved?: PageView;
			draft?: PageDraftView;
			/** How many drafts are waiting, the newest included. */
			drafts: number;
	  };
