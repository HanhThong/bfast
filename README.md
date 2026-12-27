# BFAST

A ticket tracker that lives in your repository. BFAST adds a **B** icon to the VS Code
activity bar; its sidebar is a tree of tickets — epic → story → acceptance criterion → test case —
and clicking one opens the **BFAST board**, an editor tab for that ticket's description, design
documents, tests and history.

Tickets are plain folders and files on disk, so they review in a pull request and travel with a
branch. Around them, BFAST drives the work itself: an AI assistant that writes and breaks down
tickets, design documents and clickable UI mock-ups, a disposable environment per story, test runs
with videos and traces, SonarQube scans, security reviews and audits, a hand-off to your coding agent,
and an MCP server.

![The BFAST board: the ticket tree in the sidebar and a story's description in an editor tab](web-docs/static/img/screens/board-view.png)

**Documentation:** [bfast.hanhthong.me](https://bfast.hanhthong.me/) — installation, a quick start,
a guide per feature and the settings reference. To see every feature already set up, open the
example project, [Quick Quiz](https://github.com/HanhThong/bfast-demo-quiz). To start your own app,
use the [React and NestJS starter](https://github.com/HanhThong/bfast-react-nestjs-boilerplate).

## Install

- **From the Visual Studio Marketplace:** install
  [BFAST](https://marketplace.visualstudio.com/items?itemName=HanhThong.bfast), or search for
  *BFAST* in the Extensions view (`Ctrl+Shift+X` / `Cmd+Shift+X`). From a terminal:

  ```bash
  code --install-extension HanhThong.bfast
  ```

- **From a VSIX file:** download `bfast-<version>.vsix` from the latest
  [release](https://github.com/HanhThong/bfast/releases/latest), then **Extensions → … → Install
  from VSIX…**.

Then click the **B** icon and **Init settings** to create `.vscode/bfast.json`.

## A tour of the features

### Tickets and the board

A native tree of tickets with a live filter, per-type icons and status colours, loaded a level at a
time. Each ticket opens in its own board tab: a markdown description with a formatting toolbar,
images pasted or dropped into the ticket's `assets/` folder, links between tickets, and an
append-only history. Uncommitted tickets are marked in the tree, and **Commit Ticket** commits one
ticket's files and nothing else.

### AI assistant

Write a ticket's description with an agent and a skill you own as files under `.bfast/agents/`.
Runs go through the `claude` CLI you already have (default) or the Claude Agent SDK, with the model
and its effort picked per tab. An answer over existing text stops at a diff you approve, rewrite or
cancel — it lands in the draft, never straight on disk.

![The AI assistant's answer shown as a diff against the current description, with Approve, Rewrite and Cancel](web-docs/static/img/screens/ai-diff-review.png)

### Break a ticket down

**Generate stories** on an epic, **Generate acceptance criteria** on a story, **Generate test
cases** on a criterion. A tab shows the proposed list; untick what you do not want or ask for
changes in the same conversation ("split the third one"), and nothing is created until you say so.

![Generate stories: four proposed stories, each ticked, a box to ask for changes, and Create 4 stories](web-docs/static/img/screens/generate-review.png)

### Design documents

Entity-relationship diagrams, sequence diagrams and low level designs as tabs on an epic or a
story, drawn by the assistant as mermaid and rendered on the board. A workspace adds its own style
by adding the skill that draws it.

![An entity-relationship diagram of the quiz data model, drawn on the epic's board](web-docs/static/img/screens/design-erd.png)

### UI design

The assistant draws the screens a ticket adds as a **web page you can click through**, previewed
at Desktop, Tablet and Phone widths. It looks at the project's earlier pages, the ticket's other
designs and the running app first, so new screens keep one look. Ask for changes, then approve: the
page is saved into the ticket as an HTML file.

![An approved UI design on a story's board: the Quick Quiz home page, with chips to switch between the screens it draws](web-docs/static/img/screens/ui-design-approved.png)

### Environments

One disposable dev environment per story or epic: a `git worktree` on `story/<id>` / `epic/<id>`
with its own ports and the repository's compose stack under a per-ticket project name, started,
stopped and opened in a new window from the sidebar — plus a **master environment** for the
workspace folder itself.

![The Environments section: a running story environment with its ports and containers](web-docs/static/img/screens/env-running.png)

### Run Tests

Right-click any ticket to run every test case under it with your own test command. Each run is
filed with its output, video and Playwright trace — played and browsed right on the board's
**Tests** tab — and a verdict that moves a test case marks it done or blocked.

In a repository with several services, the tab has one for the **project** and one per **service**,
where the service's whole **unit** or **e2e suite** runs after the compose services it needs are up —
from there or with **BFAST: Run Service Tests…**. A suite that writes a JUnit report has every test in
it listed, with its own run history, and one that writes lcov its **coverage**.

![The API tab of a story: its unit suite's 115 tests by folder, the run history, the coverage and the output](web-docs/static/img/screens/tests-services.png)

![The Tests tab of a story: one of two test cases failed, with its run history, video and trace](web-docs/static/img/screens/tests-tab.png)

### Code Quality

SonarQube, either deployed for you (BFAST runs the container and provisions its own password and
tokens) or an instance you already have. Right-click an environment → **Run Scan**: the quality
gate, the measures and the issues open in a tab, and the verdict is recorded in the ticket's
history. **Scan Workspace** also sends SonarQube the coverage your test suites measured.

![A scan's results: the quality gate, the measures and the issues, each linked to its line](web-docs/static/img/screens/scan-results.png)

> 🔴 **Experimental:** the two security features below are still being tested. Consider carefully before you use them.

**Run Security Review**, on the same menu, has your AI assistant read the change on that
environment's branch as an attacker would. It lists the holes the change brings and only ever reads
files. The ticket's history gets the counts; the findings stay on your machine, outside git.

**Security Audit…** goes further: your coding agent attacks a sealed copy of your stack, with
its own containers and no network, and you watch every attack as it runs. BFAST then runs the ones that
worked again itself. Once you have fixed a finding, **Reproduce** tells you whether its attack still works.
You choose where it runs: in **Local Docker** the agent works on your machine, with your permissions; in an
**Isolated VM** the copy and the agents share a virtual machine that reaches only Claude, for code you do not
trust.

### Implement

Right-click a ticket → **Implement…** builds a prompt for it from a template per ticket type —
its description, its parents, children and designs by path — and hands Claude Code one sentence
naming that file, in a new tab or on a terminal line, waiting for you to press Enter.

![Implement with the Claude Code CLI: a terminal named after the ticket, the claude command typed and waiting for Enter](web-docs/static/img/screens/implement-cli-terminal.png)

### MCP server

Switch it on in Settings and any MCP client — Claude Code, VS Code, Codex — can read and change the
workspace's tickets, design documents and settings, and start tests, scans and environments. Each
group of tools is switched on separately, and every change made to a ticket is recorded in its
history.

![Claude Code listing an epic's tickets and their status through the BFAST MCP server](web-docs/static/img/screens/mcp-claude-read.png)

## On-disk format

One folder per ticket, nested. Inside each: the description `.mdx` named after the type, a
`metadata.yaml` and a `history.md`. Child tickets are subfolders.

```
.tracker/
  EP-1-Authentication/                    Epic.mdx  metadata.yaml  history.md
    ST-1.2-Sign_in_with_email/            Story.mdx …
      AC-1.2.1-Wrong_password_error/      AC.mdx …
        TC-1.2.1.1-Unknown_email/         TestCase.mdx …
```

A folder is named after the ticket's id and its title, **40 characters at most**, so the deepest
path stays under Windows' 260-character limit even in an environment's worktree. **Shorten Long
Ticket Folder Names** (the Tickets section's `…` menu) brings folders named under the older, longer
rule into line. See `docs/tracker/`.

Reading is forgiving: a hand-renamed or hand-moved folder gets a warning in the sidebar, never an
orphan. Writes re-read from disk first and refuse a stale edit, so a save can never silently
discard a change made in another tab or pulled in from git.

## Requirements

- VS Code 1.134 or newer.
- For the AI assistant: either the [`claude` CLI](https://claude.com/claude-code) on your `PATH`
  (the default provider), signed in with your own Claude plan or key, or an Anthropic API key, which
  **BFAST: Set AI API key** stores in VS Code's secret storage. BFAST never takes the sign-in of a Claude plan.
- For Implement: the [Claude Code](https://marketplace.visualstudio.com/items?itemName=anthropic.claude-code)
  VS Code extension (`implement.agent: claude-code`), or the `claude` CLI on your terminal's
  `PATH` (`claude-code-cli`) — the prompt is handed over, never run by BFAST.
- For environments, and for a service's e2e tests that need compose services: `git` and `docker`
  (Compose v2).
- For code scanning: `docker` (Compose v2). On Linux, SonarQube's Elasticsearch also needs
  `vm.max_map_count` raised — BFAST checks before deploying and gives you the command. An
  external SonarQube needs neither.
- For a security review: the AI assistant. For a security audit: the coding agent Implement uses, and
  `docker` with environments set up for Compose, to attack a sealed copy of your stack. In an Isolated VM it
  is always Claude Code, and needs Linux on Intel or AMD with KVM and an Anthropic API key.

## Settings

Settings are per workspace and live in `.vscode/bfast.json`, not in user settings — they are meant
to be committed. Open the form with **BFAST: Open Settings** (the gear in the sidebar title bar), or
with the **Init settings** button the sidebar shows until the file exists.

| Key | Meaning |
| --- | --- |
| `version` | The workspace's BFAST format, written by BFAST. A file at `0.1.x`, or without one, is upgraded to `0.2.0` when it opens: the design skills its roles were missing are added. |
| `trackerFolder` | Where tickets live, relative to the workspace. Default `.tracker`. |
| `userName` | The author stamped on ticket history. |
| `ai.provider` | `claude-cli` (default) or `claude-agent-sdk`. |
| `ai.model` | The default model — an alias such as `opus` or `sonnet`, or an id such as `claude-opus-5`. Every board's AI panel and every generate tab can pick a different one for its own runs; see `docs/ai/models.md`. |
| `ai.effort` | How hard the model thinks: `low`, `medium`, `high`, `xhigh` or `max`. Absent leaves it to Claude Code. Each tab can pick another; see `docs/ai/effort.md`. |
| `ai.maxTurns` | Passed to the provider. |
| `ai.language` | ISO 639-1 code the descriptions are written in. |
| `ai.concurrency` | How many descriptions a breakdown writes at once. |
| `environments.*` | Provider, stack command and the port variables your stack reads. |
| `tests.command` | Shell line run once per test case by **Run Tests**, `{{id}}` substituted. Each run is filed in the results folder and shown on the ticket's board's **Tests** tab; only a verdict that moves the status touches the ticket. |
| `tests.cwd` | Working directory for test runs, relative to the workspace. |
| `tests.resultsFolder` | Where runs are filed, relative to the workspace and outside the tracker: `<folder>/<test case id>/<runId>/`, and `<folder>/services/<id>/<unit or e2e>/<runId>/` for a service's suite. Default `.bfast/test-results`. |
| `tests.evidence` | Glob for what the test tool left behind for one test case (`e2e/evidence/**/{{id}}.*`), copied into that test case's run folder — a video plays inline on the board. |
| `tests.evidenceCommand` | Shell line the board's **Open** runs for an evidence file it cannot show, such as a Playwright trace; `{{file}}` arrives quoted. |
| `tests.services` | The repository's services: a folder each, a unit and an e2e suite with the coverage and test report each writes, the command for one test case, and the compose services the e2e tests need. |
| `tests.coverage` | lcov file the test command writes. A service's suites name their own. All are merged into one report for a scan. |
| `tests.coverageProperty` | The property a scan sends that coverage under. Default `sonar.javascript.lcov.reportPaths`. |
| `tests.concurrency` | How many test commands and suites run at once. Default 1. |
| `tests.idleTimeout` | Seconds of silence before a run is stopped. Default 300. |
| `scan.mode` | `auto` (BFAST deploys SonarQube) or `external` (one you already have). |
| `scan.hostUrl`, `scan.organization` | The external instance, and its organization on SonarQube Cloud. |
| `scan.projectKey` | The one SonarQube project this workspace files every scan under, when the checkout's own `sonar-project.properties` does not name one. Defaults to the folder name. |
| `scan.scannerMode` | `docker` (the official scanner image) or `command` (a shell line you write). |
| `scan.idleTimeout` | Seconds of silence before a scan or a server boot is stopped. Default 600. |
| `audit.cloudflare` | Security audits: `mode` (`local-docker`, the default, or `isolated-vm`), `profile`, `maxAgents`, `sandbox`, `sandboxEnvFile`, `vmCpus`, `vmMemory`. Security reviews: `failOn` (the severity that needs attention, default `high`), `minConfidence`, `secondCheck`, `baseRef`, `model`, `effort`, `maxDiffBytes`; see `docs/audit/configuration.md`. |
| `implement.agent` | Which coding agent **Implement…** hands the prompt to. `claude-code` (default, the extension) and `claude-code-cli` (a terminal) are implemented; the other entries are coming soon. The prompt templates themselves are files in `.bfast/implement/`; see `docs/implement/`. |

No API key or token is ever stored here. Tokens live in VS Code's secret storage —
**BFAST: Set AI API key** and **BFAST: Set SonarQube Token** put them there.

## Known issues

- Moving a ticket subtree is not offered: every folder carries its full id, so a move would have to
  rename all of them.
- The Kubernetes environment provider is a stub; `docker-compose` is the working one.
- Implement hands prompts to Claude Code only (extension or CLI); `codex`, `codex-cli`, `opencode`,
  `opencode-cli`, `cursor` and `github-copilot` are accepted in `bfast.json` but fail with
  "coming soon".
- SonarQube Community Edition analyses the main branch only, so every scan — from every ticket and
  every worktree — overwrites the same project. A scan never changes a ticket's status either; it
  writes a history entry, and Run Tests keeps `done` and `blocked` to itself.

## Disclaimer

BFAST comes "as is", without warranty of any kind, and to the extent the law allows, its author is not
liable for damage that comes from using it. Sections 7 and 8 of the [license](LICENSE) are the terms
that apply.

- **You are responsible for what you do with it**: the commands it runs for you, the code and text its
  AI features write, and what your AI provider charges. AI output can be wrong, so review it.
- **Audit and attack only what you own or have written permission to test.** You are responsible for
  having that permission and for following the law.
- **Do not use it to harm others or to break the law.** The author does not endorse such use and takes
  no responsibility for it.

[The disclaimer in full](https://bfast.hanhthong.me/docs/reference/disclaimer).

## License

Copyright 2026 Hanh Thong. Licensed under the [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0). The full text
is in the `LICENSE` file beside this one.

`vendor/security-audit-skill/` is a git submodule:
[security-audit-skill](https://github.com/cloudflare/security-audit-skill) by Cloudflare, Inc., under its own MIT
license. The packaged extension lists what it uses of others directly, with the licenses, in
`THIRD_PARTY_NOTICES.txt`.

BFAST is not affiliated with, sponsored by or endorsed by Cloudflare or Anthropic. Cloudflare is a trademark of
Cloudflare, Inc.; Claude and Claude Code are trademarks of Anthropic, PBC.
