// Who may speak to a webview document as its extension host. Node-free and
// DOM-free (the windows are `unknown`), so the root tests can hold the rule.
//
// VS Code's webview shell — the outer `index.html` — forwards every host
// message by calling `postMessage` on the document's window, so a host event's
// source is the shell's window. Anything else is not the host. That matters
// since a board can hold a UI design page in a sandboxed frame (`pagePane.tsx`)
// whose script runs and can post whatever it likes to its parent; its source
// is its own window, never the shell.
//
// Finding the shell is the measured part: VS Code (1.150) redefines the
// document's `window.parent` and `top` to point at the document itself, so
// `parent` cannot name the shell. `frameElement` still can — the shell and the
// document share an origin — and its `ownerDocument.defaultView` is the
// shell's window. `parent` is kept as a second answer for a host that leaves
// it alone, and only when it names some other window.

/** The windows a host message may come from, given what the document can see of its frame. */
export function hostWindows(self: unknown, parent: unknown, frameOwner: unknown): unknown[] {
	return [frameOwner, parent].filter(
		(candidate) => candidate !== null && candidate !== undefined && candidate !== self
	);
}

export function isFromHost(source: unknown, hosts: readonly unknown[]): boolean {
	return source !== null && source !== undefined && hosts.includes(source);
}
