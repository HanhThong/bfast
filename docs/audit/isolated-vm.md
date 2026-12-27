# The Isolated VM mode of a Security Audit

> **Status: built, [experimental](README.md).** Tried on Debian 13 with Docker Engine 29.10, on a server that is a virtual machine
> itself. [What was checked](#what-was-checked) says with what, and what was not tried.

A [Security Audit](full-audit.md) runs in one of [two modes](README.md#two-modes). In **Local Docker** the
app is attacked in [a sealed copy](sandbox.md) on this machine, and the agents run beside it with the user's
permissions: that copy is isolated, they are not. In **Isolated VM** both are inside a virtual machine that
reaches one thing outside, Claude.

The sealed copy is the same in both, built and checked by the same code. This page is about what lies around
it.

```
this machine
├─ BFAST ── docker exec ─────────────┐  the only way in, from here to there
│                                    ▼
├─ container  …-machine      ┌─ QEMU, and the virtual machine in it ─────────────────────────┐
│  no network, no capability │  Debian · a Docker of its own                                 │
│                            │  ├─ bfast-agent   Claude Code. No network, no Docker          │
│                            │  │      │ two sockets                                         │
│                            │  ├─ bfast-door    runs sandbox.cjs, and nothing else ──┐      │
│                            │  └─ the sealed copy of the stack, and its attacker ◄───┘      │
│                            └────────│──────────────────────────────────────────────────────┘
│                                     │ a socket in a volume
└─ container  …-gate  ◄───────────────┘  holds the API key ──► api.anthropic.com
```

## The three walls

| Wall | Holds back | Made of |
|---|---|---|
| **The machine** | everything in it, root and its kernel included | KVM. The container around QEMU has no capability, a read-only file system, no port and no mount of this machine. QEMU's own filter lets it start no program |
| **No network** | the Internet, the LAN, this machine and its other containers | that container is **disconnected from Docker's network** before any agent is there. What is left in it is its own loopback |
| **The gate** | everything but a message to Claude | [a program outside the machine](#the-gate) that knows one address and holds the API key |

**All three are outside the machine.** Whoever becomes root in it can change its firewall, its Docker and
the door, and is still where they were.

**Nothing is installed on this machine.** QEMU, its disk and the firewall are containers and volumes with the
[label](sandbox.md#the-four-rules) every sealed copy has, so what lists and removes a copy lists and removes a
machine. No `sudo`, no bridge, no route: an audit cannot cut the network of whoever started it.

## What it needs

- **Docker on a 64-bit Intel or AMD Linux machine with KVM** (`/dev/kvm`). A server that is virtual itself
  needs nested virtualization, which whoever runs it switches on. BFAST finds out by starting a container
  that asks for the device.
- **Environments on Docker Compose**, as in the other mode.
- **An Anthropic API key**, the one of **Set API Key for Isolated VM** or else the AI assistant's. The sign-in of a
  Claude plan cannot be used: it would have to be stored and passed on, which
  [Anthropic does not allow](../ai/sign-in.md).
- **12 GB of free disk**, and 4 more the first time. Below 3 GB the machine is stopped, so a full disk is its
  problem and not the user's. Memory (`vmMemory`, 8 GB) is taken as it is used.

The setup screen says which of these is missing, one at a time, and **Prepare** waits for it. There is no way
on without the machine: *Continue without it* would start the agents on this machine, which is what the user
chose against.

## The disk

Every audit starts from the same disk: Debian's own cloud image, checked against its published SHA-512, with
Docker's packages, three images and Claude Code. `audit/vm/provision.sh` and `user-data` make it once, in
about four minutes, and Debian says over the serial line how far it is.

It is a volume named after a hash of the files that made it. When BFAST changes one of them, the next audit
makes a new disk and removes the old one. **Remove the Isolated VM Disk…** in the palette removes it by hand.

An audit writes on a throw-away layer over it. Nothing of one audit is there in the next.

## Building the copy

1. **Start.** The container starts and waits. Another one, with the one right to do it, puts a firewall into
   its network and is gone; only then does the machine start. It has the Internet now, because a stack
   downloads images and packages. It does not have this network: every private address is refused, but for
   the name server's port 53.
2. **Build, start and seal the copy**, by [the same steps](sandbox.md#building-it) as on this machine. BFAST
   talks to the Docker in there through [a socket of its own](#reaching-it).
3. **Take the machine's network away**, and check it: [below](#how-bfast-knows).
4. **Keep it.** QEMU writes the whole machine down, memory included.
5. **Put the agents in**, and open the gate.

### Rolling back

What was kept in step 4 is what [the replay](attacks.md#the-replay) runs on. Going back to it takes seconds
and undoes everything since: the agents, their files, whatever an attack left in the app, and a machine
somebody had taken over. So a replay is of the audited code to the byte, and needs no network to build
anything. **Reproduce** makes a new machine, since the code is another, and rolls that one back for a second
try.

## The agents

`bfast-agent` has Claude Code, the code, the skill and the output folder, and:

- **no network at all**, only two sockets: the door and the gate
- **no Docker**, a read-only file system, no capability, and a user that is not the machine's
- **no credential.** Claude Code is given a placeholder, which the gate replaces
- the code read-only, with its last 200 commits: the skill looks for defects that were fixed before. No
  remote, since its address can hold a password

It runs with `--dangerously-skip-permissions`. There is nothing in its reach that asking would protect, and a
question nobody sees stops an audit for the night. `WebFetch` and `WebSearch` are switched off: both work on
Anthropic's side, and [the gate](#the-gate) would refuse them.

### The limit

The request tells the agent how many agents it may start. Here that is also enforced, because every one of them is
paid for by the user's key:

- **A hook refuses the one too many.** Claude Code asks `audit/vm/agent-limit.cjs` before each agent it starts, and
  the answer *no* comes with the reason, so that it can finish with what it has. The hook is in *managed* settings, a
  file mounted read-only where nobody in there can change it or switch hooks off.
- **What would start agents unseen is not offered**: the `Workflow` tool, and `claude` as a command.
- **At twice the limit BFAST ends the line to Claude**, by removing the gate. It counts from the session's own record,
  outside. That is for a count somebody tampered with, and not for one or two over: Claude Code starts a few helpers
  of its own, which the record has too. The screen says that the line is cut only once it is. Until then it says that
  the key is still in use, and every look tries again.

In Local Docker the agent is the user's and BFAST has no hold on it. There it only
[says so](full-audit.md#the-agent-limit).

**Prepare** ends with a terminal on it, where the user presses Enter, as in the other mode. Claude Code runs in
`tmux`, so a closed terminal or a lost connection does not end the audit. **Open Claude Code** goes back to it.

### The door

The five commands of [the script](sandbox.md#the-script) are the same words here. `node
/audit/bin/sandbox.cjs` sends them over a socket to `bfast-door`, which runs the very `sandbox.cjs` that Local Docker uses,
with the checks it makes before every command. It runs nothing else.

One thing differs. The script writes its journal where a label on the copy says. A copy in a machine has no
such label, and only then does the script go by its environment, which the door sets. With the label there the
environment counts for nothing, because in Local Docker the agent sets it. The agents see the journal and
cannot write it.

## The gate

A program in a container beside the machine, in reach of the Internet. The machine reaches it through a socket
in a volume, and nothing else of it.

- It answers `POST /v1/messages` and its token count. Any other path, a tunnel or a full address gets `403`.
- **It drops whatever says who is asking**, and puts the user's API key there. A key stolen or brought along
  is of no use for sending things to somebody else's account.
- **It refuses a message that has Anthropic fetch something**: a tool that runs on their side (web search, web
  fetch, code execution), another MCP server, a picture or a document by address. Each would carry data
  anywhere without a network in here. The list is of what may pass, so a new tool is refused until it is added.
- The key goes in by its input, into memory. No command line and no `docker inspect` shows it.
- It writes down that a message went or was refused, and its size. Never what was in it.

What it cannot do is read the messages for sense. **The code goes to Claude**, as in any session.

## The results

BFAST fetches them every two seconds, the journal and Claude Code's record of the session included. The
machine cannot send any. Nothing that comes out is believed:

- a name is taken only if it is a plain path under the run's folder, and never one of BFAST's own files:
  `audit.json` decides what a run is
- no link is followed, on either side
- a piece nobody asked for is dropped, and so is an answer longer than it may be
- findings are drawn only after [the skill's validators](full-audit.md#results-are-checked-before-they-are-shown)
  passed them, which run here

**What an audit is for comes first**, since an agent can leave anything in its folder:

1. the findings, the ledger and the reports;
2. the journal, with the attacks;
3. `run-metadata.json`, which says that the audit is over, and so never comes before what it is about;
4. Claude Code's record of the session, and whatever else there is, the smallest first.

About 16 MB come out in one look. Only a log goes on where it was. Any other file is fetched whole, so a bigger one
has a look to itself, and one over 32 MB stays in the machine. So does what would take a run over 512 MB, where the
last 128 are kept for the first three of the list. The audit's log says how many files stayed.

**One look at a time.** Two would both write down the same piece of a log, and the last one, when an audit ends,
has to see what the one before it did.

Fetched files land where Local Docker's agent would have written them, and the screens are the same. When the
machine cannot be read five times in a row, the running screen says so and why, and BFAST keeps trying.
[Ending an audit](full-audit.md#when-ending-fails) fetches everything there is before the machine goes.

## Reaching it

BFAST opens a local socket that leads through `docker exec` to the Docker in the machine, and gives it to
everything that says `docker`. It lies in a folder only this user can open, and closes with the audit. No port
is opened, here or on any network. After a window was closed the next one opens its own.

## How BFAST knows

`isolationVerdict` in `src/audit/vm/isolatedVm.ts` compares three answers to the same probes: every address of
this machine, the Internet, a name lookup, the cloud's metadata address.

| Asked from | When | Must be |
|---|---|---|
| an ordinary container here | before | **open**, or failing later would prove nothing |
| the machine, on its own network | while the stack may download | closed for every address of this machine |
| the machine, on its own network | after the network was taken away | closed for all of them |

The name in the last one was never looked up before. The first version asked for the same name twice, and the
machine answered from memory with no network at all: it looked like a leak and was none.

Beside that BFAST reads what Docker says of the container around it: running, on no network, no added right,
no port, nothing of this machine mounted. It asks again after the agents are in, and before every roll-back.

## What stays open

- **The code goes to Claude.** That is what an audit is.
- **While the stack is built, the machine has the Internet.** A malicious package can act then and call home
  with the code it was built with. It cannot reach this machine or its network, and the agents are not there yet.
- **A defect in KVM or QEMU** would lead to the container around it: no network, no right, no file of the user's.
  It shares this machine's kernel, so it takes a second defect to get further.
- **Whoever takes the machine over can lie** about what they found. The findings are theirs to write in any
  case, and [the replay](#rolling-back) starts from before they came.
- **Only Linux on Intel or AMD**, and only Claude Code, whatever Implement hands over to.

## What was checked

With the code, on 26 December 2026, on stacks of one and two services with a planted defect:

- **Getting out**, from the agents' container, from the app's as root, and from the machine as root with every
  privilege. All 13 addresses of this machine, another container, the gate's own container, the Internet, three name servers
  and a lookup: none answered. The same probes from an ordinary container got through, and a listener on this machine
  counted that container's connections and no others. Of the 65 535 ports the machine meets around it, two are open:
  its own SSH and the gate.
- **Misusing the gate**: 12 kinds of request that are no plain message were refused, and a message with a stolen
  key arrived with the user's.
- **Secrets**: neither the key nor a git-ignored `.env` was found in the machine, by root, in any file or
  process.
- **A whole audit** through BFAST's own flow: Claude Code itself, against a stand-in for its API that played a script.
  It attacked through the door, its files came out and passed the validators, BFAST rolled the machine back and
  reproduced the finding, and **Reproduce** answered *No longer shows* once the defect was fixed. Docker's containers,
  networks, volumes and images were the same before and after, but for the disk.
- **The limit**, with Claude Code itself and a limit of two: the third agent was refused with the reason, `claude` as a
  command and the `Workflow` tool were too, the managed settings could not be written, and once the gate was removed
  nothing reached Claude any more.
- **A window that is lost** after **Prepare**: a second one took the audit over, machine and terminal included. Then the
  machine was stopped by hand, and the running screen said so.
- **Times**, on that server: the disk four minutes, once; from **Prepare** to *Press Enter* 70 seconds; a roll-back four.

**Hardly tried**: an audit with the real API. The first one was under way when this was written, and got its answers
through the gate. **Not tried**: many agents over hours; a stack as
large as the machine's memory; another Linux, or a machine that is not virtual itself. In a VS Code window only
the setup screen was clicked through in this mode, up to the key it asks for. A Local Docker audit was, from
there to its results.
