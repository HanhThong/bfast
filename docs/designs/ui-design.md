# UI Design — a page, drawn by Claude, approved into the ticket

**UI Design** is the fourth built-in design style (prefix `UI`), beside ERD, SEQ and LLD.
Where those three are markdown with mermaid drawn in the tab, a UI design is a **page**: a
self-contained HTML mock-up of the screens an epic or story adds or changes, shown live in
the tab, clicked through, refined in conversation with the assistant, and only then saved
into the ticket.

This file is the feature's specification. [README.md](README.md) is the design-document
feature it extends; [configuration.md](configuration.md) is how a style is declared.

## The loop

```
+ → UI Design → title          the .mdx is created empty, the assistant opens
   │ Generate (the brief)      run → the answer's page is filed as a DRAFT
   ▼
 draft in the tab              [Approve & save to ticket] [Request changes…] [Discard draft]
   │ Request changes           same conversation (Continue… is ticked), a new draft
   ▼
 Approve                       the newest draft becomes UI-1-<Slug>.html in the ticket,
                               the .mdx gains a design-log entry, history gets `designed`
```

A draft never touches the tracker: the rule every AI answer on the board follows (into the
draft, never onto disk) holds here too, and only **Approve** writes the ticket.

- **Approve names the draft on screen.** `pageApprove` carries its `runId`
  (`PageDraftView.runId`), and the host refuses it unless that draft is still the newest — a
  run that finished, or another window, may have filed one since — reposting the page state so
  the newer draft is what the user then sees.
- **A draft is filed before the reply's `stale()` check.** The run was paid for, and a draft
  lives on disk outside the tracker, so it is there the next time the document opens even if
  the tab stopped listening at the last moment. Closing the board still **stops** a run that
  is going (the board's rule), so this covers a run that finished as the tab went away, not
  one the close cancelled.

## On disk

```
ST-1.2-Sign_in_with_email/
  Story.mdx  metadata.yaml  history.md
  UI-1-Sign_in_screen.mdx     identity, frontmatter, the design log
  UI-1-Sign_in_screen.html    the approved page — opens in any browser
```

- **The `.mdx` is still the document.** `parseDesignFileName` matches `.mdx` only, so the
  `.html` is never read as a document of its own, and every rule in README.md — the id, the
  ordinal per style, the frontmatter, the document's own `updatedAt` — is unchanged.
- **The page is derived, not recorded**: `htmlFileName` swaps the extension. A rename
  renames both (inside the store's queue); a delete trashes both. `DesignSummary.page` names
  the page when it is on disk, and only for an HTML style — a stray `.html` beside a
  markdown document is not its page.
- **The `.mdx` body is the design log.** Each Approve appends one entry: when, by whom, and
  every instruction since the last approval — the brief, then each round of feedback, in
  order (`pageLogEntry`). That is the half a reviewer reading the diff, or a coding agent
  handed the ticket by Implement, cannot recover from the HTML.
- **Approve bumps the document's `updatedAt`, never the ticket's**, and files one `designed`
  history entry with the run's provenance — README.md's rules. It carries the document's
  `updatedAt` as the board last saw it, and is refused on a mismatch like any save.

## Drafts

```
.bfast/ui-drafts/                 .gitignore: `*` — the folder ignores itself
  <ticket>/<design>/
    <runId>.html                  one per run, BFAST's policy stamped in
    <runId>.json                  { instruction, note, remote }
    refs/                         screenshots a run was handed
```

`UiDraftStore` owns it. Outside the tracker because a draft is not a change to a ticket;
inside the workspace so the agent may `Read` a draft and the screenshots it is pointed at. At most `MAX_DRAFTS` (5) are kept per document;
Approve and Discard clear them; deleting a document forgets its folder. A rank's `#` in a
ticket id is written `_`, the test-results rule.

## Showing a page

A page arrives from an AI run or a `git pull` and runs script, so the frame is the boundary:

- `<iframe sandbox="allow-scripts allow-forms allow-modals">` — **no `allow-same-origin`**.
  The mock-up's script runs in an opaque origin, so it reaches neither the board's state nor
  `acquireVsCodeApi`.
- The page goes in by **`srcdoc`**, as text the host posts on `designPage`
  (`PageView.html`), and `withScriptNonce` puts the board's own nonce on every `<script>`.
  Nothing else works in VS Code, and this was found by running it: a `src` naming the page —
  a webview uri — is a navigation of a nested frame, which the webview's service worker never
  sees (it serves only requests a webview *document* makes), so it goes to the network and
  the frame lands on `chrome-error://`; `blob:` and `data:` inherit the board's policy just as
  `srcdoc` does (checked in Chromium), so their scripts are refused all the same. The nonce
  is safe to hand over because the frame has no `allow-same-origin`: it admits a script only
  in a document that inherited this policy, and the one other such document, the board, is
  out of the page's reach. And what the page posts is not a host message: the board's
  `channel()` reads only events whose source is VS Code's webview shell (`isFromHost`,
  `shared/messageSource.ts`). The shell is found through `frameElement`, because VS Code 1.150
  points the document's own `window.parent` at itself. The board's CSP has **no `frame-src`** — it does not gate a
  `srcdoc`.
- What one nonce cannot cover is an **inline event-handler attribute** (`onclick="…"`). The
  skill asks for listeners added from the script instead, and when a page carries handlers
  anyway (`inlineHandlers`) the tab says the controls will not respond here and the browser
  route will.
- The text always carries **BFAST's page policy** too (`UI_PAGE_CSP`: no network at all;
  inline style and script; `data:`/`blob:` images and fonts), and the board's inherited
  policy blocks the network a second time. `stampPageCsp` removes any policy the page had
  and puts this one first in `<head>`. A draft is stamped as it is filed; the approved page
  is stamped on its way to the board, so the ticket's own file stays exactly as committed.
- `remoteReferences` lists what the page tried to fetch (a CDN script, a web font); the
  draft says so, since the policy blocks it and the mock-up would otherwise look wrong
  unexplained. Links are not loads and are not counted.

**Open in browser** (`env.openExternal`, local windows only — a `file:` uri on a remote names
a file the local browser cannot reach) and **Open HTML** (an editor tab) take the page outside
the frame. The tab previews at Desktop (100%), Tablet (768px) and Phone (390px) widths.

## What Claude is shown

`gatherUiReferences` collects, at run time, **by path** (the agent has `Read`), best-effort:

1. **Earlier pages**, nearest first: this ticket's other pages, its ancestors', the pages of
   the tickets directly under it (an epic's stories), its siblings', then the newest anywhere
   else — at most `MAX_REFERENCE_PAGES` (8). The full tracker walk
   is paid only while there is room left.
2. **The ticket's other design documents** (an LLD, an ERD) so the screens agree with them.
3. **The environment** the screens join: the ticket's own, else the nearest ancestor's, else
   master. A ticket environment's worktree is outside the workspace, so it is passed as
   `AiRequest.additionalDirectories` (`--add-dir`, SDK `additionalDirectories`) — `--restricted`
   confines file tools to the working directories, `--add-dir` included.
4. **A screenshot** of `http://localhost:<main port>` when that environment is running,
   taken by the host with the **workspace's own** Playwright (`playwright screenshot`, found
   the trace viewer's way), into `refs/` — made through `UiDraftStore.ensureRefsFolder`, so the
   folder ignores itself before the first image lands, draft or no draft. A file counts only
   when its time is after the run started (`SCREENSHOT_MTIME_SLACK_MS`): the name is fixed per
   environment and document, so a Playwright that exits 0 without writing must not pass the
   last run's picture off as new. The agent `Read`s a PNG; it is never given a
   browser, `Bash` or `WebFetch`. The url is built from the environment's record and checked
   (`isEnvironmentUrl`). No Playwright, no browser installed, a page that will not load — a
   log line, never a failed run.

The prompt block is `{{references}}`, placed after the parent and before the document. The
page being refined — the newest draft, else the approved page — goes in **by path** too
(`DesignPromptContext.pagePath`); the `.mdx` body goes inline as "what was asked for and
approved before".

The run's tools are unchanged: `Read`, `Glob`, `Grep`, plus `Edit` on other tickets' content
files under the board's usual rules. The host, not the agent, writes the draft.

## Conversations

- **Per page**, exactly as every design document: `designSessionKey(ticket, design)`, the
  **Continue the previous conversation** box, and **Request changes…** reopening the
  assistant with it ticked.
- **Per project**: `UI_PROJECT_SESSION_KEY`. On Approve, the conversation that drew the page
  becomes the project's (`promotePageSession`) — the latest approval is the freshest
  statement of the product's look. A page with **no conversation of its own yet** starts by
  resuming the project's **as a fork** (`AiRequest.forkSession`: `--fork-session`, SDK
  `forkSession`), so it inherits the visual language and its own feedback never piles into
  the original.
- The fork is BFAST's choice, not the user's, so when its conversation **no longer exists** the
  project conversation is **forgotten** (`SessionStore.clear`) and the message says to press
  Generate again — the one exception to "a failed resume is the user's to untick". Only then:
  the providers raise `session-not-found` (`missingSession`: the CLI's `No conversation found`
  on stderr, the one thing that tells it from any other failed run), and a rate limit, an idle
  timeout or a missing login reports itself plainly and keeps the session. Stop does not
  forget it either.
- Both are `workspaceState`, never the tracker — README.md §Continuing the previous
  conversation.

## Reading an answer

The skill asks for the page alone. `extractHtmlDocument` forgives what a model does anyway:
a preamble, a ```` ```html ```` fence, a sign-off. It takes the first `<!DOCTYPE html>` /
`<html` to the **last** `</html>` (a page may carry the string in a script), or to the end
when it never closes. An answer with no page is a failed run that says so — never an empty
draft.

## Styles of your own

A design skill with `output: html` declares a page style (a "Mobile UI"): the same
machinery, its own prefix. Anything else in `output` — a typo included — is markdown, and the
key is written back only when it is `html`. The built-in style is HTML whatever its skill
says.

## Over MCP and Implement

- `list_designs` / `get_design` name the approved page as `page`; a style carries
  `output: 'html'`. Pages are drawn and approved on the board only — `create_design` makes
  the empty document, `update_design` rewrites the log.
- Implement's `{{designs}}` names the approved page beside the document: "the approved page
  is `…/UI-1-Sign_in_screen.html`".

## Outcomes

| Situation | What happens |
|---|---|
| No workspace folder | The run is refused: drafts need a folder |
| Answer has no HTML page | Failed run, "The answer did not contain an HTML page…" |
| Page loads remote resources | Draft shows a warning naming them; the frame blocks them |
| No Playwright / no browser / app not responding | Log line `No screenshot: …`; the run goes on |
| Environment stopped | Its source is offered, no url, no screenshot |
| Project conversation gone | Run fails, the conversation is forgotten, the next run is fresh |
| Approve after someone else changed the `.mdx` | Refused as a conflict, draft kept |
| Approve with no draft (approved in another window) | Error, nothing written |
| Remote window, **Open in browser** | Explains why, points at **Open HTML** |
| A page from `git pull` with its own CSP, or none | Shown from a stamped copy; the file is untouched |
