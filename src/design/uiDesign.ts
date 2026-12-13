// The pure half of an HTML design style (UI Design): reading a page out of an
// AI answer, and stamping the content security policy every page is shown
// under. `docs/designs/ui-design.md` is the specification.
//
// Node-free and `vscode`-free, the `designDocument.ts` rule: the webview and
// the tests import it, and nothing here touches a file.

/**
 * The policy a page is shown under: everything it needs inline, nothing
 * fetched. A page arrives from an AI run or a `git pull`, and opening a ticket
 * must not phone home — the rule `markdown.tsx` follows for a remote image.
 *
 * `'unsafe-inline'` for scripts is what a page *is* — a clickable mock-up — and
 * it is safe only because the frame that shows it is sandboxed without
 * `allow-same-origin`, so its scripts cannot reach the board or the VS Code API.
 */
export const UI_PAGE_CSP = [
	`default-src 'none'`,
	`style-src 'unsafe-inline'`,
	`script-src 'unsafe-inline'`,
	`img-src data: blob:`,
	`font-src data:`,
	`media-src data: blob:`
].join('; ');

/** The `<meta>` element `stampPageCsp` writes. */
export const UI_PAGE_CSP_META = `<meta http-equiv="Content-Security-Policy" content="${UI_PAGE_CSP}">`;

/** Every CSP `<meta>` a page carries, whatever its quoting or case. */
const CSP_META =
	/<meta\b[^>]*http-equiv\s*=\s*["']?content-security-policy["']?[^>]*>\s*/gi;

/** The opening of a whole HTML document. */
const DOCUMENT_START = /<!doctype\s+html[^>]*>|<html[\s>]/i;
const DOCUMENT_END = /<\/html\s*>/gi;

/**
 * The HTML page in an answer, or `undefined` when there is none.
 *
 * Forgiving the way `parseTitleList` is: the skill asks for the page and
 * nothing else, and a model periodically opens with a sentence, wraps the page
 * in ```html, or closes with "Let me know if…". Everything outside the first
 * document start and the **last** `</html>` is dropped — the last, because a
 * page may legitimately carry the string inside a script. A document start
 * with no `</html>` is still a page (a browser closes it), so the answer is
 * taken to its end, minus a trailing fence.
 */
export function extractHtmlDocument(answer: string): string | undefined {
	const start = DOCUMENT_START.exec(answer);
	if (!start) {
		return undefined;
	}

	let end = -1;
	for (const match of answer.matchAll(DOCUMENT_END)) {
		if (match.index !== undefined && match.index > start.index) {
			end = match.index + match[0].length;
		}
	}

	const page =
		end === -1
			? answer.slice(start.index).replace(/\n?\s*(`{3,}|~{3,})\s*$/, '')
			: answer.slice(start.index, end);
	return `${page.trim()}\n`;
}

/**
 * The page with BFAST's policy as its only CSP.
 *
 * Any policy the page carried is removed first: two `<meta>` policies both
 * apply, so a looser one left in place would change nothing — but a stricter
 * one would break the mock-up for no reason the user could see, and the point
 * is that the policy a page runs under is always this one. Placed first inside
 * `<head>`, since a policy applies only to what follows it.
 */
export function stampPageCsp(html: string): string {
	const stripped = html.replace(CSP_META, '');

	const head = /<head\b[^>]*>/i.exec(stripped);
	if (head) {
		const at = head.index + head[0].length;
		return `${stripped.slice(0, at)}\n${UI_PAGE_CSP_META}${stripped.slice(at)}`;
	}

	const root = /<html\b[^>]*>/i.exec(stripped);
	if (root) {
		const at = root.index + root[0].length;
		return `${stripped.slice(0, at)}\n<head>${UI_PAGE_CSP_META}</head>${stripped.slice(at)}`;
	}

	const doctype = /<!doctype\s+html[^>]*>/i.exec(stripped);
	const at = doctype ? doctype.index + doctype[0].length : 0;
	return `${stripped.slice(0, at)}\n<head>${UI_PAGE_CSP_META}</head>\n${stripped.slice(at)}`;
}

/** What a CSP nonce may be made of; anything else is not stamped into a page. */
const NONCE = /^[A-Za-z0-9+/=_-]+$/;

/**
 * The page as the board's frame may run it. The frame is a `srcdoc`, which
 * inherits the board's own policy — scripts by nonce only — so the page's
 * scripts carry the board's nonce or never run. VS Code leaves no other way:
 * a `src` naming the page is a navigation of a nested frame, which the
 * webview's service worker never sees, so it goes to the network and fails;
 * `blob:` and `data:` inherit the policy exactly as `srcdoc` does.
 *
 * Safe because the frame is sandboxed without `allow-same-origin`: the nonce
 * admits a script only in a document that inherited this policy, and the page
 * cannot reach the board's — the one other such document. What it cannot
 * rescue is an inline event-handler attribute (`onclick="…"`), which no nonce
 * covers; `inlineHandlers` finds those so the board can say so.
 */
export function withScriptNonce(html: string, nonce: string): string {
	if (!NONCE.test(nonce)) {
		return html;
	}
	return html.replace(/<script\b/gi, `<script nonce="${nonce}"`);
}

/**
 * The inline event-handler attributes a page carries — `onclick`, `oninput`…
 * — distinct names, in order. The preview cannot run them (see
 * `withScriptNonce`); a browser can, so the page itself is not wrong, only
 * not clickable here.
 */
export function inlineHandlers(html: string): string[] {
	const found = new Set<string>();
	// Inside a start tag: whitespace, `on<letters>`, optional space, `=`.
	const tag = /<[a-z][a-z0-9-]*\b[^>]*>/gi;
	for (const element of html.matchAll(tag)) {
		for (const attribute of element[0].matchAll(/\s(on[a-z]+)\s*=/gi)) {
			found.add(attribute[1].toLowerCase());
		}
	}
	return [...found];
}

/**
 * The remote addresses a page tries to load — a CDN script, a web font, a
 * stock photo. The policy blocks every one of them, so the page will look
 * wrong where it relied on one; the board says so rather than leaving a
 * half-styled mock-up unexplained. Links (`<a href>`) are not loads and are
 * not counted.
 */
export function remoteReferences(html: string): string[] {
	const found = new Set<string>();
	const patterns = [
		/<(?:script|img|iframe|source|video|audio|embed)\b[^>]*\bsrc\s*=\s*["']?(https?:\/\/[^"'\s>]+)/gi,
		/<link\b[^>]*\bhref\s*=\s*["']?(https?:\/\/[^"'\s>]+)/gi,
		/url\(\s*["']?(https?:\/\/[^"')\s]+)/gi,
		/@import\s+["'](https?:\/\/[^"']+)/gi
	];
	for (const pattern of patterns) {
		for (const match of html.matchAll(pattern)) {
			found.add(match[1]);
		}
	}
	return [...found];
}

/**
 * A run id that is also a file name: the start time with `:` made safe for
 * Windows, the test results store's rule (`2026-09-05T10-22-33.123Z`).
 */
export function pageRunId(at: Date): string {
	return at.toISOString().replace(/:/g, '-');
}

/** `pageRunId`'s inverse, for "drafted 5 minutes ago". `undefined` for a name it did not write. */
export function pageRunTime(runId: string): string | undefined {
	const match = /^(\d{4}-\d{2}-\d{2}T\d{2})-(\d{2})-(\d{2}(?:\.\d+)?Z)$/.exec(runId);
	return match ? `${match[1]}:${match[2]}:${match[3]}` : undefined;
}

/**
 * The design log entry an approval appends to the `.mdx`: when, by whom, and
 * what was asked for on the way — the first brief and every round of feedback,
 * in order. The page says *what* was designed; this is *why*, which is the
 * half a reviewer reading the diff, or a coding agent handed the ticket,
 * cannot recover from the HTML.
 */
export function pageLogEntry(at: string, author: string, instructions: readonly string[]): string {
	const asked = instructions.map((text) => text.trim()).filter((text) => text.length > 0);
	const lines = [`## Approved ${at.slice(0, 16).replace('T', ' ')} UTC by ${author || 'unknown'}`];
	if (asked.length === 0) {
		lines.push('', 'Approved as drawn — no instruction was given.');
		return lines.join('\n');
	}
	lines.push('');
	asked.forEach((text, index) => {
		const label = index === 0 ? 'Brief' : `Feedback ${index}`;
		// Indented continuation lines keep a multi-line instruction inside its
		// bullet; a heading in it would otherwise end the entry.
		lines.push(`- **${label}:** ${text.replace(/\n/g, '\n  ')}`);
	});
	return lines.join('\n');
}

/** Where an earlier page sits relative to the ticket being designed. */
export type PageRelation = 'this ticket' | 'parent' | 'child' | 'sibling' | 'elsewhere';

/** What a UI design run is pointed at before it draws. Paths are workspace-relative unless said. */
export interface UiReferences {
	/** Earlier approved pages, nearest first. */
	pages: {
		path: string;
		ticketId: string;
		ticketTitle: string;
		design: string;
		title: string;
		relation: PageRelation;
	}[];
	/** The ticket's other design documents — an LLD, an ERD — to stay consistent with. */
	documents: { path: string; label: string; title: string }[];
	/** The environment whose application the new screens join. */
	environment?: {
		id: string;
		branch?: string;
		/** Absolute: a worktree lives outside the workspace, and is added to the run's directories. */
		source?: string;
		/** `http://localhost:<main port>`, when the stack is running. */
		url?: string;
	};
	/** Screenshots of that application, taken just before the run. */
	screenshots: { path: string; url: string }[];
	/** Why there are no screenshots, when one was tried and failed — said, never silent. */
	screenshotNote?: string;
}

/** Nothing to point at: the block is then omitted entirely. */
export function hasReferences(references: UiReferences): boolean {
	return (
		references.pages.length > 0 ||
		references.documents.length > 0 ||
		references.environment !== undefined ||
		references.screenshots.length > 0
	);
}

/**
 * The prompt's reference section. Paths, never bodies — the agent has `Read`,
 * an earlier page runs to tens of kilobytes, and a screenshot is an image only
 * `Read` can hand it. Ordered by how much each should weigh: the product's own
 * earlier designs first, because consistency with them is the point.
 */
export function referencesBlock(references: UiReferences): string {
	if (!hasReferences(references)) {
		return '';
	}
	const lines = ['## Reference material', '', 'Read what is useful here before you draw.'];

	if (references.pages.length > 0) {
		lines.push(
			'',
			'Earlier UI designs in this project — keep their visual language unless you are asked otherwise:',
			''
		);
		for (const page of references.pages) {
			lines.push(
				`- \`${page.path}\` — ${page.design} “${page.title}” on ${page.ticketId} ` +
					`“${page.ticketTitle}” (${page.relation})`
			);
		}
	}

	if (references.documents.length > 0) {
		lines.push('', 'Other design documents on this ticket — the screens must agree with them:', '');
		for (const document of references.documents) {
			lines.push(`- \`${document.path}\` — ${document.label} “${document.title}”`);
		}
	}

	const environment = references.environment;
	if (environment) {
		lines.push('', `The application as it stands (environment ${environment.id}` +
			(environment.branch ? `, branch \`${environment.branch}\`` : '') + '):', '');
		if (environment.source) {
			lines.push(
				`- Its source is at \`${environment.source}\` — look for the stylesheets, theme or ` +
					'token files and the components these screens would be built from.'
			);
		}
		if (environment.url) {
			lines.push(`- It is running at ${environment.url}.`);
		}
	}

	if (references.screenshots.length > 0) {
		lines.push('', 'Screenshots of the running application, taken just now:', '');
		for (const shot of references.screenshots) {
			lines.push(`- \`${shot.path}\` — ${shot.url}`);
		}
	}

	return lines.join('\n');
}
