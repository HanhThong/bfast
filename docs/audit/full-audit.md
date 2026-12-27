# Security Audit: a whole repository

> **Status: built, [experimental](README.md).** Claude Code has carried out three audits of real projects in Local Docker:
> [what they took](#what-real-audits-took). In an [Isolated VM](isolated-vm.md#what-was-checked) only a scripted model has.

A [Security Review](review.md) reads one change. It cannot find a defect that was there before, or
one that needs two distant parts of the code to see. **Security Audit…** covers the repository, or
the part of it you choose, with the *six-phase audit* of the skill BFAST ships: reconnaissance,
hunting, validation, structured output, independent verification, reports.

**BFAST prepares and displays; your coding agent does the audit.** The gesture is Implement's:
BFAST writes a prompt file, opens the agent with one sentence filled in, and nothing starts until
you press Enter. The agent writes its results to a folder, and BFAST reads them from there. Nothing
is read from the chat.

## The flow

```
Security Audit…
   │
   ├─ setup      where it runs · branch · scope · depth · agent limit · sandbox
   ├─ prepare    a sealed copy of the stack (sandbox.md), in a virtual machine
   │             if you chose one (isolated-vm.md), and prompt.md
   ├─ hand over  the coding agent, one sentence, Enter left to you
   │                 │
   │                 └─ the agent runs the six phases and writes files
   ├─ watch      .bfast/security/audit/<runId>/   → attacks, coverage, log (attacks.md)
   ├─ check      the skill's own validators, run by BFAST
   ├─ replay     each confirmed attack, run again by BFAST on a fresh copy (attacks.md)
   └─ results    confirmed · needs validation · rejected
```

## Setup

The screen starts by saying that the feature is experimental. In Local Docker it adds what to be sure of, since the
agents work with the user's permissions: that nothing important depends on the machine, and that the agent asks before
it runs a command. BFAST does not stop anybody, and can only check the second, [which it does](#whether-the-agent-asks).
In an Isolated VM neither matters, and neither is there. The rest is under *Check this first* in the user docs.

| Choice | Default | What it does |
|---|---|---|
| **Skill** | security-audit-skill | Whose method the agents follow, with a link to it. There is [one for now](skill.md#choosing-one). |
| **Where it runs** | Local Docker | This machine, or a virtual machine that holds the agents as well: [the two modes](README.md#two-modes). For an Isolated VM the screen says what is still missing, and **Prepare** waits for it. |
| **Branch** | the one that is open | The folder as it is, or the last commit of [another branch](#another-branch). |
| **Scope** | the whole repository | Limits the audit to folders. The services declared in [`tests.services`](../tests/services.md) are offered as ready-made scopes, since each one already names its folder. Everything outside the scope is recorded as not covered. |
| **Depth** | `quick` | The skill's profile, below. |
| **Agent limit** | 40 | The most agents the run may start, over all phases. The skill treats it as strict, and [BFAST watches it](#the-agent-limit). |
| **Sandbox** | Docker | A sealed copy of the stack for the agents to attack. See [sandbox.md](sandbox.md). Asked in Local Docker only: an Isolated VM always has one. |

| Depth | What changes |
|---|---|
| `quick` | one wave of hunters, one check for gaps, one verifier for each candidate |
| `standard` | more waves, until a check finds no gap |
| `deep` | finer units, and separate agents to validate and to verify |

Depth changes how much is looked at, never how much proof a finding needs.

**The estimate.** `advise.cjs --json` reads the repository without a model and divides it into
units; upstream's figure is about 2.3 agents per unit for a whole repository. For BFAST itself that
is 38 units, about 87 agents and 2.2 hours at four agents at a time. The setup screen shows the
estimate beside the limit, and says so when the limit is lower: the audit then covers part of the
scope, and what it did not reach is recorded as such. A limit under 7 is refused, since the skill
reserves that many before it hunts at all.

Two more things stand on this screen because only the user can answer them. **Symbolic links** that git
tracks are listed, and not followed unless ticked: the skill wants the user's word, since one can lead
out of the repository. **Committed files whose names look like a secret** are listed when a sandbox is
asked for, because the agents will see them in it; **Prepare** is the consent.

The defaults of `quick` and 40 were chosen for cost before there was a real audit, and the first three gave no
reason to change them.

### Whether the agent asks

In Local Docker the agent has the user's permissions, and the question before a command is what stands between a
sentence hidden in the audited code and this machine. **Claude Code starts in *auto* mode unless it is told
otherwise**, and then it asks for little. So `unaskedCommands` in `agentPermissions.ts` reads its settings each time
the setup screen is drawn, and a red notice names every reason it finds:

- the mode a session would start in is `auto` or `bypassPermissions`. For the CLI that is the first of the
  organization's, the project's two and the user's files to say, and a project cannot give itself either of those two.
  For the VS Code extension it is `claudeCode.initialPermissionMode`, then the organization's and the user's file
- an `allow` rule lets every command through (`Bash`), or `docker`, `podman` or `sudo`, which are as good as any

A rule to `ask` before every command goes above both, and then there is no notice. It is a reading of files: the mode
picked last in the extension is not in one, so the notice says *may*. Another coding agent is not looked at, and the
plain reminder stays on the screen.

### The agent limit

The limit is in the request, and an agent can still go over it. The count is the higher of the folders under `agents/`
and the agents in [Claude Code's own record](#what-the-agent-is-doing); over the limit by the record, the running
screen says so in red and VS Code shows a warning, once.

In Local Docker that is all BFAST can do: the agent is the user's. In an Isolated VM the one too many
[is refused](isolated-vm.md#the-limit).

### What real audits took

Three audits of two real projects, each of the whole repository, by Claude Code in Local Docker with the limit
at 40:

| | 24 Dec 2026 | 24 Dec 2026 | 25 Dec 2026 |
|---|---|---|---|
| Depth | `quick` | `standard` | `deep` |
| Units | 25 | 26 | 25 |
| Agents started | 19 | 26 | 25 |
| From the hand-over to the results | 1 h 43 min | 1 h 12 min | 1 h 50 min |
| Attacks run | 21 | 30 | 30 |
| Confirmed · needs validation | 1 · 2 | 1 · 4 | 2 · 2 |
| BFAST's own [replay](attacks.md#the-replay) | broke | broke | both reproduced |

- **The time includes waiting for the user**, for Enter and for the answer how many agents may start.
- **They started about one agent a unit**, where upstream reckons with 2.3. The skill plans within the limit,
  so this is what fits into 40, not what it would do without one.
- **The two replays that broke** attacked while a service behind nginx was still starting, and got `502`. BFAST
  [waits for such a service](attacks.md#the-replay) since then; the first of the two attacks was run again that
  way, and showed the defect.

Three audits are no measure of what one finds. They say what to expect of the clock and of the limit.

### Another branch

The screen offers every local branch and every remote one, the last one worked on first. A remote's branch
is left out when the local one of that name is at the same commit.

- **The branch that is open is the folder itself**, work in progress included. **Any other is its last
  commit.** One rule, so that nobody has to know where a branch happens to be checked out. When it is checked
  out somewhere, an environment most often, with work that is not committed, the screen names that folder and
  says that the work is not audited.
- **What is estimated is what is audited.** A branch that is gone by the time the tab is looked at again is no
  longer chosen: the screen says so, and estimates the open folder before **Prepare** can be pressed.
- **Nothing switches.** BFAST checks the commit out in a folder of its own, a git worktree on no branch, so
  the branch can still be checked out elsewhere. Meanwhile you can go on working on it: the agents read
  what they were given.
- **The folder is outside the workspace**, at `audit/` beside the environments' worktrees
  ([where that is](../environments/README.md)). Inside it, a second copy of the code would turn up in every
  search, test run and image build of the project. The price is one more question: an agent may ask before it
  reads outside the folder it runs in. The hand-over screen shows the path to allow.
- **The repository's hooks are not run** for that checkout. A project can keep them among its files, as husky
  does, and those would be the code of a branch nobody here has looked at yet.
- **The request says that the target is not the folder the agent runs in**, which holds the same files of
  another branch, and that every agent has to be given the whole path. Under **Activity** a file of the
  target has a short path; one that was read in the open folder instead shows its whole path.
- The folder is named after the workspace and the commit, and holds nothing that cannot be made again. The
  estimate makes it and the audit uses it. It is removed when the audit ends, when the setup tab is closed
  and when another branch is picked, and after a crash when the window opens again.

Afterwards the commit is enough. A place a finding names opens **read-only, as the file was in that commit**.
**Reproduce** copies the branch's last commit, or the folder itself when that branch is open by then, and
says so when the branch is gone. **Fix with** tells the agent to look first which branch is checked out, and
to ask when it is another one and the code differs.

The code is `src/audit/auditTarget.ts` and `src/audit/branchCode.ts`.

## The hand-over

`.bfast/security/audit/<runId>/prompt.md` holds the request: the shipped skill's folder, the
checkout and its commit, the output folder, the scope, the depth, the agent limit, the threat model
if there is one, how to reach the sandbox, and [how to write an attack](attacks.md#an-attack-is-a-file). The sentence the agent receives names that file and
nothing else, by the rule [docs/implement/](../implement/README.md) already holds.

- `implement.agent` decides where it goes in Local Docker. `ImplementRequest.label` names the terminal: a
  ticket, or the audit. **In an Isolated VM it is always Claude Code**, in a terminal that leads into the machine:
  [the agents](isolated-vm.md#the-agents).
- The screen shows the sentence and, in Local Docker, the one command to allow when the agent asks, with the
  advice to refuse `docker`. In an Isolated VM the agent asks for no permission. BFAST cannot bring another extension's tab to the front, so it offers **Open <agent> again**
  and **Copy sentence**. An agent that could not be opened is said there too, and the sentence still works.
- **The skill asks once more before it starts agents**, with its own count and time. That question
  is answered in the agent's chat, not in BFAST.
- The skill puts its output outside the target unless the user picks a folder inside it that git
  ignores. `.bfast/security/` ignores itself, and the prompt says the choice was made.
- The shipped skill lives in the extension's folder, outside the workspace, where a coding agent may
  not read without asking. So it is **copied** to `.bfast/security/skill/`, anew at each hand-over: the
  last agent could write there.

## What BFAST reads

| File | Used for |
|---|---|
| `audit.json` | BFAST's own note: what was chosen, the branch and its commit, [what the validators said](#results-are-checked-before-they-are-shown), a digest of the code, when it was ready for the agent and when it ended, and which window looks after it |
| `run-metadata.json` | `run_status`, `incomplete_reason`, depth, scope, commit |
| `coverage-ledger.json` | progress: one record per unit, with its `status` |
| `agents/` | how many agents have started: one folder each |
| `findings.json` | the results |
| `if-proven.json` | how bad each unproven finding would be, a guess that [BFAST asks for itself](#a-guess-for-what-is-not-proven) |
| `sandbox/events.jsonl`, `sandbox/log/` | the attacks and the log, live. Written by BFAST's script, not by the agent: [attacks.md](attacks.md#what-the-script-writes-down) |
| `REPORT.md`, `NEEDS-VALIDATION.md` | opened as they are |

`run-metadata.json` has no validator upstream, so it is read forgivingly. The folder is **looked at once
a second** rather than watched: the log grows by the line, an editor may be told not to watch ignored
folders, and a look costs a few file times. That is the window's work and not the tab's, so closing the
tab changes nothing. When a window opens it goes on with the audit that was going, so one that
finished while VS Code was closed is there when it comes back.

**Closing the window is another matter for the agent.** In Local Docker it runs inside VS Code, in a terminal or as
an extension, and stops with the window; the hand-over screen says so. In an [Isolated VM](isolated-vm.md#the-agents)
it goes on.

### What the agent is doing

The files above say how far an audit is, and they come late: the first minutes after Enter, the next when a
whole agent is done. Claude Code also keeps a record of each session, a line for every step, its agents'
included, in `~/.claude/projects/<folder>/<session>.jsonl` and `<session>/subagents/`. BFAST follows that one
while an audit runs. From an Isolated VM it is [fetched](isolated-vm.md#the-results) like the results:

- **The tab leaves "Press Enter" as soon as the request was sent**, not when the first file is there.
- **One line says what runs now and for how long.** Past 45 seconds it adds that Claude Code may be asking for
  permission, which its record does not show.
- **When it stops, its last words are shown**, because they are usually the question how many agents it may
  start. A question, a usage limit and an interruption count as well. While an agent it started is still at
  work it is waiting for that one, and nothing is asked of the user.
- **Activity** lists the last 300 steps of everyone, or of one agent.

What it reads and what it does not:

- **Only the session that got this audit's sentence**, which has the run's id in it, and only from there on.
  The other sessions of the folder that were written since the hand-over are searched for that sentence and
  otherwise left alone.
- **The format is nobody's promise** (tried with 2.1.357). A line that cannot be read is passed over, nothing
  else depends on it, and with no record at all the tab shows the files alone. Another coding agent has none.
- **It goes to the tab only**, never to the output channel or a file: it can name a defect.
- A long wait without a file no longer counts as *No activity* while the record goes on.

The code is `src/audit/agentLog.ts`.

### When ending fails

An audit ends when the agent is done or with **End audit**. Until its sandbox is gone and `audit.json` says that it is
over, it is still this window's: no look goes on beside it, and no other audit starts.

| What fails | What BFAST does |
|---|---|
| The last results cannot be fetched from a virtual machine, after **End audit** | Leaves the machine, and says so. Pressed again, it removes the machine without them. The same when the screen had said already that the machine cannot be read |
| The same, when the agent is done | Goes on. Everything the results are made of came before the word that it is over |
| A virtual machine cannot be removed | Says that Claude Code goes on in it, on the user's key, and tries again at every look |
| `audit.json` cannot be saved, on a full disk for example | Shows the results, says so above them, and tries again at every look |

In the last two, pressing **End audit** once more lets go of the audit, so that it cannot stand in the way of the
next one. A machine that is left then has its row in Environments, with **Remove Sandbox**.

### When the connection is lost

A remote window that loses its connection does not end. Its extensions run on where nobody sees them, for
up to three hours, and opening a tab from there never comes back with an answer. The window opened in its
place finds the same audit. Three rules keep the two apart:

- **What is ready is written down before the agent is opened.** The next window then has the request, the
  sentence and the sandbox, and shows the hand-over again with **Open … again**. It does not claim that the
  agent is open, since nobody can know.
- **A run names the window that looks after it.** The new window puts its own name there, and the old one
  lets go at its next look. Without this both would run the confirmed attacks at the end, and the old one
  could write back a run that was ended or removed.
- **An audit that is still being prepared is waited for.** The preparing window marks the run at every look.
  While it does, the new one shows that another window is at work, and takes over when it is ready; **Stop**
  there stops it. Silent for 15 seconds, the old window is gone: the run and its half-made copy are removed,
  and the setup screen says so.

A refused sandbox is taken over the same way, so the question whether to go on without one is asked again.

**An audit is kept in the window's own folder**, unlike a review, which goes to the repository the
worktree was cut from. In an environment's window an audit is therefore deleted with the environment.
Nothing is removed by age: an audit is hours of work.

**Delete Audit…** on its row is the only way one goes. It asks first and says what is lost, or that the agent
never wrote anything. An audit that is going has to be ended first. A copy that is still up is removed before
the folder, and when that fails nothing is deleted, since the row is the only way to remove the copy later.

### Which phase is running

The skill records no phase, so BFAST works it out from which files exist, and the tab calls it an
estimate.

| Files | Phase shown |
|---|---|
| no `run-metadata.json` | none: "Nothing runs yet", or "Getting ready" once [its record](#what-the-agent-is-doing) shows that it has the request |
| metadata, no ledger | 1 · Survey |
| ledger with units `planned` or `in_progress` | 2 · Hunt |
| no open unit left, no `findings.json` | 3 · Validate |
| `findings.json`, not yet valid | 4 · Write results |
| `findings.json` valid, no `REPORT.md` | 5 · Verify |
| `REPORT.md` | 6 · Report |

This is the slowest measure of progress on the screen: a phase can last an hour. What happens inside
one is the [running screen](attacks.md#the-running-screen)'s job.

### Results are checked before they are shown

BFAST runs `validate-findings.cjs` and `validate-coverage-ledger.cjs` itself, on the editor's own
runtime, whatever the agent said about them. They refuse a file cut off halfway, a line past the end
of a source file, and a `confirmed` record with no reproduction.

**An empty list passes that check**, so `run_status` decides what it means:

| Files say | The tab says |
|---|---|
| `complete`, checks pass | the results; or "No findings in what was covered" |
| `complete`, a check fails | "The results could not be checked" and the validator's line. Nothing is drawn as a finding. The sandbox stays and the folder is still looked at, so the agent can be told to fix the file |
| `incomplete` | "Incomplete", the reason, and the findings so far if they pass |
| `in_progress`, nothing written for 30 minutes | "No activity since 14:05". Not an error: only the agent knows |

**The answer is kept with an audit that has ended**, beside a hash of the file it was about. The validators
compare a file with the audited code, and that changes: a finding is fixed, a file is deleted, a branch was
never checked out here. Without this, fixing what an audit found could make its results unreadable after the
next start. A file that was changed since is checked anew.

## Results

| Verdict | Means | Carries |
|---|---|---|
| **Confirmed** | reproduced, and checked by a second agent | severity, confidence, the path through the code, the input, the steps, what was observed, the fix |
| **Needs validation** | plausible, but something stopped the proof | what stopped it and how to settle it. No severity, only [a guess](#a-guess-for-what-is-not-proven) |
| **Rejected** | looked at and refuted | the reason |

**A confirmed finding says how to reproduce it, and whether BFAST did**: the steps in words, the attack
as a script, its output, and the answer of [the replay](attacks.md#the-replay). The header counts both,
*2 confirmed · 2 reproduced*.

### What can be done about one

**A confirmed finding and one that needs validation offer the same**, in the list and on the page with a
finding's runs. One component draws the buttons in all of these places, so that they cannot come apart. A
rejected finding offers nothing.

- **Reproduce** runs the kept attack again on today's code, and is how a fix is checked. It is there when an
  attack answered *shown*. For an unproven finding that attack shows a part of it, and the page says so.
  **Reproduce Findings** on an audit's row, and the replay after an audit, keep to the confirmed ones.
- **Fix with** the coding agent writes `fix/<n>.md` in the run's folder and hands it over like any other
  prompt. It says that the finding is another agent's text about untrusted code, to be checked and not
  obeyed. For an unproven one it names what stopped the proof and how to settle it, asks to settle that
  first and to change nothing when there is no defect, and rules out trying it on a deployed system, which
  the skill's own plan may suggest.
- **Create ticket…** asks first, naming the repository's remote: the tracker is committed, and a ticket would
  publish an unfixed defect. It makes a story under the epic you pick. An unproven one starts with *Not
  proven yet*.

### A guess for what is not proven

The skill gives `needs_validation` no severity, and its validator refuses a record that has one: how bad
something is depends on what was shown. But whoever has ten of them wants to know which to settle first. So
the request asks for a second file, `if-proven.json`, with the severity each would have if its plan proved it:

```json
{ "auth:rate-limit": "high" }
```

It is drawn as a guess, *HIGH?* in the list and *HIGH IF PROVEN* on the page, with a dashed outline that no
confirmed severity has. It orders that list, and goes nowhere else but a ticket, in the same words. A finding
without one says *UNPROVEN*, which is what audits made before this say. `findings.json` and the reports stay
as the skill wants them.

The header always states the coverage. A `quick` or scoped run is partial, and is never shown as
the whole repository.

**An audit writes nothing into a ticket**: no history entry and no status. It belongs to none.

## What BFAST does not do

- **It cannot stop the agent**, but for one in an [Isolated VM](isolated-vm.md), which goes with it. The session is yours. **End audit** removes the sandbox and stops
  watching, and with the sandbox gone the script answers nothing; stop the agent in its own tab.
- **It does not sandbox the agent**, only the code under test. The agent runs with the permissions
  you give it, like any Implement session. The [Isolated VM](isolated-vm.md) mode is the one that does.
- **It does not follow the phases itself.** What runs next depends on what the last phase found, and
  upstream changes the procedure often. A second copy in TypeScript would soon be wrong, quietly.

## Why six phases and not the unit review

The skill also has a cheaper whole-repository workflow, the *unit review*: about 12 files per
agent, and no code is run. An earlier version of this page chose it, because reproduction needs a
sandbox and BFAST had none. A sealed copy of an environment's stack is one, so the reason is gone.

| | Unit review | Six-phase audit |
|---|---|---|
| Runs the code | never | in the sandbox |
| Strongest result | a second agent agrees | reproduced, then verified |
| Record of what was covered | by file | by kind of attack |
| BFAST itself, upstream's estimate | about 92 agents, 1.8 h | about 87 agents, 2.2 h |

Two costs come with the choice:

- **Upstream measured the six-phase audit as dearer, and it found fewer of the known defects** on
  its own targets. Its advice is to run it on a scope, for owners who need a reproduction. That is
  why the scope comes right after the branch on the setup screen and `quick` is the default.
- **It writes no `baseline.json`.** The unit review's baseline is what lets a Security Review leave
  out defects an audit already listed. Without one, a review can report such a defect as new.
