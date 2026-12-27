# Security reviews and audits

> **Status: experimental**, both features and both modes. The user docs say so where they introduce them, and list
> what to check before an audit: *Check this first* in `web-docs/docs/guides/security-audit.mdx`. BFAST says so on every
> screen of both, in their settings and in the sidebar, and an audit's setup screen in Local Docker names what an agent
> could harm (`checkBefore` in `auditText.ts`). macOS and Windows were not tried.
>
> **Built, but for step 3 of the [delivery order](#delivery-order)**, of which an audit's
> findings have **Fix with** and **Create ticket…**. Claude Code has carried out three whole audits of real
> projects in Local Docker: [what they took](full-audit.md#what-real-audits-took). The first one in an
> Isolated VM with the real Claude was under way when this was written. What was tried besides is under *What was checked* in
> [sandbox.md](sandbox.md#what-was-checked), [isolated-vm.md](isolated-vm.md#what-was-checked) and
> [attacks.md](attacks.md#what-was-checked).

**Security** is the second tool of the **Code Quality** section, beside SonarQube. Behind it is the
open-source skill
[security-audit-skill](https://github.com/cloudflare/security-audit-skill) (MIT), a git submodule pinned to one
commit, which the build puts inside the extension. An audit begins with [choosing the skill](skill.md#choosing-one). BFAST adds what the skill leaves to its host: which code to look at, an
isolated copy to attack, the screens, and a way to run an attack again.

**To use it**, read the guides in `web-docs/docs/guides/`: `security-review.mdx` and `security-audit.mdx`.
This folder is the specification, for whoever changes the code. Read it in this order:

1. **This page**: what the two features and the two modes are, and where they appear
2. [review.md](review.md): a **Security Review** from the click to the ticket's history
3. [full-audit.md](full-audit.md): a **Security Audit** from the setup screen to the results
4. What an audit runs in: [sandbox.md](sandbox.md), the sealed copy ([tiếng Việt](sandbox.vi.md)), then
   [isolated-vm.md](isolated-vm.md), the virtual machine around it
5. [attacks.md](attacks.md): what happens in there: progress, the log, and running an attack again
6. To look things up: [configuration.md](configuration.md), the settings and the threat model file, and
   [skill.md](skill.md), what is shipped from upstream, its scripts and how to update the pin

**One row holds everything it does**, in the sidebar, in the settings, in `bfast.json` and in this folder:

```
Code Quality
├─ SonarQube
└─ Security
   ├─ Reviews      one change, a few minutes, nothing is run
   └─ Audits       the repository or a part of it, attacked in a sandbox
```

| | Security Review | Security Audit |
|---|---|---|
| Looks at | the change on one environment's branch | the repository, or the folders you choose, on any branch |
| Done by | the workspace's AI assistant, read-only | your coding agent, in its own session |
| Runs the code | never | in [a sealed copy of the stack](sandbox.md) |
| You can watch | the files it reads | every attack, with its output, [as it happens](attacks.md#the-running-screen) |
| Strongest result | a claim from reading | an attack that [BFAST itself repeated](attacks.md#the-replay) |
| Specified in | [review.md](review.md) | [full-audit.md](full-audit.md) |

**Cloudflare does not run it and receives nothing.** The method is theirs; the agent, the model and the
machine are yours. BFAST is not affiliated with Cloudflare, which the settings tab says too, and the tool has nothing
to do with `cloudflared`, their tunnel client.

**A sentence is on a screen only when it helps the user choose, says what to do next, or keeps them from misreading a
result.** What is true of every session with a coding agent, such as that the code goes to the AI provider, is in the
user docs and not on the screens. Neither is reassurance about what BFAST did not do.

**Their name is not part of ours.** [Cloudflare's trademark guidelines](https://www.cloudflare.com/trademark/) allow
the name to say whose skill this is and forbid it in the name of a product or a feature, and the MIT license is about
the code alone. So it is **Security Review** and **Security Audit** everywhere a user reads it, and *Uses
security-audit-skill by Cloudflare, Inc., version ff8913c* stands under that title on every screen of both tabs but
the audit's setup, where the skill is chosen. The name links to that commit on GitHub, or, on the results of an older
run, to the commit that run followed (`skillLink`). The settings key `audit.cloudflare` stays: it says whose skill
the settings are for. `THIRD_PARTY_NOTICES.txt`, which `scripts/third-party-notices.js` writes when the extension is
packaged, has the license.

## Two modes

A Security Audit attacks a sealed copy of the stack. **Where the agents are meanwhile is the user's choice**, on
the setup screen, with a default in [`audit.cloudflare.mode`](configuration.md#fields):

| | **Local Docker** | **Isolated VM** |
|---|---|---|
| The app is attacked in | Docker on this machine | Docker in a virtual machine |
| The agents run | on this machine, with the user's permissions | in the same virtual machine, with no way out but to Claude |
| Good for | your own code | code you do not trust |
| Agent | the one Implement hands over to | Claude Code |
| Needs | Docker | Docker on Linux with KVM, and an Anthropic API key |
| Specified in | [sandbox.md](sandbox.md) | [isolated-vm.md](isolated-vm.md) |

The names say where things run and not how safe they are, but for the one that is isolated. *Local Sandbox*
would have promised for the agents what holds only for the app.

Both go through the same session, copy, script, screens and replay. `AuditSession` picks the engine by the
run's `mode`, and `IsolatedVm` is a `SandboxEngine` with what the other mode has no need for: putting the
agents in, and getting the results out. An audit from before there were modes is a Local Docker one.

## Where the name appears

| Place | Text |
|---|---|
| Sidebar, Code Quality | the root row **Security**, with the pinned commit's date beside it |
| An environment's menu | **Run Security Review**, under SonarQube's **Run Scan** |
| Palette | **Security Audit…**, **Run Security Review of Workspace Changes** |
| Tabs | `Security Review — ST-1.2`, `Security Audit — app-service` |
| Settings, Scan tab | one section **Security reviews and audits**, with Review, Audit, Isolated VM and Sandbox inside it |
| `bfast.json` | `audit.cloudflare` |

## The sidebar

```
Security                                     Experimental · 17 Dec 2026
├─ Reviews                                   [Review Workspace Changes]
│  ├─ ST-1.2                 1 needs attention
│  └─ workspace              passed
└─ Audits                                    [Security Audit…]
   ├─ web-client             feat/login · attacking · 9 tried, 2 shown · 22 Dec
   └─ app-service            2 confirmed · 2 reproduced · 18 Dec
```

The root row is there whether or not anything has run. It opens its section of the settings on a click.
**Reviews** holds the last review of each target, one whose answer could not be read included, and **Audits** every audit kept; clicking one reopens
its tab. The two buttons sit on their rows because the title bar's play button already means **Scan
Workspace**. A row names the branch when it was not the one that was open. An audit's row moves with the section's own timer, and at once when it gets to its next
stage. The sealed copy it attacks has a row of its own, [in Environments](sandbox.md#in-the-sidebar).

| Command | Where |
|---|---|
| `bfast.runSecurityReview` — **Run Security Review** | an environment's context menu, group `3_scan@2`, in the same settled states as **Run Scan** |
| `bfast.reviewWorkspaceChanges` — **Review Workspace Changes** | the **Reviews** row, and the palette |
| `bfast.openSecurityReview` — **Open Security Review** | a review row; hidden from the palette |
| `bfast.securityAudit` — **Security Audit…** | the **Audits** row, and the palette. Opens the setup screen, or the audit that is going |
| `bfast.openSecurityAudit` — **Open Security Audit** | an audit row, and its copy's row in Environments; hidden from the palette |
| `bfast.reproduceFindings` — **Reproduce Findings** | an audit row with confirmed findings: [the replay](attacks.md#reproduce), against today's code |
| `bfast.removeAuditSandbox` — **Remove Sandbox** | an audit row whose sandbox is still up, and a copy in Environments that is left over |
| `bfast.deleteAudit` — **Delete Audit…** | every audit row; refused while the audit is going |
| `bfast.removeAuditVmDisk` — **Remove the Isolated VM Disk…** | the palette; refused while an audit's copy is up |

The output channel is **BFAST Code Quality**, shared with the scanner. It carries the phases, the
scripts' own lines and the files the agent read. It never carries a finding or an attack's output:
people paste logs into issues. Those stay in the tab and in the run's folder, and so does what the agent
thinks, since that can spell a finding out.

## Delivery order

| Step | Contents | Done when |
|---|---|---|
| **1. Core** | the pinned skill, the script wrappers, the runner, the run store, `baseRef` in the marker, the `AiRequest` changes in [skill.md](skill.md#what-airequest-needs), and the review's fields of `audit.cloudflare`, which the runner reads | the runner passes against `FakeAiProvider`, and one real review finds a planted defect in a scratch worktree |
| **2. Security Review** | the tab, the commands, the sidebar rows, the form section of `audit.cloudflare`, the history entry, `web-docs/` | a story can be reviewed from the sidebar and every row of [Outcomes](review.md#outcomes) has a test |
| **3. Using the result** | *Built for an audit's findings with step 4:* create a ticket from a finding, hand a finding to the coding agent. *Open:* the same for a review's findings, draft a threat model, an MCP function of its own (off by default, since each call spends money) | — |
| **4a. Security Audit** | the setup screen, the prompt, the hand-over, the watcher, the checks, the results, [full-audit.md](full-audit.md) | an audit of one folder of a sample project, with no sandbox, shows its results in BFAST, also after VS Code was closed |
| **4b. The sandbox** | [sandbox.md](sandbox.md), and with it the script's journal, the attack list and the live log of [attacks.md](attacks.md) | a defect planted in the sample project comes back `confirmed`, each attack is on screen while it runs, and Docker's containers, volumes, networks and images are the same before and after |
| **4c. Reproducing** | the replay after an audit, **Reproduce** on a finding, the history of both | the planted defect replays as *Reproduced*; with the defect fixed, the same file answers *No longer shows* |
| **5. Isolated VM** | [isolated-vm.md](isolated-vm.md): the second mode | nothing in the machine reaches anything but Claude, tried from the agents, the app and the machine as root, and a whole audit goes through it |

Steps 1, 2, 4a, 4b, 4c and 5 are built. The details of what is left of step 3 are decided when it starts.
