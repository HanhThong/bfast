# Attacks: progress, log and reproducing

> **Status: built, [experimental](README.md).** Everything marked *checked* was first tried by hand with a prototype of the script,
> against a small app made for the purpose. [What was checked](#what-was-checked) has the results.

Once the [sandbox](sandbox.md) is sealed, the agents attack the copy for minutes or hours. This page says
what you see meanwhile, what is kept, and how an attack is carried out **again**: by BFAST after the
audit, and by you whenever you like.

The skill does not cover this. It records how a finding was reproduced as *text*: who attacks, the
input, the steps, what was observed. Text cannot be run, and nobody can check it without redoing the
work. So the sandbox's script asks for one thing more: **an attack is a file**.

```
agent ── attack <finding> < script ──► sandbox.cjs ──► the attacker's container
                                          │
                                          ├─ the script itself, byte for byte
                                          ├─ its output, while it runs       ──► the running screen
                                          └─ shown · not shown · broke
                                                     │
                       after the audit               ▼
                       BFAST runs the same file on a fresh copy ──► Reproduced · Did not reproduce
```

## An attack is a file

A shell or Node script, given to the [sandbox's script](sandbox.md#the-script) over standard input:

```sh
# A teacher reads another teacher's quiz by its number
# The script works at all: bob can read his own quiz
wget -qO- --header 'Cookie: user=bob' $TARGET/quiz/2/export | grep -q bob-quiz || exit 1
# The attack: bob asks for quiz 1, which is ann's
out=$(wget -qO- --header 'Cookie: user=bob' $TARGET/quiz/1/export 2>&1); echo "$out"
echo "$out" | grep -q ann-private-answers && exit 10
exit 11
```

(The sample app knows a user by that cookie alone. A real script signs up first.)

**The exit code is the answer, and only two codes are one:**

| Exit | Result | Means |
|---|---|---|
| `10` | **shown** | the defect showed itself |
| `11` | **not shown** | the attack ran as intended and the app held |
| anything else, `0` included | **broke** | the script did not get as far as an answer |

`0` and `1` are left out on purpose. A script that ends on any working command returns `0`, and one
that crashes returns `1`. With those as answers, a forgotten check would confirm a defect, and a typo
would clear one.

The prompt gives the agents these rules for the script:

1. **The first comment is its title**: one sentence, what it shows. It is what the list displays.
2. **The app's address is `$TARGET`**, never written out.
3. **It makes what it needs**: its own accounts and records. It does not rely on what ran before.
4. **It first does something that has to work**, like signing in, and stops with another code when that
   fails. Without it, "not shown" could mean that the app was down.
5. **It prints what came back**, so the output shows the defect to a person.
6. Dummy values only.

A script holds at most 64 KB and is killed after 120 seconds, like every command.

## What the script writes down

`sandbox.cjs` keeps a journal of every command, attack or not. It lies in the run's folder, which git
ignores:

```
.bfast/security/audit/<runId>/
  sandbox/
    events.jsonl                      one line when a command starts, one when it ends
    log/0041.txt                      its output, written while it runs
    attacks/<finding>/1.script        what was run, byte for byte
                      2.script        the next try
  agents/<agent>/artifacts/
    sandbox-0041.txt                  the same output, where the skill looks for evidence
  replays.jsonl                       what BFAST's own replays answered
  replays/<time>/                     a journal like the one above, for each of them
```

```json
{"n":41,"at":"…","event":"start","kind":"attack","agent":"verifier-1","fingerprint":"quiz:export-owner","attempt":2,"script":"attacks/quiz%3Aexport-owner/2.script","title":"…"}
{"n":41,"at":"…","event":"end","code":10,"ms":812}
```

- **`--agent <id>` is required.** It says who is attacking, and the skill accepts evidence only from the
  agent's own `artifacts/` folder. The script writes the file there, so no agent has to copy one, and the
  skill's ledger validator accepts it *(checked)*.
- **`<finding>` is the skill's fingerprint**, the name a candidate keeps up to `findings.json`. That is
  what ties an attack to its finding. As a folder name it is percent-encoded, so `../` in it stays a
  name *(checked)*; one too long for a folder is replaced by its hash.
- **The journal's place comes from a label on the attacker's container**, set when BFAST makes it. A
  label cannot be changed afterwards, so the script still trusts no file.
- **The journal is for reading, not for proof.** In Local Docker the agent runs on this machine and could write
  to that folder. In an [Isolated VM](isolated-vm.md#the-door) the agents can only read it, but whoever took the
  machine over could write it. What proves a finding is [the replay](#the-replay).

## The running screen

The skill's six phases stay on top, as [an estimate](full-audit.md#which-phase-is-running). Below them are
the views of the same run:

| View | Answers | Read from |
|---|---|---|
| **Activity** | what the agents are doing, attack or not | [Claude Code's own record](full-audit.md#what-the-agent-is-doing) |
| **Attacks** | what is being tried now, and what came of it | the journal |
| **Coverage** | which parts of the app were looked at, for what | the skill's ledger |
| **Sandbox log** | everything that ran in the sandbox, in order | the journal |

**Attacks** has a row for each finding under test: its title, its state, and which agent is on it.
States are *Running*, *Defect shown*, *Not shown* and *Script broke*, and the chips above the list
filter by them. A finding tried more than once has one row with its latest state and the number of
tries. The open row shows the script and its output, which grows while it runs.

**There is no percentage.** How many attacks will come is not known in advance: one that works leads to
others. The screen counts what is known, *9 tried · 2 shown · 1 running*, and coverage has a total,
*6 of 14 units*.

**Sandbox log** lists every command with its time, agent, duration and exit code, `run` included. The output of
the one you open appears beside it; until you open one it is the newest. A field above the list finds a
command or an agent.

Reading it:

- BFAST reads both files from where it stopped last time, and a line that is not finished yet waits for
  the next read. The tab gets at most four updates a second, lists the last 1,000 commands and shows the
  last 2,000 lines of one; **Open folder** leads to the files.
- **Output is text.** It comes from an app under attack: colour codes are removed, and nothing in it
  becomes a link or markup.
- A command with a start and no end 30 seconds past its limit is shown as *Stopped*. Its agent has
  gone.
- With no sandbox there is no journal, and the screen has only **Activity** and **Coverage**.

## The replay

**BFAST does not take the agent's word for a confirmed finding.** When the results have passed
[their checks](full-audit.md#results-are-checked-before-they-are-shown), it carries every confirmed
attack out itself. No model takes part, so it costs nothing but time.

1. A **fresh copy** is built and sealed from the source the audit used, and the audit's own copy is
   removed. Hours of attacks have changed that one. An Isolated VM is
   [rolled back](isolated-vm.md#rolling-back) to before the agents came instead, which takes seconds.
2. The last attempt that answered *shown* is run for each confirmed finding, worst first.
3. One that does not answer *shown* now is run **once more, alone, on another fresh copy**. An attack before
   it may have changed what it relies on.
4. Everything is removed.

**A script that breaks is run again on the same copy**, every five seconds until the copy is three minutes
old. The app answers at its door while a service behind it still starts, and a stack whose services have no
health check gives no sign of it. Rule 4 of [a script](#an-attack-is-a-file) is what makes this safe: only
`10` and `11` are answers, and one that could not sign in gives neither. The step on the screen says that
BFAST waits, and **Skip** ends it. Each try is in the journal, and the answer names the last one's output.

| Answer | The finding says |
|---|---|
| shown | **Reproduced** |
| not shown, alone | **Did not reproduce**, with both outputs |
| broke, alone | **Could not be replayed**, with the output |
| no attempt ever answered *shown* | **No attack was kept**: only the agent's text says how |

The skill's verdict is not changed: a finding that did not reproduce stays under *Confirmed*, below the
ones that did, with a warning. It may depend on timing, or it may have been wrong.

The screen lists the attacks with their answers as they come, beside the output. **Skip** goes to the
results without the rest, which then say *Not replayed*.

## Reproduce

Each confirmed finding shows **how to reproduce it**, for a person and for a machine. One that needs
validation has the last three rows, when an attack answered *shown* for it:

| Part | From |
|---|---|
| who attacks, the input, the steps, what was observed | the skill's `execution` record |
| the script | the kept file |
| what it printed | the replay's log |
| when it was last run, on which code, and the answer | `replays.jsonl` |

**Reproduce** runs that script again: a fresh copy of the code **as it is now** ([another branch](full-audit.md#another-branch): its last commit), sealed as always, the
same file, and then the copy is gone. It needs no agent and works after VS Code was closed.

| Answer | On changed code | On the audited code |
|---|---|---|
| shown | **Still shows** | **Reproduced** |
| not shown | **No longer shows** | **Did not reproduce** |
| broke | **Could not be run** | **Could not be run** |

- **This is how a fix is checked.** The same file that proved the defect is run on the fixed code.
- **"No longer shows" means this attack no longer works**, not that the defect is gone: a fix can stop
  one input and miss the next. The screen says so.
- **"Could not be run" is never a pass.** A change that moves the route also breaks the script.
- **Reproduce Findings** on the audit's row does it for all confirmed findings, by the rules of the
  replay.

**By hand.** **Copy script** gives you the file. It needs only the app's address:

```bash
TARGET=http://localhost:3000 sh quiz-export-owner.sh; echo $?
```

Read it first. An agent wrote it, and against your own environment it changes your own data. BFAST never
runs one outside a sandbox.

## What stays open

- **The agents share one copy.** One can change data another relies on, or bring the app down. During
  the audit that shows as *Script broke*, not as *Not shown*. The replay's fresh copy is what settles it.
- **A script can lie**: `exit 10` alone would count as shown. The skill's second agent reads the
  attack, and the output is on screen, but no program can tell.
- **An attack that depends on timing** may answer differently each time. It is run at most twice.
- **An app that needs the network at start** can fail to come up for a replay as it can for an audit.

## What was checked

A Node app with two planted defects, an export without an owner check and a reset link that works twice,
with each copy sealed as [sandbox.md](sandbox.md#building-it) describes.

| | Result |
|---|---|
| Both attacks on the audit's copy | shown |
| The same files on a fresh copy | shown |
| The same files with the two defects fixed | not shown |
| An attack that needs the first password, after another had changed it | broke; on a fresh copy, shown |
| A script that ends without an answer (exit `0`) | broke |
| A script past its time limit | broke |
| An app that does not answer | broke |
| Output of a command that prints a line a second | in the file line by line, while it ran |
| Four commands at the same moment | four numbers, no event lost or mixed up |
| An empty script, a missing `--agent`, `../` as the start of a name | refused |
| The evidence file, in the skill's own ledger validator | accepted; the same file outside the agent's folder, refused |
| A copy of this one small service | sealed and answering in 1.3 to 1.6 s |

Afterwards Docker's containers, volumes, networks and images were identical to the list taken before.

**With the code itself**, on a four-service sample with one planted defect: *shown* in the audit's copy;
*Reproduced* on a fresh copy filled from the audit's own; and with the owner check added, the same file
answered *not shown* twice, the second time alone on another copy: *No longer shows*. A replay took about
25 s, and that last one, with its two copies, 40.

**On a real project**, a stack of nine services whose API has no health check, with the two attacks a real
audit had kept:

| | Result |
|---|---|
| Before the wait was built: the replay after the audit, on two copies | broke both times, `502` a third of a second after the copy was sealed |
| At the audited commit | broke twice with that `502`, then *shown*, 15 s after the copy was ready |
| The second attack, on the same copy | shown |
| At the commit that fixes the defect | broke twice, then *not shown*; the same on a second copy |

Building and sealing that copy takes about 100 s, so such a replay takes two and a half minutes, and four when
the answer has to be asked twice.

**In real audits** the journal grew to 85 commands in 1 h 43 min: [what they took](full-audit.md#what-real-audits-took).

**Not tried yet:** a journal of several hours.

## In the code

`src/audit/sandbox/`: `journal.ts` (Node-free: events in, the attack list and the counts out),
`journalReader.ts` (the files, from an offset) and `replay.ts` (the order, the second run alone, the
answers), beside the files named in [sandbox.md](sandbox.md#in-the-code). `src/audit/auditSession.ts`
drives them, and runs a kept script through `sandbox.cjs` itself, as the agent `bfast`. `journal.ts` is bundled into
the webview, so it has no `node:` import.

**Done means** these hold, each as a test:

- only `10` and `11` are answers; `0`, `1`, a signal and a missing end are not;
- a journal cut off in the middle of a line loses nothing once the rest arrives;
- a script is stored before it runs and replayed byte for byte;
- a replay never runs on a copy that an audit has used;
- *not shown* is reported only after a run alone on a fresh copy;
- "Could not be run" and "Not replayed" are never drawn as a pass;
- a script that breaks on a young copy is run again there, and given up on once the copy is old enough;
- on real Docker: a planted defect answers *shown*, and *not shown* once it is fixed.
