# Configuration — the `audit.cloudflare` block

[Security reviews and audits](README.md) are configured in `.vscode/bfast.json`, next to the `scan` block.
The file is **committed to git**, so the whole team reviews against the same threshold. Nothing here is a
credential: a review uses what the [AI assistant](../ai/sign-in.md) is signed in with, an audit in Local Docker
the coding agent's own login, and an [Isolated VM](isolated-vm.md#what-it-needs) an API key that VS Code keeps.

Edit it in the settings form (gear icon → **Scan** tab → **Security reviews and audits**, with *Review*,
*Audit*, *Isolated VM* and *Sandbox* inside) or by hand; `effort` and `maxDiffBytes` are set by hand only. It
shares SonarQube's tab because both are the Code Quality section's, and it is a block of its own
because nothing in `scan` applies to it: no server, no project key, no token.

**`audit` says what the settings are for, `cloudflare` whose tool they belong to.** Every field below
sits inside the second. A top-level `cloudflare` would read as settings for a Cloudflare account, in
repositories that often deploy to one.

Reading is forgiving: an out-of-range or malformed value is ignored and the default applies.
Writing is strict: the form refuses to save an invalid block. Every field is optional, only
non-default values are written, and the block is omitted when nothing is left, so a workspace that
never reviews keeps its `bfast.json` byte-identical. An optional block needs no new
[settings version](../settings-version.md).

## Fields

| Field | Type | Default | Rules |
|---|---|---|---|
| `baseRef` | string | *(unset)* | The branch a review compares against when the environment does not say. A git ref name: no whitespace, no leading `-`, no `..`. See [What gets reviewed](review.md#what-gets-reviewed) for the order. |
| `failOn` | `"critical"` \| `"high"` \| `"medium"` \| `"low"` \| `"never"` | `"high"` | The lowest severity that counts as blocking. `never` reports everything and blocks nothing. |
| `minConfidence` | `"high"` \| `"medium"` \| `"low"` | `"medium"` | The lowest confidence that can block. A finding below it is still listed. |
| `secondCheck` | boolean | `false` | Whether a second agent re-reads the blocking findings. Only applies when `failOn` is `medium` or `low`, and is ignored otherwise; see [The second check](review.md#the-second-check). |
| `model` | string | `ai.model` | An alias or id, under the same format rule as `ai.model`. |
| `effort` | `"low"` \| `"medium"` \| `"high"` \| `"xhigh"` \| `"max"` | `ai.effort` | The levels of [docs/ai/effort.md](../ai/effort.md), dropped for a model that takes none. |
| `profile` | `"quick"` \| `"standard"` \| `"deep"` | `"quick"` | **Security Audit**: the depth the setup screen starts on. See [Setup](full-audit.md#setup). |
| `maxAgents` | number | `40` | **Security Audit**: 7–300. The most agents one audit may start. |
| `mode` | `"local-docker"` \| `"isolated-vm"` | `"local-docker"` | **Security Audit**: [where it runs](README.md#two-modes), as the setup screen starts. |
| `vmCpus` | number | `4` | **Isolated VM**: its processors, 1–64. |
| `vmMemory` | number | `8` | **Isolated VM**: its memory in GB, 4–256, for the whole stack and the agents. Taken as it is used. |
| `sandbox` | `"docker"` \| `"none"` | `"docker"` | **Local Docker**: whether a sealed copy of the stack is offered. See [sandbox.md](sandbox.md). An Isolated VM always has one. |
| `sandboxEnvFile` | string | *(unset)* | **Security Audit**: a workspace-relative file of **dummy** values for a stack that needs a `.env`. |
| `maxDiffBytes` | number | `160000` | 20000–1000000. How much diff the packet may hold. Upstream suggests about a third of the model's context, at roughly 3.5 bytes per token. |

```json
{
  "trackerFolder": ".tracker",
  "userName": "Alex",
  "audit": {
    "cloudflare": { "baseRef": "develop", "failOn": "medium", "secondCheck": true }
  }
}
```

### Why there is no model picker on the tab

A board and a generate tab let one person override the model for their own runs. A review does
not, on purpose: its verdict is recorded on the ticket and compared with the last one, and a
verdict that depended on who pressed the button would not be comparable. `audit.cloudflare.model` is the
team's choice. It is separate from `ai.model` because finding a vulnerability and writing a story
want different models, and upstream reports that the share of defects one pass finds changes a lot
with the model.

### What is deliberately not here

- **The agent's tools.** They are fixed, and not configurable for the reason `ALLOWED_TOOLS` is
  not: a setting in a committed file that could add a shell would turn a review into code
  execution chosen by whoever last edited the file.
- **A path to another copy of the skill.** The rules come from the extension. A workspace that
  could point at its own copy could point at one that finds nothing.
- **A wall-clock limit.** `ai.idleTimeout` applies: a run is stopped by silence, never by age.
- **A way to loosen the Isolated VM.** What may leave it is fixed in [the gate](isolated-vm.md#the-gate). A
  setting in a committed file that could add an address would let the audited repository choose it.
- **A number of passes.** Upstream advises against a second reviewer on one change; audit the
  whole repository instead.
- **The scope of an audit.** It is chosen each time, on the setup screen. A scope left in a file
  would quietly make every later audit a partial one.

## The threat model

A threat model is a file **in your repository**, not a setting. It tells the reviewer who can
attack the system, what must always hold, what you want found and what you do not act on. It is
optional, and without it the agent has to assume an attacker.

BFAST looks where the skill looks, first match wins: `THREAT-MODEL.md` at the root,
`docs/threat-model.md`, `docs/security/threat-model.md`, `.security/threat-model.md`, then any
tracked file with a threat model name outside test and dependency folders. The setup screen names
the one it will use.

```md
# Threat model: Quick Quiz
<!-- threat-model-format: 1 -->

## Principals
- P1 Anonymous visitor: anyone on the internet. Controls: every request field. Trusted for: nothing.
- P2 Teacher: signed in. Controls: the quizzes they own. Trusted for: their own quizzes only.

## Wanted
- W1 A teacher reads or changes another teacher's quiz. Where: S1. Why: the product's one promise.

## Not wanted
- N1 A missing rate limit on sign-in. Reason: handled at the proxy. Source: docs/deploy.md.

## Validation
- V1 A finding names the request, who sends it, and the handler it reaches.

## Surfaces
### S1 Quiz API
- paths: `src/api/quizzes/**`
- reached by: P1, P2
- invariants:
  - I1 Every handler checks the quiz's owner before reading it. Enforced: `src/api/guard.ts` `requireOwner`.
```

`Wanted`, `Not wanted` and `Validation` are the entries that change a result, because only the
owners know them. The full format is upstream's
[THREAT-MODEL.md](https://github.com/cloudflare/security-audit-skill/blob/main/skills/security-audit/THREAT-MODEL.md).

Two rules are worth knowing before you write one:

- **It is read from the base of the change.** An edit takes effect once it is on the base branch,
  so a change cannot excuse itself.
- **It is guidance, not a filter.** A `critical` defect, or a `high` one the reviewer is sure of,
  is reported even when `Not wanted` covers it, and the finding names the entry it goes against.

Keep known open defects, secrets and internal host names out of it. It is as public as the
repository.
