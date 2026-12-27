# Security Review: one change

> **Status: built, [experimental](README.md).** Creating a ticket from a finding and handing one to the coding agent are step 3 of
> the [delivery order](README.md#delivery-order).

Right-click an environment in the **Environments** section → **Run Security Review**: one
read-only agent reads the change on that environment's branch, looks for the security defects
the change brings, and the findings open in an editor tab. The verdict is recorded on the
environment's ticket.

It sits in **Code Quality** beside SonarQube because it answers a question SonarQube does not.
A scan matches rules against a codebase; a review follows one change from the input an attacker
controls to the operation it reaches, and says which control is missing on the way.

The method is not BFAST's. It is the *diff review* workflow of Cloudflare's
[security-audit-skill](https://github.com/cloudflare/security-audit-skill) (MIT), shipped inside
the extension at a pinned commit. BFAST supplies what that skill leaves to its host: which change
to review, the agent, the tab, and the record on the ticket.

## The shape: one change, one agent, one verdict

```
Run Security Review
   │
   ├─ build    build-packet.cjs   the change + the review rules → packet.md, meta.json
   ├─ review   AiProvider.run     one agent, Read / Glob / Grep only → reply.txt
   ├─ check    AiProvider.run     optional: a second agent re-reads the blocking findings
   └─ gate     gate.cjs           checks the reply, decides what blocks → result.json
                                        │
                                        ├─ the tab
                                        ├─ .bfast/security/<target>/<runId>/   (ignored by git)
                                        └─ one line in the ticket's history
```

Two of those steps are scripts that always give the same answer for the same input, and one or two
are a model. The split is the skill's, and it is the reason to adopt it rather than write a
prompt: the model never decides whether the review passed. It reports findings, and a script
decides, so a reply that is malformed, empty or cut off is a review that **did not complete** and
can never read as "no findings".

## What gets reviewed

| Started from | Head | Base |
|---|---|---|
| a ticket's environment | that worktree **as it is on disk**, uncommitted and untracked files included | the branch the environment was created from |
| **Review Workspace Changes** | the workspace folder as it is on disk | see below |
| the **Master** environment | the same as **Review Workspace Changes** — it is the workspace folder | see below |

**Uncommitted work is part of the change.** A ticket is usually reviewed before it is committed,
and a review that silently skipped the file you just wrote would be worse than none. Files git
ignores are not reviewed.

**The base is the merge base**, so commits that landed on the base branch after the environment
was created are not reported as this ticket's.

Where the base comes from, first match wins:

1. **The environment's marker.** Create records the branch the worktree was cut from as `baseRef`
   in `.bfast/environment.json` — an epic's branch, for a story whose environment was created
   there. It is recorded only for a branch Create **made**: a re-created environment lands back on a
   branch that already existed, and today's checkout says nothing about where that one began. An
   environment without the field uses the next rule.
2. **`audit.cloudflare.baseRef`** in `bfast.json`.
3. For an environment, **the branch checked out in the source repository**.
4. For the workspace, **`origin/HEAD`, `origin/main`, `origin/master`**, the first that exists.
5. For the workspace, **`HEAD`** — uncommitted changes only, and the tab says so.

A ref that no longer resolves is skipped, not fatal. The setup screen names the base and the rule
that chose it, for the reason the scan tab names where its project key came from: a review
against the wrong base is wrong in a way nothing else on screen would show.

A ticket with no environment has nothing of its own to review, and BFAST says so instead of
reviewing the workspace under that ticket's name. That is the rule
[docs/scan/](../scan/README.md) already holds.

### BFAST's own files

The tracker and `.bfast/` live in the repository, so they are part of the change too, and none of
it is the application's code. Three cases, handled differently because git allows different
things:

| Files | What happens |
|---|---|
| **untracked**, under the tracker folder or `.bfast/` — the environment marker, Implement's prompts, a ticket not committed yet | left out |
| **committed**, prose (`Story.mdx`, `history.md`) | listed by name without their diff; the skill treats them as documentation |
| **committed**, not prose (`metadata.yaml`, an approved UI page's `.html`) | reviewed like any file. Upstream's packet builder has no option to leave a path out |

The last row costs tokens and can use up the diff budget, so a missing line in one of *those*
files does not make a review incomplete — see [Outcomes](#outcomes).

## Your first review

1. Create an environment for a story and do some work on its branch.
2. Right-click the environment → **Run Security Review**. The stack does not have to be running:
   a review reads source, not containers.
3. The **setup** screen shows what will be reviewed, against which base, and whether the
   repository has a threat model. Press **Review**.
4. Watch the activity log. The agent's thinking and every file it reads appear as they happen,
   which is how a run of several minutes differs from a hung one.
5. Read the findings. Click a location to open the file at that line.

Nothing needs installing beyond the AI assistant the workspace already uses. A missing assistant
disables **Review** and says why.

The setup screen is not a guess: BFAST builds the packet the way a run does, in a temporary folder it
then removes, and shows what came out. It looks again whenever you come back to the tab. With nothing
to review, or nothing to compare with, **Review** is disabled and the screen says why. Opening the tab
never starts a review, since a review costs money: only the **Review** button does.

## Outcomes

One row per outcome the runner can produce; the code must keep matching this table.

**No outcome ever changes a ticket's status.** Run Tests owns `done` and `blocked`, and a review
writes a history entry and nothing else.

| Outcome | When | What the tab says | History entry |
|---|---|---|---|
| `passed` | the gate exits `0` | "No blocking findings", with the rest listed | yes |
| `blocked` | the gate exits `1` — at least one finding at or above `audit.cloudflare.failOn` | the findings that block, worst first | yes |
| `incomplete` | the gate exits `4`, and a file **outside** the tracker and `.bfast/` has changed lines the packet could not hold | "Incomplete", the files and lines not covered, and whatever was found | yes, saying incomplete |
| `nothing` | the builder exits `10` — only documentation, tests, lockfiles or generated files changed | "Nothing to review" | none |
| `not-completed` | the gate exits `2` — the agent's reply holds no usable result | "The review did not complete", with **Review again** | none |
| `not-configured` | no workspace, no environment for the ticket, not a git repository, no commit yet, or no base could be resolved | what is missing | none |
| `script-failed` | the builder exits `2`, a script could not be started, or the gate ended without writing its result | the script's last line, with **Show Log** | none |
| `agent-failed` | the assistant is missing, refused, or failed | the provider's own message | none |
| `timeout` | the agent went silent past `ai.idleTimeout` | how long it was silent | none |
| `cancelled` | you pressed Stop or closed the tab | — | none |

Exit `4` with missing lines **only** in the tracker or `.bfast/` is `passed`: the application's
code was covered in full. The per-file counts come from `meta.json`, which lists every file.

**"Blocked" blocks nothing.** It is the skill's word for a finding at or above the threshold, and
BFAST stops no commit, merge or status change over it. The tab says *needs attention*; the spec
keeps the gate's word so that the code, the skill's documentation and this table agree.

### The history entry

```md
## 2026-12-19T09:41:07.000Z — Alex — security-reviewed
> Security review: **1 blocking finding** — 1 high, 2 medium. Reviewed `3f2c1ab` and uncommitted
> changes against `main`. Details are kept on the machine that ran it. (Claude Code CLI,
> opus, 14 turns, $0.410)
```

**Counts, never findings.** `history.md` is committed. A title and a `file:line` would publish an
unfixed vulnerability to everyone who can read the repository, for as long as git keeps history,
so neither goes in, and nor does the name of the affected file. The line is written with
`recordNote`: no status change and no `updatedAt` bump, so a board open mid-edit can still save.

## The second check

With `audit.cloudflare.secondCheck` on, a second agent that did not write the findings re-reads each blocking
one and answers `confirmed`, `refuted` or `unclear`. A finding then blocks only when it is
confirmed at or above the threshold.

It can only take a block away. It finds nothing new, and it fails closed: when its reply is
unusable, or the checker itself fails or goes silent, every finding blocks as first reported and the
tab says the check did not complete. A
refuted finding stays in the list with the checker's reason, since the checker is a model too.

**It runs only when `audit.cloudflare.failOn` is `medium` or `low`.** Upstream measured it: at `medium` it
removed about a fifth to a quarter of the wrong blocks and about a tenth of the right ones; at
`high` it lost about a quarter of the right ones. The settings form disables the switch at `high`
and `critical` and says why. It also does not run when a blocking finding already has high
confidence — the gate decides that, with exit `3` or `1`.

## The tab

One tab per target, revealed rather than duplicated. Screens, in order: **setup** → **building** →
**reviewing** → **checking** (second check only) → **report**. Every one says *Experimental* beside its name and
[whose skill it uses](README.md) below it.

Each finding shows its severity, confidence and category, then the five facts the skill requires
before something counts as a finding:

| Field | Answers |
|---|---|
| Attacker | who does this |
| Path | how their input reaches the operation |
| Missing control | what should have stopped it |
| Impact | what they get |
| Fix | the smallest change that closes it |

Blocking findings come first. The others follow under their own heading, each with the gate's
reason for not blocking. A finding whose file or line does not exist is marked as such: the
reviewer saw something and named the wrong place, so it is worth reading and cannot be clicked.

Above the findings the report says what limits it: a missing threat model, lines the review did
not cover, a second check that failed.

Stop is there throughout, and closing the tab is as clear a stop. A reloaded window brings the tab
back on the last **finished** review, read from disk, and never on a run, which was a child
process that session owned.

One review at a time per target. A second target can run beside it, and every agent takes one of
the window's `ai.concurrency` slots, the same ones Generate uses. A Stop while the review is still
waiting for a slot takes effect at once.

## Where a review is kept

```
<source repository>/.bfast/security/
  .gitignore                          `*` — the folder ignores itself
  ST-1.2/2026-12-19T09-41-07.000Z/
    packet.md   meta.json             what was reviewed
    excludes                          the ignore list git was handed while the packet was built
    reply.txt                         the agent's answer, byte for byte
    check.md    verdicts.txt          second check only
    result.json                       the gate's answer, and what the tab renders
    run.json                          ticket, checkout, base, head, model, cost, outcome, skill commit — written last
  workspace/…
```

- **It ignores itself**, the way `.bfast/ui-drafts/` does, so a finding cannot be committed by
  accident and no `.gitignore` of yours has to know about it. It also keeps the folder out of the
  next review.
- **It belongs to the source repository, not the worktree.** Deleting an environment deletes its
  worktree, and the findings have to outlive it. A worktree window writes to the repository it
  came from.
- `run.json` is written last, so a folder without one is a run that died and is not listed. The three
  verdicts and `not-completed` get one, the last so that its reply can be read; any other ending removes
  its folder at once. A folder that died with the window is removed a day later.
- The last **10** runs per target are kept. Older ones are deleted when a new one finishes.
- A rank's `#` is written `_` in a folder name, the rule test results follow.

This is the opposite choice from test results, which are meant to be committable. A test run is a
fact about the team's work; an open vulnerability is a fact you do not hand out.

## Trust

- **The change is untrusted input.** It may have arrived in a `git pull`, and its text can address
  the reviewer. The agent has `Read`, `Glob` and `Grep` and nothing else — no shell, no write, no
  network — so the worst an instruction hidden in the code can do is make the review miss
  something or say something false. The packet tells the agent to report such text, not obey it.
- **The rules come from the extension, never from the checkout.** A change cannot edit the prompt
  that reviews it. The threat model is read from the **base** of the change, so a change cannot
  switch off its own review either.
- **Your code goes to the AI assistant's model provider**, as it does for every other run of the
  assistant. The scripts BFAST calls send nothing anywhere.
- **The agent can read what is in the checkout**, an untracked `.env` included. The packet tells it
  never to copy a secret into its answer. That is an instruction, not a lock.
- **Creating tickets from findings publishes them.** The tracker is committed. When that arrives
  (see [Delivery order](README.md#delivery-order)) it asks first, naming the repository's remote.

## What a review is worth

Read this before you act on one, and before you rely on an empty one.

- **A finding is a claim from reading the code.** Nothing ran. Confirm it before you change
  anything. Upstream's own measurement of full audits was that most `high` findings were real and
  about half of the `medium` and `low` ones were noise or overstated.
- **"No blocking findings" is not "safe".** One pass finds part of what repeated passes find, and
  two runs on the same change report different things.
- **It sees the change, not the system.** A defect that was there before, or one that needs a
  distant part of the code to understand, is a [full audit](full-audit.md)'s job.
- **A threat model is the cheapest improvement.** Without one the agent guesses who the attacker
  is. See [configuration.md](configuration.md#the-threat-model).

## Limitations

- **A change larger than `audit.cloudflare.maxDiffBytes` is cut** and reported as `incomplete`. Split the
  work, or raise the budget if the model's context allows it.
- **A stale local base inflates the change.** If the story branch merged a newer `main` than your
  local `main` has, those commits look like the story's. Update the base branch.
- **Symbolic links are not followed.** A changed link is shown as its target's text.
- **Vendored, generated, minified and binary files are skipped** by upstream's path rules, also
  when you edited one by hand. The packet lists each with the reason.
- **A partial clone can fail**, because the scripts refuse to fetch missing objects.
