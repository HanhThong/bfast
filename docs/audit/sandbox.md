# The sandbox of a Security Audit

> **Status: built, [experimental](README.md).** Tried on Linux with Docker Engine 29.10 and Compose 5.8.
> [What was checked](#what-was-checked) says what was tried with the code and what only with the
> prototype before it.

A [Security Audit](full-audit.md) proves a finding by carrying it out, so the agents need something
to attack. That cannot be your running environment: it has the network, your configuration and your
data. BFAST builds **a second copy of the stack that shares nothing with the first, takes its network
away, and destroys it afterwards**.

This page says how it is built, what it must not harm, and how BFAST knows that it does not. What happens
inside it, and how an attack is carried out again, is [attacks.md](attacks.md).

## What must stay safe

| Must not be harmed | How an audit could | What prevents it |
|---|---|---|
| **Your running environments**: data, images, containers | the copy uses the same named volume or image tag | every name is new ([rule 2](#the-four-rules)) |
| **Files of this machine** | a mount, a symlink, or a volume that is really a folder | nothing of this machine is mounted (rule 1) |
| **Your secrets**: `.env`, tokens, keys | copied in with the source, or passed on from VS Code's environment | ignored files stay behind, Compose runs with an empty environment ([Secrets](#secrets)) |
| **Other services here**: SonarQube, databases, other projects | reached through the network's gateway | the sealed network (rule 3) |
| **The Internet and your LAN** | an attack or stolen data goes out | the same seal, name lookups included |
| **This machine's memory, CPU and disk** | a flood during an attack | limits on every container ([Limits](#limits-on-each-container)) |
| **Docker itself**, which is close to root | the agent, or the app, gets to its socket | no socket inside; the agent has one script instead ([The script](#the-script)) |
| **BFAST's other features** | Environments, Run Tests or Code Quality act on the copy, or it on them | its own names and label; no marker, no port, and [a row](#in-the-sidebar) that offers none of an environment's gestures |

What it does **not** protect is under [What stays open](#what-stays-open). The first entry there, the
agent itself, matters most.

## The four rules

**1. Nothing of this machine is mounted.** The source goes in through a pipe, into two Docker
volumes: `source`, read-only wherever it is mounted, and `run`, which the copied stack may write to. A
bind mount in the compose file becomes a mount of the same path inside one of those. So there is no
folder here that a container could write to, and "no container has a bind mount" is a rule one
command can check.

**2. The copy runs from a new compose file, built from what is allowed.** BFAST does not add an
override to your file. It reads the resolved model, keeps the keys on a list, renames everything that
has a name, and writes a new file. A key that is not on the list stops the sandbox. A list of
forbidden keys would miss whatever Compose adds next, and what BFAST checked is then exactly what
runs.

**3. No attack runs before the network is gone and that has been checked.** The attacker container
does not exist until then.

**4. Everything carries one label, and only the label decides.** `bfast.audit=<id>` is on every
container, volume, network and image. The script acts on nothing without it, and removal deletes
nothing without it.

## Building it

| Step | What happens | If it fails |
|---|---|---|
| **1. Copy** | The Docker engine must be on this machine. Tracked files, and untracked ones git does not ignore, without `.git`, the tracker and `.bfast/`, go into a folder only you can open. Symlinks are copied as links, and one that leads out of the repository is left out. | no sandbox, with the reason |
| **2. Read** | Compose resolves the environment's files [in a container](#who-reads-the-compose-files) that holds the copy, no network and nothing else. | no sandbox, with the reason |
| **3. Check** | The resolved model against [the list](#what-is-kept-dropped-and-refused). Writes the new compose file, with [addresses nobody here uses](#where-its-network-goes) for its network, then fills the two volumes with `docker cp`. | no sandbox, naming the service and the key |
| **4. Start** | `up -d --build --wait`, network on, so installs and migrations can finish. No port is published. The folder from step 1 is deleted. | removed, with the container's log |
| **5. Seal** | Every container is disconnected and the ordinary network removed. A new internal network with an isolated gateway takes its place, **with the same name and addresses**, and every container is connected again at its old address, under its old names. Nothing restarts. The attacker is created on the sealed network. | removed |
| **6. Prove it** | [The seal check](#the-seal-check), then wait until the health checks pass again. | removed |
| **7. Attack** | The agents, through the script only, [on screen as it happens](attacks.md#the-running-screen). | — |
| **8. Remove** | Containers, networks, volumes and images with the label. | said in the tab, with **Remove Sandbox** |

**Why the addresses stay.** nginx, like many proxies, looks a name up once, when it starts. When the copy's
containers got new addresses at the seal, it went on calling the old ones and answered 502 for ever:
every attack then looked as if the app had held. The network's name stays because a container cannot be
restarted when the one it was made with is gone.

### Where its network goes

From step 4 until the seal, the copy's network is a route on this machine, and every answer to an address
in its range goes there. Left to choose, Docker takes the next free range of its pools and avoids only its
own networks and this machine's links. It once took `192.168.64.0/20` while the user was connected over
SSH from `192.168.64.5`: the connection died seconds after the copy was started, and with it the window
that was preparing the audit.

So on Linux BFAST chooses, and names the range in the new compose file. It is 256 addresses that are not:

- a range of another Docker network;
- an address, a route or a name server of this machine;
- **the other end of any connection that is open now**, from `/proc/net/tcp` and `tcp6`, or of the one VS
  Code's server was started over.

It looks in `10.213.0.0/16` first, starting at a place that depends on the audit's id, then in two other
private ranges. An engine with `default-address-pools` of its own is searched there instead: whoever set
them did it to keep Docker out of the rest. With nothing free there is no sandbox, and the tab says why. On
macOS and Windows Docker runs in a machine of its own, where its networks are no routes of yours, and it
chooses as always.

Steps 1 to 3 start nothing of the stack. After any failure the tab asks whether to audit without a sandbox.

**Why the network is on in step 4.** Many stacks install packages at start. What runs then is your
own code at your own commit, doing what it does each time you start an environment, and the copy holds
less than an environment does: no real `.env`.

**Why step 6 waits.** The swap cuts connections that were open. The sample API answered 503 right
after it and 200 about half a minute later, once it had reconnected to its database. An attack started in
between would measure the swap. So the application is asked once before the seal and until it answers after
it: one that answered and now gives nothing, or a 5xx for a minute, stops the sandbox.

### Who reads the compose files

Not this machine. Compose opens whatever a file names: `.env` through a link, an `env_file` of an `include`,
a file to extend, a repository to download. An earlier version read them here and checked each service's
`env_file` first; a `.env` that was a link, and an `include` with an `env_file` of its own, still brought
values of this machine into the copy. A list of such keys is never complete, so Compose now runs in a
container (`docker:29-cli`, no network, no capability, nothing mounted) into which the copy was put. A path
outside the copy leads nowhere there. `env_file` is still checked first, only to name the reason.

BFAST itself opens paths in the copy too, to build images and to make folders. So no link in the copy may
lead out of it: such a link is left out, and the log names it. A tracked folder that has become a link on
disk is not read through either.

## What is kept, dropped and refused

| | Keys |
|---|---|
| **Kept** | `image` `build` `command` `entrypoint` `environment` `working_dir` `user` `depends_on` `healthcheck` `init` `tmpfs` `expose` `hostname` `platform` `read_only` `tty` `stdin_open` `stop_signal` `stop_grace_period` |
| **Rewritten** | `volumes` (rule 1), the image name of a built service, `networks` (one for all), `restart` (`on-failure:3`, so a reboot does not bring the copy back) |
| **Dropped** | `ports` `container_name` `labels` `logging` `deploy` `extra_hosts` `profiles` `pull_policy` and the service's own limits, which BFAST's replace |
| **Refused** | everything else |

Three of these are easy to get wrong:

- **A new project name does not separate two stacks.** A volume with a `name:` and a built service
  with a fixed `image:` stay the same volume and the same tag. Tried with an ordinary second
  project, the copy wrote into the original's volume, its build took over the original's image tag, and
  removing it deleted that tag. A shared package cache is the usual case.
- **A volume can be a folder of this machine**: `driver_opts` with `o: bind`. So can a mount that looks
  local, when the path is a symlink out of the checkout. Every source is resolved first, and any
  `driver_opts` is refused.
- **`logging` can send data out of a sealed network**, since the engine writes the log, not the
  container. It is replaced, never kept.

Among the keys refused: `privileged`, `cap_add`, `devices`, `security_opt`, `sysctls`, `runtime`,
`gpus`, `volumes_from`, `post_start`, `provider` (a program run on this machine), `use_api_socket` (the
Docker socket), host network, PID, IPC, UTS, user or cgroup mode, `secrets`, `configs`, and in a
build `ssh`, `secrets` and `network`. So are a volume or network marked `external`, and any path
outside the checkout. A `build` from a URL is refused too, and so is one whose folder is not in the copy,
because git ignores it or it is a link that leads out.

## Secrets

- **Ignored files stay behind**, so a `.env` that git ignores is not in the copy, nor in the build.
- **A `.env` that is a link out of the repository stays behind too**, even when git does not ignore it.
- **Compose reads your files where none of your variables are**: only the ports and BFAST's own. A compose
  file may pass a variable on by naming it, and VS Code's environment can hold real keys. `up` runs on this
  machine, from the new file, with the path, the home folder and what `docker` needs to find its engine.
- **A stack that needs a `.env`** gets the file named in `audit.cloudflare.sandboxEnvFile`, with dummy values.
  It takes the place of a `.env` in the copy as a new file, never written through a link. One that is itself
  a link out of the repository is refused.
- **A secret that is committed is copied.** Git does not ignore it, and the sandbox cannot tell. The
  setup screen lists files whose names look like one (`.env*`, `*.pem`, `*.key`, `id_*`,
  `credentials*`) before anything is copied.

## The attacker

One container on the sealed network, and the place every check runs unless the prompt says otherwise.

```
--network <sealed>  --user 65534:65534  --read-only
--cap-drop ALL  --security-opt no-new-privileges
--tmpfs /scratch:size=64m,noexec,nosuid,nodev
--memory 512m  --memory-swap 512m  --cpus 1  --pids-limit 128  --log-opt max-size=5m
-v <source volume>:/target:ro
-e TARGET=<the app's address in here>
--label bfast.audit.journal=<where the script writes down what it ran>
```

Its image is Node on Alpine: `sh`, `wget` and Node, and no `curl`. The prompt says so.

**Where an attack starts matters.** The attacker can open the database directly, and a real attacker
usually cannot. The prompt names the entry point, which is the service that publishes the
environment's main port, and says a finding counts only from there unless the threat model puts the
attacker elsewhere.

**The app may refuse an unknown host name.** Vite answered 403 to `http://nginx/` and 200 with
`Host: localhost`, so the prompt gives the header with the address.

## The script

The agent gets one command, whose path is in the prompt, and never needs `docker`:

```
node <extension>/audit/sandbox.cjs <id> attack <finding> --agent <id> < script
                                        run --agent <id> [--for <unit>] -- <command…>
                                        run --agent <id> --in <service> -- <command…>
                                        logs <service> --agent <id>
                                        restart <service> --agent <id>
                                        status
```

`attack` is for the attempt that counts: [a script with an answer](attacks.md#an-attack-is-a-file), kept so
that BFAST can run it again. `run` is for looking around. Both go into
[the journal](attacks.md#what-the-script-writes-down). A script goes in over standard input, so nothing has
to be written first.

- **It trusts no file.** It finds containers by the label. A list of
  names in the run's folder would not do: the agent writes there, and one changed line would point the
  script at your real database.
- **It checks the seal before every command**: only sealed networks, no bind mount, nothing
  privileged. A container that has been connected to another network stops it.
- **`--in` takes a service name of this sandbox** and nothing else. It is for checking one function
  where the project's dependencies already are.
- **It cannot create, mount, publish or connect anything**, and passes no flag on to Docker.
- A command is killed inside the container after 120 seconds, and its output is cut at 200,000
  characters. Below 5 GB of free disk it refuses to run. A refusal exits `64`, which is no answer.
- It ships in the extension, outside the workspace, so the code under audit cannot change it.

## The seal check

A probe that fails proves nothing if it would have failed anyway. So each one runs **twice**: from a
service before the seal, where it must get through, and afterwards from every container, where it must
not.

| Probe | What it stands for |
|---|---|
| a listener BFAST opens on this machine, at the machine's own address and at the gateways | SonarQube, BFAST's MCP server, a database on `0.0.0.0` |
| an address on the Internet, and a name lookup | attacks and data going out |
| the application, from the attacker | the sandbox is usable at all; must get through |

Each of the first two rows needs at least one probe that got through before the seal. When none did, the
result is "could not be checked", never a pass. One address that already failed is no reason to stop, since
afterwards every probe has to fail and no route may be left.
The probes run from a small helper container that joins the network of the one under test, since that one
may hold no tool at all. The copy keeps its addresses, so the gateway tried afterwards is the one that
answered before.

Then the rules that need no probe: no bind mount, no published port, no route out, no IPv6 address, no
Docker socket, and `/target` cannot be written.

`internal: true` alone is **not enough**: a container still reaches services of this machine through
the network's gateway. `com.docker.network.bridge.gateway_mode_ipv4=isolated` closes that. An engine
too old to know the option fails the check, which is the point of having it.

## Limits on each container

| | The stack's services | The attacker |
|---|---|---|
| Memory, no swap | 2 GB each, and together at most half of what Docker has | 512 MB |
| CPU | 2 | 1 |
| Processes | 512 | 128 |
| One file | 2 GB | 64 MB of scratch, in memory |
| Log | 2 × 10 MB | 5 MB |
| Capabilities | `CHOWN` `DAC_OVERRIDE` `FOWNER` `KILL` `SETGID` `SETUID` | none |

`no-new-privileges` is on everywhere. The services get the rules too, because an attack that works
runs its code *there*.

**The disk has no total limit.** Docker offers one only on some file systems. The limits per file and
per log, and the 5 GB floor the script checks, make a full disk unlikely and not impossible.

## Removing it

By label, containers first: `docker rm -fv`, then networks, volumes and images with
`bfast.audit=<id>`. Never by project name, which two stacks can share. The id is a hash of the workspace's
folder and the time of the run. Three things stay on the machine: the images `node:26-alpine`
and `docker:29-cli`, and the build's cache.

The audit can outlive the window, so closing VS Code does not remove the sandbox. When a window
opens, one whose audit has ended, or that is older than 12 hours, is removed. The Code Quality section
shows the ones still up, with **Remove Sandbox**. A workspace has one at a time, a
[replay](attacks.md#the-replay)'s copy included: it is built after the audit's own has stopped, and carries
an id of its own.

After a lost connection two windows can know of one audit. The run names the window that looks after it,
and only that one removes its sandbox: [full-audit.md](full-audit.md#when-the-connection-is-lost).

## What stays open

This is about the **Local Docker** mode. An [Isolated VM](isolated-vm.md) closes the first two.

- **The agent is not in the sandbox.** It runs on this machine with the permissions you give it, and
  it reads code and answers that may try to instruct it. The script limits what it does *through the
  script*. Whoever may run `docker` can do anything here, so:
  - allow the script's command, and refuse `docker` when the agent asks for it;
  - Claude Code's rule `Bash(docker *)` under `deny` helps against habit. Its documentation says such a
    rule is not a security boundary, since `sh -c '…'` gets around it;
  - its Bash sandbox (`sandbox.enabled`, Linux, macOS and WSL2) is stronger. By its documentation
    `docker` fails inside it, so the script has to be named in `sandbox.excludedCommands`. *Not tried
    yet.* BFAST shows the command to allow and does not change your Claude settings.
- **It is a container, not a virtual machine.** It shares this machine's kernel. That is enough for
  your own code and not for code you do not trust, which wants an [Isolated VM](isolated-vm.md).
- **Step 4 has the network.** A package that is already malicious can act then, as it can when you
  start the environment yourself.
- **A build's cache is shared** between all builds on the machine. A Dockerfile with
  `RUN --mount=type=cache` writes to the same cache as your own build, from the same source. No
  attack runs during a build.
- **Only who is connected can be avoided.** Somebody who connects for the first time while the copy starts,
  from the very 256 addresses it was given, gets no answer until the seal.
- **macOS and Windows were not tried**, nor a stack with several networks. The seal check decides
  there too.

A container that restarts after the seal runs its start command without the network and may not come
back; `status` shows it. A stack that needs a real third-party service starts without it, and what
depends on that service stays `needs_validation`.

## Without a sandbox

The audit still runs, from the source alone. **Nothing can then be `confirmed`**: the skill records
each plausible defect as `needs_validation`, with what would settle it. The setup screen says so
before you start. This is the case when Docker is missing or on another machine, the provider is not
`docker-compose`, the stack is refused or does not come up, or you turn the sandbox off.

## What was checked

The attacks here were probes against containers made for the purpose. The sample project is
[bfast-react-nestjs](https://github.com/HanhThong/bfast-react-nestjs-boilerplate): PostgreSQL, a
NestJS API, a Vite client and nginx, with an install step at every start.

**The network**, from a service and from the attacker:

| | Before the seal | After |
|---|---|---|
| this machine, at three addresses | open | no route |
| the Internet, by address | open | no route |
| a name lookup | answered | refused |
| a connection opened before the seal | carrying data | silent; the last data came 0.2 s before the seal was done |
| another project's container | already blocked by Docker | no route |
| cloud metadata address | no answer here | no route |
| the application, from the attacker | — | open |
| into the sandbox, from this machine and from another container | — | blocked |
| after a restart | — | still only on the sealed network |

**The copy:**

| | Result |
|---|---|
| 25 compose files with one dangerous setting each | all refused |
| The sample project through the new file | up and healthy in 22 s, sealed 1 s later, no bind mount |
| Its reduced capabilities and `no-new-privileges` | all four services ran |
| Root in a container with a writable folder of this machine | left a setuid root program there, which is why rule 1 has no exception |

**The limits**, each with a small value: processes refused at the limit, memory killed at the limit,
a file cut at the limit, 30 MB of log kept as 1 MB. Several files under the file limit were *not*
stopped, which is the gap named above.

**The script:** another container's name, a flag in place of a service, a flag before the command and
an unknown run were refused. A command past its time was gone from the container. With a second
network connected by hand, it refused to run.

**Afterwards:** containers, volumes, networks and images on the machine were identical to the list taken
before, with 44 other containers running throughout.

**With the code itself**, on a four-service sample (a one-shot job, a built API, PostgreSQL and nginx):
up, sealed and proved in 20 s; a container restarted after the seal came back and the app still answered;
a container connected to a second network by hand stopped the script; `logs`, `restart` and `status`
worked. Whole audits were run from the tab with a scripted agent, and Docker's four lists were the same
before and after each. Claude Code has since attacked copies of two real projects, in
[three audits](full-audit.md#what-real-audits-took).

**What a repository can make it read**, with real Compose and a file outside the repository: `.env` as a link,
with and without test values; an `include` whose `env_file` is absolute or `../`; an `include` and an
`extends` of a file outside; a service's `env_file`; an `include` from GitHub. None brought a value in, and
the file outside kept its content and its mode.

**The user's own connection.** On 2026-12-24, on a machine reached over SSH from `192.168.64.5`, the copy of a
real project with nine services was ready after 88 seconds at `10.213.231.0/24`. The kernel was asked 897
times meanwhile where an answer to that address goes, and it was the ordinary way each time. The copy's own
route appeared when it was started and was gone at the seal, which is why a cut-off user could connect again
after a minute or two. Docker's lists were the same afterwards.

**Not tried yet:** the script's floor for free disk, the total for memory, a project that needs
`sandboxEnvFile`, and the sample project above through the code rather than the prototype.

## In the sidebar

A copy takes the memory of a second stack, so it is listed where the stacks are, after the environments:

```
Environments
├─ ST-1.2 Sign in with email     Running · :20000
└─ Audit of app-service          Running · under attack
   ├─ api                        Up 3 minutes
   └─ web                        Up 3 minutes (healthy)
```

| Row | When |
|---|---|
| **Preparing…** | from the first moment, before Docker knows of it |
| **Running** · press Enter in the agent · under attack · BFAST runs the attacks again | the audit it belongs to is going, or a replay is |
| **Left over** | its audit has ended and removing it failed |

- **It is a view.** There is no Start, which would open the network it was cut off from, no Stop, no Delete
  and no port to open. A click opens the audit, which is where it is ended. Only a copy that is left over
  offers **Remove Sandbox**.
- A container's row opens its log, and offers no restart: the agents rely on the copy, and have
  `restart` in their own script. The container the attacks start in is not listed, since it is no part of the app.
- An audit without an end counts as going even before its window has taken it over again, so a copy in use is
  never offered for removal.
- The section asks for it on its own timer, and at once when an audit gets to its next stage. In a workspace
  that never made a copy, Docker is not asked.

The rows are `src/environments/auditCopy.ts` and the section's own tree. What they say comes from
`AuditSession.copies()`, handed over in `extension.ts`.

## In the code

`src/audit/sandbox/`: `sourceCopy.ts` (which files, and their digest), `composeCopy.ts` (pure: the
resolved model in, the new file or the refusals out), `sandboxRunner.ts` (the steps, with the process
runner injected) and `sealCheck.ts` (the probes and their verdict). `src/platform/freeSubnet.ts` chooses
the network's addresses, for this and, through `composeNetworks.ts`, for environments and SonarQube. The script the agent calls is
`audit/sandbox.cjs` at the root of the extension: `src/` is not shipped, and it runs on plain Node.
`src/audit/auditSession.ts` decides when one is built and removed.

It builds on `environmentComposeFiles` for the chain of files. It is **not** an environment: it has no
marker and no place in that store's queue, because each of those would offer Start, Stop or Delete on it.

**Done means** these hold, each as a test:

- a compose key nobody has listed is refused, so a new Compose release cannot open a hole;
- each dangerous setting above has a fixture that is refused, by service and key;
- no name in the new file equals a name in the old one;
- every container, volume, network and image in the new file has the label;
- the script refuses a container without the label, and a sandbox that is no longer sealed;
- a seal check whose control probe failed is not a pass;
- the copy's network covers no address in use, whoever is connected included, and with none free nothing starts;
- on real Docker: the list of containers, volumes, networks and images is the same before and after.
