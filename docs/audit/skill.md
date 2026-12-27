# The skill, and how BFAST drives it

> **Status: built.** What is left is in [README.md](README.md#delivery-order).

For contributors: how BFAST gets
[cloudflare/security-audit-skill](https://github.com/cloudflare/security-audit-skill), which parts
it calls, and the contract at each boundary. The exit codes and file shapes below were checked
by running the scripts at the pinned commit.

## Choosing one

**An audit begins with the choice of a skill**, the first thing on its [setup screen](full-audit.md#setup).
There is one today, and it is ticked. Each entry shows the skill's name, its author, what it does, and a
link to its repository at the very version BFAST uses. The choice is `skillId` in `audit.json`, beside
`skill`, the commit that was followed. Every later screen names both under the title.

`AUDIT_SKILLS` in [auditSkills.ts](../../src/audit/auditSkills.ts) is the list. A **Security Review** offers
no choice: it is made of this skill's own two scripts.

## Why it is shipped, not installed

| | Shipped in the extension | Installed by the user |
|---|---|---|
| Two machines review alike | yes, the version is the extension's | only if everyone updates together |
| The change under review can alter the rules | no, they are outside the checkout | possible, with a copy under the repository |
| Setup | none | clone, copy, find the right folder for the tool |

Upstream has no releases or tags and moves quickly (73 commits in the first 17 days of December
2026), so "the latest" is not a version. A pin is.

## A git submodule, never a copy

```
vendor/security-audit-skill/     submodule: https://github.com/cloudflare/security-audit-skill.git
  LICENSE                        upstream's MIT license, which must ship with the code
  skills/security-audit/         the skill
```

**None of the skill's code is in this repository**, only `.gitmodules` and the commit it is pinned to. A
test refuses any other file git tracks under `vendor/`.

| Who | How they get it |
|---|---|
| CI and a release | `actions/checkout` with `submodules: true` |
| You, after a plain `git clone` or in a new worktree | the build clones it: `npm run skills`, which `compile:tsc`, `watch:tsc` and so every build and test start with |
| A user | in the VSIX, so there is nothing to install |

`npm run skills` ([audit-skills.js](../../scripts/audit-skills.js)) also writes `out/auditSkills.json`: each
skill's commit and its date, since a packaged extension has no git to ask. It needs the network only when
the submodule is not there yet. It **stops the build when the submodule has changes of its own**: a local
patch would make the pin a lie. A missing option is a pull request upstream; leaving a path out of the packet
([review.md](review.md#bfasts-own-files)) is the first one to propose.

**The VSIX holds `LICENSE` and `skills/`** without `*.test.*` and `examples/`, which is about 1.3 MB on disk
and 0.4 MB compressed; `.vscodeignore` leaves out the rest. All of the skill ships, not only the diff
review, because [full-audit.md](full-audit.md) hands an agent the same folder to run the six phases from,
and because the scripts import across folders: `build-packet.cjs` needs five modules from the level above it.

### Updating the pin

```bash
git -C vendor/security-audit-skill fetch --depth 1 origin <commit>
git -C vendor/security-audit-skill checkout <commit>
git add vendor/security-audit-skill
```

The update is a commit of its own. Before it lands:

1. Read upstream's log between the two commits, and the diff of `diff-review/`.
2. `npm run test:unit` — `bundledAuditSkill.test.ts` runs the real scripts over a scratch
   repository and holds every exit code in this file.
3. Run one real review of a worktree with a planted defect.

### Adding a skill

1. `git submodule add <repository> vendor/<name>`, then pin it as above. Read its license first: it must
   allow the code to be shipped.
2. A key for its settings in `AuditSettings`. The row it needs in `AUDIT_SKILLS` is then a compile error
   until it is there, and with it the skill is on the setup screen.
3. An entry in `scripts/third-party-notices.js`, and a line in `.vscodeignore` if its folder is not `skills/`.
4. **What the audit itself does with it.** This is the real work. The request, the six phases, the files BFAST
   reads and the validators that decide what is a finding are all this skill's today: `auditPrompt.ts`,
   `auditRun.ts`, `auditStore.ts`, and `skillFolder`, which is one path. They have to be asked for by
   `skillId` before a second skill can be ticked.
5. `web-docs/docs/guides/security-audit.mdx`, and the tests named below.

## The scripts

Both are plain Node with no dependencies. BFAST runs them through `runProcess` (`shell: false`) and
reads the **exit code** and the JSON they write. Their printed lines go to the output channel and
are never parsed.

**The runtime is the editor's own**: `process.execPath` with `ELECTRON_RUN_AS_NODE=1`, then `node`
from the `PATH` if that cannot start. This is the reverse of the order `TraceViewerLauncher` uses,
since these scripts need Node 18 or later and the editor's version is known while the user's is
not. Checked on VS Code 1.150, which runs them on Node 24.

### `diff-review/build-packet.cjs`

```
--repo <checkout> --base <ref> --head WORKTREE --max-diff-bytes <n>
--out <run>/packet.md --meta <run>/meta.json
```

| Exit | Meaning | BFAST |
|---|---|---|
| `0` | packet written | go on to the review |
| `10` | nothing reviewable changed | `nothing` |
| `2` | usage, git or file error | `script-failed` |

- **`--base` is always passed.** Without it the script guesses from CI variables and then
  `origin/…`, and exits `2` in a repository with no remote. The base order in
  [review.md](review.md#what-gets-reviewed) is BFAST's, and a ref is checked with
  `git rev-parse --verify` before it gets here.
- **Untracked BFAST files are left out through git's own ignore rules.** The child's environment
  carries `core.excludesFile` (`GIT_CONFIG_COUNT` / `GIT_CONFIG_KEY_0` / `GIT_CONFIG_VALUE_0`),
  pointing at a file in the run folder that lists the tracker folder and `.bfast/`. The script
  keeps such entries and adds its own after them. Setting the key **replaces** the user's global
  ignore file, so that file's content is copied in first; otherwise every file the user ignores
  globally would appear in the change. The entry is added **after** any the environment already has:
  a container often marks its folders safe through the same variables.
- **The paths are the repository's, not the workspace's.** `--repo` is the git top level, and the two
  folders carry the workspace's prefix when the workspace is a folder of a larger repository.
- **A port rewritten at create stays out.** An environment's `bfast.json` and MCP client files carry
  git's `skip-worktree` bit, so git reports no change.

### `diff-review/gate.cjs`

```
--input <run>/reply.txt --meta <run>/meta.json --repo <checkout>
--fail-on <failOn> --min-confidence <minConfidence> --json <run>/result.json
[--check-packet <run>/check.md --packet <run>/packet.md]      second check, first run
[--verdicts <run>/verdicts.txt]                               second check, second run
```

| Exit | Meaning | BFAST |
|---|---|---|
| `0` | nothing blocks | `passed` |
| `1` | at least one finding blocks | `blocked` |
| `2` | the reply is missing or malformed; no `result.json` | `not-completed` |
| `3` | only with `--check-packet`: findings block, and none has high confidence | run the checker on `check.md`, then the gate again with `--verdicts` |
| `4` | nothing blocks, but the packet did not hold every changed line | `incomplete`, unless `meta.json` puts every missing line in the tracker or `.bfast/` |

**Any other code is `script-failed`, never a pass.** An update that adds one must not turn into a
green tab. **So is `0`, `1`, `3` or `4` without a `result.json`**: Node also exits `1` for a script
that crashed or is not there, which would otherwise read as "blocked". BFAST deletes the file before
each run of the gate, and only a gate that decided writes it.

What BFAST reads from `result.json`: `findings[]`, each with `title`, `severity`, `confidence`,
`change`, `category`, `cwe?`, `file`, `line`, `attacker`, `path`, `missing_control`, `impact`,
`fix`, `location` (`ok`, or why the place does not exist), `blocking`, `not_blocking_because?` and
`check?`; then `hidden[]`, `threat_model_updates[]`, `notes`, and `summary` with its counts,
`coverage` and `second_check?`. It is read forgivingly, the `run.json` way: an unknown field is
ignored and a finding without a title is dropped.

`file` was written by a model that read untrusted text. It is joined to the checkout and refused if
it escapes, as `ScanPanel.openIssue` does, before anything opens.

### The audit's scripts

[Security Audit](full-audit.md) calls three more, all without a model and without the network:

| Script | When | Exit |
|---|---|---|
| `advise.cjs --repo <checkout> --json` | the setup screen's estimate | `11` when git tracks a symbolic link: the screen lists them and asks |
| `validate-coverage-ledger.cjs <ledger> --repo <checkout>` | each time the ledger changes | `0` valid, otherwise not |
| `validate-findings.cjs --repo <checkout> <findings>` | before anything is drawn as a finding | `0` valid, `1` not. An empty list is valid |

## The agent

One `AiProvider.run`, on whichever provider `ai.provider` names.

| | Value | Why |
|---|---|---|
| Prompt | `packet.md`, whole and unchanged | the packet carries its own rules. `buildPrompt` is not used: a ticket template, a language line or an agent's role would change the method |
| Working directory | the checkout | the packet names files relative to it, and upstream's contract is a session that runs there |
| Tools | `ALLOWED_TOOLS` — `Read`, `Glob`, `Grep`, both allowed and the only ones offered | exactly the limit upstream asks for |
| Turns | the packet's own budget, plus 10 | `ai.maxTurns` is sized for writing one ticket. Only the Agent SDK provider has the limit |
| Extra directories | none | a review reads one checkout |
| Session | always fresh | a resumed reviewer has already made up its mind; the checker must not be the reviewer |
| Reply | `AiResult.text`, written to `reply.txt` **unchanged** | the gate finds the JSON inside prose or a code fence. `sanitizeAiDescription` would strip what it looks for |

The second check is the same call with `check.md`, saved to `verdicts.txt`.

### What `AiRequest` needs

Four changes, each useful beyond this feature:

1. **`ticket` becomes optional.** A workspace review has no ticket, and inventing one to satisfy a
   type would put a false id in the logs.
2. **`systemPrompt?: string`.** The Agent SDK provider sends a system prompt that begins "You are
   writing a single ticket description". A reviewer must not receive it. Absent keeps today's
   text; the CLI provider sends none and does not change.
3. **`effort?`**, as [docs/ai/effort.md](../ai/effort.md) specifies.
4. **`tools?`**, the closed set a run is offered. Checked on Claude Code 2.1.325: a read-only run without
   `--tools` lists 24 tools, among them `Task`, `Write`, `WebSearch`, `SendMessage` and `Skill`. All
   are refused, but a reviewer that tries one wastes turns. With it, the run lists exactly three.
   `agentArguments` throws on any name outside `ALLOWED_TOOLS`.

`agentArguments` and the SDK options keep their default read-only shape, and the tests that pin it
gain one for a review's request.

**A checkout's `CLAUDE.md` does not reach the reviewer.** Checked the same way: `--restricted` leaves it
out, where a plain run obeys it. The Agent SDK provider loads no settings source, which does the same.

## Source layout

```
src/audit/
  reviewReport.ts      Node-free: the result types and their forgiving reader, the history line
  reviewTarget.ts      which checkout, which base, and which rule chose it
  auditScripts.ts      argv builders, the runtime, exit code → tagged result
  reviewRunner.ts      build → review → check → gate; never rejects
  reviewStore.ts       .bfast/security/: write, list, prune
  reviewText.ts        Node-free: what each outcome says, in the tab and in the sidebar
  reviewServices.ts    what the tab, the commands and the rows are handed
  reviewPanel.ts       the tab
  reviewCommands.ts
  auditTree.ts         the rows in Code Quality, both features'
src/host/openReported.ts                 opens a path a report names, refused outside the checkout
src/settings/auditSettings.ts            one row of SETTINGS_BLOCKS
src/shared/protocol/audit.ts             ReviewToHost / HostToReview, AuditToHost / HostToAudit
src/modules/auditModule.ts
src/webview/…                            entry points `review` and `audit`

the Security Audit, beside them:
audit/sandbox.cjs      the agent's one way into the sandbox; outside src/, which is not shipped
src/audit/
  auditRun.ts          Node-free: metadata, ledger and findings as types, their forgiving
                       readers, the status and the phase
  auditSkills.ts       Node-free: the skills there are to choose from, and which version each is
  auditText.ts         Node-free: what the tab and the sidebar say
  auditView.ts         Node-free: the one screen the host sends, whole
  auditTarget.ts       the repository of the open folder, and its branches
  branchCode.ts        another branch's last commit, in a folder outside the workspace
  auditPrompt.ts       prompt.md, the request to fix a finding, a ticket's description
  auditStore.ts        .bfast/security/audit/: write, list, read, check
  auditSession.ts      one audit from start to results; the window's, not the tab's
  agentLog.ts          what Claude Code does right now, from its own record; lineTail.ts reads it
  auditPanel.ts
  auditCommands.ts
  sandbox/             see sandbox.md, and attacks.md for the journal and the replay
  vm/                  see isolated-vm.md
    isolatedVm.ts      the mode: a SandboxEngine that also puts the agents in and gets the results out
    machine.ts         the container around the machine, its disk, its network, the roll-back
    tunnel.ts          the socket that leads to the Docker in there
    results.ts         what comes out, none of it believed
audit/vm/              what runs in and around the machine; shipped, like sandbox.cjs
  host.Dockerfile, host.sh, qemu.sh          the container around it
  user-data, provision.sh, agent.Dockerfile  the disk: a change here makes every user's next audit
                                             four minutes longer
  gate.cjs             the only way out, to Claude
  door.cjs, client.cjs the five commands of sandbox.cjs, from the agents' container
  relay.cjs, start.sh, tmux.conf             what Claude Code runs in
  files.cjs            hands the results out
```

- **`reviewReport.ts` is bundled into the webview**, so it has no `node:` import, like
  `scanReport.ts`.
- **The runner takes everything injected** — the provider, the process runner, the store, the clock —
  and returns a tagged outcome, the `runScan` contract. `FakeAiProvider` with `answers[]` already
  covers a review followed by a check.
- **What it needs from other features arrives as arguments** in `extension.ts`: the AI module's
  provider and `slots`, the tracker store, and from Environments a resolver that answers a ticket's
  worktree, its `baseRef` and the source repository.

### Why this is not a second `ScanProvider`

The scan seam was drawn for another *tool*, so this is the obvious place to ask. Three things do
not fit:

1. **`scan.tool` picks one.** Choosing the review would switch SonarQube off, and a team wants
   both: they answer different questions.
2. **A scan needs a server and a token.** `ScanServerStore.ready()` refuses without them, although
   `ScanProvider.server` is optional in the interface.
3. **`ScanIssue` is a rule and a message.** A finding is an attacker, a path, a missing control, an
   impact and a fix, and flattening it would discard the part that makes it checkable.

It shares what is shared: the sidebar section, the output channel, `recordNote`, and the rule that
a ticket without an environment has nothing to look at.

## Tests

- `auditScripts.test.ts` — argv and every exit code, unknown ones included, against a fake process
  runner.
- `auditSkills.test.ts` — each skill is a submodule and nothing else of it is tracked, and the version the
  build wrote is the one that is checked out.
- `bundledAuditSkill.test.ts` — the real scripts over a scratch repository with a linked worktree
  and canned replies: each exit code in the two tables, an untracked BFAST file left out, a
  globally ignored file still ignored. No model runs.
- `reviewRunner.test.ts` — one test per row of [Outcomes](review.md#outcomes), plus a Stop during
  each step.
- `reviewPanel.test.ts` — the tab's screens and buttons, a reloaded window, and no finding in the output
  channel. `reviewText.test.ts` — the words of each outcome. `auditTree.test.ts` — the rows, and the
  menus' `when` clauses against them.
- `reviewStore.test.ts` — the folder ignores itself, `run.json` last, pruning, a worktree window
  writing to the source repository.
- A test that the history line contains no finding's title, file or category.
- `auditSettings.test.ts` — the block's usual three, and `secondCheck` ignored at `high`.
- `auditRun.test.ts` — each row of the phase and result tables in
  [full-audit.md](full-audit.md#which-phase-is-running), from files on disk.
- `auditSession.test.ts` — a whole audit in both modes against fakes: every refusal, a second window, the
  replay. `agentLog.test.ts` and `branchCode.test.ts` — what they are named after.
- `auditVm.test.ts` — the gate against each kind of request it must refuse, the verdict on the isolation,
  and names, links and sizes that must not come out of a machine. No machine is started: that stays a check
  by hand, listed in [isolated-vm.md](isolated-vm.md#what-was-checked).
- `auditSandbox.test.ts`, `auditSandboxSource.test.ts`, `auditSandboxScript.test.ts`, `auditJournal.test.ts`, `auditReplay.test.ts` —
  the lists under *Done means* in [sandbox.md](sandbox.md#in-the-code) and [attacks.md](attacks.md#in-the-code), against real `config --format json` output and a fake
  `docker`. Starting the stack stays a check by hand: the suites use no Docker.
