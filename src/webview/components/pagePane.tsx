// An HTML design style's tab (UI Design): the page itself, live, in a
// sandboxed frame — and while a draft is waiting, the three ways forward:
// approve it into the ticket, ask for changes, or throw it away.
// `docs/designs/ui-design.md` is the spec.
//
// The frame is the security boundary, and both of its halves are deliberate:
//
//   - `sandbox` **without** `allow-same-origin`: the page's script runs (a
//     mock-up that cannot be clicked through is a picture), but in an opaque
//     origin, so it can reach neither this webview's state nor
//     `acquireVsCodeApi`. A page arrives from an AI run or a `git pull`.
//   - `srcdoc`, with this board's nonce on the page's `<script>` tags
//     (`withScriptNonce`): a `srcdoc` inherits the board's policy, whose
//     scripts are nonce-only, and in VS Code nothing else loads at all — a
//     `src` is a nested navigation the webview's service worker never serves.
//     The inherited policy is also what keeps the page offline, and the host
//     stamps BFAST's page policy into the text besides (`stampPageCsp`).

import { useEffect, useMemo, useState } from 'react';
import { inlineHandlers, withScriptNonce } from '../../design/uiDesign';
import type { PageDraftView, PageView } from '../../shared/protocol';

/**
 * The nonce this document's own policy admits scripts by. Read from the
 * script that loaded the board — `nonce` is a property, not an attribute,
 * once the page has parsed.
 */
function boardNonce(): string {
	return document.querySelector<HTMLScriptElement>('script[nonce]')?.nonce ?? '';
}

/** What the board knows about one document's page; `undefined` until the host says. */
export interface PageState {
	approved?: PageView;
	draft?: PageDraftView;
	drafts: number;
	/** An approve or a discard is in flight. */
	busy?: boolean;
}

type Device = 'desktop' | 'tablet' | 'phone';

/** Frame widths: the breakpoints a mock-up is asked to hold at. */
const DEVICE_WIDTH: Record<Device, string> = {
	desktop: '100%',
	tablet: '768px',
	phone: '390px'
};

const DEVICE_LABEL: Record<Device, string> = {
	desktop: 'Desktop',
	tablet: 'Tablet',
	phone: 'Phone'
};

interface PagePaneProps {
	page?: PageState;
	/** The style's name in lower case — "ui design". */
	label: string;
	error?: string;
	/** A run is going: the draft it will replace is not the one to approve. */
	running: boolean;
	onApprove: () => void;
	onDiscard: () => void;
	onRequestChanges: () => void;
	onOpen: (which: 'approved' | 'draft', target: 'browser' | 'editor') => void;
}

export function PagePane({
	page,
	label,
	error,
	running,
	onApprove,
	onDiscard,
	onRequestChanges,
	onOpen
}: PagePaneProps) {
	const [device, setDevice] = useState<Device>('desktop');
	// A fresh draft is what the user came to see, so it takes the frame; they
	// switch back to the approved page to compare.
	const [view, setView] = useState<'approved' | 'draft'>('draft');
	const draftAt = page?.draft?.at;
	useEffect(() => setView('draft'), [draftAt]);

	const showing =
		view === 'draft' && page?.draft ? 'draft' : page?.approved ? 'approved' : undefined;
	const shown = showing === 'draft' ? page?.draft : showing === 'approved' ? page?.approved : undefined;
	const frameHtml = useMemo(
		() => (shown ? withScriptNonce(shown.html, boardNonce()) : ''),
		[shown]
	);
	const handlers = useMemo(() => (shown ? inlineHandlers(shown.html) : []), [shown]);

	if (!page) {
		return <p className="empty">Loading…</p>;
	}

	return (
		<div className="page">
			{error && <p className="detail-error">{error}</p>}

			{page.draft && (
				<div className="page-draft" role="status">
					<div className="page-draft-head">
						<strong>Draft waiting for approval</strong>
						<span className="page-muted">
							{formatWhen(page.draft.at)}
							{page.drafts > 1 ? ` · round ${page.drafts}` : ''} · not in the ticket yet
						</span>
					</div>
					{page.draft.instruction.trim().length > 0 && (
						<blockquote className="page-asked">{page.draft.instruction}</blockquote>
					)}
					{page.draft.remote.length > 0 && (
						<p className="page-warning">
							The page tries to load {page.draft.remote.length} remote{' '}
							{page.draft.remote.length === 1 ? 'resource' : 'resources'} (
							{page.draft.remote.slice(0, 2).join(', ')}
							{page.draft.remote.length > 2 ? ', …' : ''}), which the preview blocks — ask for it to
							be inlined.
						</p>
					)}
					<div className="page-draft-actions">
						<button
							type="button"
							className="button"
							disabled={page.busy || running}
							onClick={onApprove}
							title="Save this page into the ticket folder, beside the design document"
						>
							Approve &amp; save to ticket
						</button>
						<button
							type="button"
							className="button secondary"
							disabled={page.busy || running}
							onClick={onRequestChanges}
							title="Tell the assistant what to change — it continues the same conversation"
						>
							Request changes…
						</button>
						<button
							type="button"
							className="button secondary"
							disabled={page.busy || running}
							onClick={onDiscard}
						>
							Discard draft
						</button>
						{page.draft.note && <span className="page-muted page-note">{page.draft.note}</span>}
					</div>
				</div>
			)}

			{!shown ? (
				<p className="empty">
					Nothing designed yet. Tell the AI assistant which screens this {label} should show — it
					looks at the project’s earlier designs and the running application first, then draws a
					page you can click through here before anything is saved.
				</p>
			) : (
				<>
					<div className="page-toolbar">
						{page.draft && page.approved && (
							<div className="ai-review-views page-views" role="tablist" aria-label="Page">
								<button
									type="button"
									role="tab"
									aria-selected={showing === 'draft'}
									className={showing === 'draft' ? 'tab active' : 'tab'}
									onClick={() => setView('draft')}
								>
									Draft
								</button>
								<button
									type="button"
									role="tab"
									aria-selected={showing === 'approved'}
									className={showing === 'approved' ? 'tab active' : 'tab'}
									onClick={() => setView('approved')}
								>
									Approved
								</button>
							</div>
						)}
						<div className="page-devices" role="group" aria-label="Preview width">
							{(Object.keys(DEVICE_WIDTH) as Device[]).map((option) => (
								<button
									key={option}
									type="button"
									className={device === option ? 'tab active' : 'tab'}
									aria-pressed={device === option}
									onClick={() => setDevice(option)}
								>
									{DEVICE_LABEL[option]}
								</button>
							))}
						</div>
						<div className="page-open">
							<button
								type="button"
								className="button secondary"
								onClick={() => onOpen(showing!, 'browser')}
							>
								Open in browser
							</button>
							<button
								type="button"
								className="button secondary"
								onClick={() => onOpen(showing!, 'editor')}
							>
								Open HTML
							</button>
						</div>
					</div>
					{handlers.length > 0 && (
						<p className="page-warning">
							This page uses inline event handlers ({handlers.slice(0, 3).join(', ')}
							{handlers.length > 3 ? ', …' : ''}), which the preview cannot run — those controls
							will not respond here. Open it in the browser, or ask for listeners added from the
							page’s script.
						</p>
					)}
					<div className="page-stage">
						<iframe
							// The key drops a frame whose page had wandered off through its
							// own links, and resets one whose script had changed its state.
							key={shown.version}
							className="page-frame"
							style={{ width: DEVICE_WIDTH[device] }}
							srcDoc={frameHtml}
							title={`${label} — ${showing}`}
							sandbox="allow-scripts allow-forms allow-modals"
							referrerPolicy="no-referrer"
						/>
					</div>
				</>
			)}
		</div>
	);
}

/** "13 Dec 2026, 14:05" — the locale's, short, enough to tell two rounds apart. */
function formatWhen(iso: string | undefined): string {
	if (!iso) {
		return '';
	}
	const date = new Date(iso);
	return Number.isNaN(date.getTime())
		? ''
		: date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}
