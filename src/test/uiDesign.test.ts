// The pure half of UI Design: reading a page out of an answer, the policy it
// is shown under, the design log, and what a run is pointed at.

import * as assert from 'assert';
import {
	extractHtmlDocument,
	inlineHandlers,
	pageLogEntry,
	pageRunId,
	pageRunTime,
	referencesBlock,
	remoteReferences,
	stampPageCsp,
	UI_PAGE_CSP,
	UI_PAGE_CSP_META,
	type UiReferences,
	withScriptNonce
} from '../design/uiDesign';
import { buildPrompt } from '../ai/promptTemplate';
import {
	BUILT_IN_STYLES,
	designOutput,
	htmlFileName,
	parseDesignFileName,
	styleInSentence,
	styleLabelFor
} from '../design/designDocument';

const PAGE = '<!DOCTYPE html>\n<html lang="en">\n<head><title>x</title></head>\n<body><p>Hi</p></body>\n</html>';

suite('BFAST UI design pages', () => {
	test('a bare page is taken as it is', () => {
		assert.strictEqual(extractHtmlDocument(PAGE), `${PAGE}\n`);
	});

	test('a preamble, a fence and a sign-off are dropped', () => {
		const answer = `Here is the design you asked for:\n\n\`\`\`html\n${PAGE}\n\`\`\`\n\nLet me know if you want changes.`;
		assert.strictEqual(extractHtmlDocument(answer), `${PAGE}\n`);
	});

	test('the last </html> ends the page, so one inside a script survives', () => {
		const page =
			'<!DOCTYPE html><html><body><script>const s = "</html>";</script></body></html>';
		assert.strictEqual(extractHtmlDocument(`${page}\nThanks!`), `${page}\n`);
	});

	test('a page that never closes runs to the end, minus a trailing fence', () => {
		assert.strictEqual(
			extractHtmlDocument('```html\n<html><body>open\n```'),
			'<html><body>open\n'
		);
	});

	test('an answer with no page is refused, not wrapped', () => {
		assert.strictEqual(extractHtmlDocument('I could not design this without more detail.'), undefined);
		assert.strictEqual(extractHtmlDocument('<div>just a fragment</div>'), undefined);
	});

	test('the policy is stamped first in <head>, and replaces any other', () => {
		const page =
			'<!doctype html><html><HEAD>\n<meta http-equiv="Content-Security-Policy" content="default-src *">' +
			'<title>x</title></HEAD><body></body></html>';
		const stamped = stampPageCsp(page);
		assert.ok(stamped.includes(`<HEAD>\n${UI_PAGE_CSP_META}`), stamped);
		assert.strictEqual(stamped.match(/Content-Security-Policy/gi)?.length, 1);
		assert.ok(!stamped.includes('default-src *'));
		// Idempotent: stamping a stamped page changes nothing.
		assert.strictEqual(stampPageCsp(stamped), stamped);
	});

	test('a page with no <head> still gets one carrying the policy', () => {
		assert.ok(stampPageCsp('<html><body>x</body></html>').startsWith(`<html>\n<head>${UI_PAGE_CSP_META}</head>`));
		assert.ok(stampPageCsp('<!DOCTYPE html><body>x</body>').includes(`<head>${UI_PAGE_CSP_META}</head>`));
	});

	// The frame is a `srcdoc` under the board's nonce-only policy: a script the
	// nonce is not on never runs, and the page would be a picture.
	test('every script in a page carries the board nonce, whatever its case or attributes', () => {
		const page = '<html><head><SCRIPT>a()</SCRIPT></head><body><script type="module">b()</script><script>c()</script></body></html>';
		const framed = withScriptNonce(page, 'abc123+/=');
		assert.strictEqual(framed.match(/<script nonce="abc123\+\/="/gi)?.length, 3);
		assert.ok(framed.includes('type="module"'));
		assert.ok(framed.includes('</SCRIPT>'));
	});

	test('a nonce that is not one is never written into a page', () => {
		const page = '<script>x()</script>';
		assert.strictEqual(withScriptNonce(page, '"><img src=x>'), page);
		assert.strictEqual(withScriptNonce(page, ''), page);
	});

	test('inline event handlers are found once each, and text that only mentions one is not', () => {
		const page =
			'<button onclick="go()">Go</button><input oninput = "x()"><a ONCLICK="y()">y</a>' +
			'<p>Set onclick= in the docs</p><div data-onclick="z">z</div>';
		assert.deepStrictEqual(inlineHandlers(page), ['onclick', 'oninput']);
		assert.deepStrictEqual(inlineHandlers('<button id="b">b</button><script>b.addEventListener("click", f)</script>'), []);
	});

	test("a style's name from its id is the built-in label when there is one", () => {
		assert.strictEqual(styleLabelFor('ui-design'), 'UI Design');
		assert.strictEqual(styleLabelFor('deployment-diagram'), 'Deployment Diagram');
	});

	test('a style reads mid-sentence in lower case, an acronym kept', () => {
		assert.strictEqual(styleInSentence('UI Design'), 'UI design');
		assert.strictEqual(styleInSentence('Entity-Relationship Diagram'), 'entity-relationship diagram');
		assert.strictEqual(styleInSentence('Low Level Design'), 'low level design');
		assert.strictEqual(styleInSentence('A Flow'), 'a flow');
	});

	test('the policy fetches nothing', () => {
		assert.match(UI_PAGE_CSP, /default-src 'none'/);
		assert.doesNotMatch(UI_PAGE_CSP, /https?:|\*/);
		assert.doesNotMatch(UI_PAGE_CSP, /connect-src/);
	});

	test('remote loads are found, links are not', () => {
		const page = [
			'<script src="https://cdn.example.com/react.js"></script>',
			'<link rel="stylesheet" href="https://fonts.example.com/css?family=Inter">',
			'<img src="http://images.example.com/a.png">',
			'<style>body { background: url("https://img.example.com/bg.jpg") } @import "https://x.example.com/a.css";</style>',
			'<a href="https://example.com/help">Help</a>',
			'<img src="data:image/png;base64,AAAA">'
		].join('\n');
		assert.deepStrictEqual(remoteReferences(page).sort(), [
			'http://images.example.com/a.png',
			'https://cdn.example.com/react.js',
			'https://fonts.example.com/css?family=Inter',
			'https://img.example.com/bg.jpg',
			'https://x.example.com/a.css'
		]);
	});

	test('a run id is a file name and reads back as a time', () => {
		const at = new Date('2026-12-13T10:22:33.123Z');
		const id = pageRunId(at);
		assert.strictEqual(id, '2026-12-13T10-22-33.123Z');
		assert.ok(!id.includes(':'));
		assert.strictEqual(pageRunTime(id), at.toISOString());
		assert.strictEqual(pageRunTime('view'), undefined);
	});

	test('the design log says who approved what was asked, in order', () => {
		const entry = pageLogEntry('2026-12-13T10:22:33.123Z', 'ada', [
			'Sign-in screen with an error state',
			'',
			'Make the button full width\non mobile'
		]);
		assert.strictEqual(
			entry,
			[
				'## Approved 2026-12-13 10:22 UTC by ada',
				'',
				'- **Brief:** Sign-in screen with an error state',
				'- **Feedback 1:** Make the button full width\n  on mobile'
			].join('\n')
		);
		assert.match(pageLogEntry('2026-12-13T10:22:33Z', 'ada', []), /no instruction was given/);
	});

	test('UI Design is a built-in page style, and its page shares the document’s stem', () => {
		const style = BUILT_IN_STYLES.find((candidate) => candidate.id === 'ui-design');
		assert.ok(style);
		assert.strictEqual(designOutput(style), 'html');
		assert.strictEqual(style.prefix, 'UI');
		assert.strictEqual(
			BUILT_IN_STYLES.filter((candidate) => designOutput(candidate) === 'markdown').length,
			3
		);
		assert.strictEqual(htmlFileName('UI-1-Sign_in.mdx'), 'UI-1-Sign_in.html');
		// The page is never mistaken for a design document of its own.
		assert.strictEqual(parseDesignFileName('UI-1-Sign_in.html'), undefined);
	});
});

suite('BFAST UI design prompt', () => {
	const ticket = { id: 'ST-1.2', type: 'story' as const, title: 'Sign in', status: 'todo' as const, description: 'As a user…' };
	const references: UiReferences = {
		pages: [
			{
				path: '.tracker/EP-1-Auth/UI-1-Shell.html',
				ticketId: 'EP-1',
				ticketTitle: 'Auth',
				design: 'UI-1',
				title: 'Shell',
				relation: 'parent'
			}
		],
		documents: [{ path: '.tracker/EP-1-Auth/ST-1.2-Sign_in/LLD-1-Auth.mdx', label: 'Low Level Design', title: 'Auth' }],
		environment: { id: 'ST-1.2', branch: 'story/ST-1.2', source: '/tmp/wt/ST-1.2', url: 'http://localhost:3000' },
		screenshots: [{ path: '.bfast/ui-drafts/ST-1.2/UI-1/refs/ST-1.2-UI-1.png', url: 'http://localhost:3000' }]
	};

	test('references are named by path, nearest-weighing first', () => {
		const block = referencesBlock(references);
		const order = ['UI-1-Shell.html', 'LLD-1-Auth.mdx', '/tmp/wt/ST-1.2', 'refs/ST-1.2-UI-1.png'].map((part) =>
			block.indexOf(part)
		);
		assert.ok(order.every((index) => index > 0), block);
		assert.deepStrictEqual([...order].sort((a, b) => a - b), order);
		assert.match(block, /keep their visual language/);
		assert.strictEqual(referencesBlock({ pages: [], documents: [], screenshots: [] }), '');
	});

	test('a page goes in by path, after the references and before the instruction', () => {
		const prompt = buildPrompt('Draw it.', ticket, 'Add a locked-out state', {
			references: referencesBlock(references),
			design: {
				title: 'Sign in screen',
				style: 'ui design',
				body: '## Approved 2026-12-01 10:00 by ada\n\n- **Brief:** First cut',
				output: 'html',
				pagePath: '.bfast/ui-drafts/ST-1.2/UI-1/2026-12-13T10-22-33.123Z.html'
			}
		});
		const at = (text: string) => prompt.indexOf(text);
		assert.ok(at('## Reference material') > 0);
		assert.ok(at('The current page is `.bfast/ui-drafts/ST-1.2/UI-1/') > at('## Reference material'));
		assert.ok(at('Additional instruction from the user') > at('The current page is'));
		assert.match(prompt, /What was asked for and approved before:\n\n## Approved 2026-12-01/);
		// The page is a path, never its text.
		assert.doesNotMatch(prompt, /It currently reads/);
	});

	test('a first draft says so', () => {
		const prompt = buildPrompt('Draw it.', ticket, '', {
			design: { title: 'Sign in screen', style: 'ui design', body: '', output: 'html' }
		});
		assert.match(prompt, /There is no page yet — this is the first draft\./);
		assert.doesNotMatch(prompt, /What was asked for/);
	});
});
