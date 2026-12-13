# The settings version

`.vscode/bfast.json` carries a `version`: which shape of BFAST **workspace** the file belongs to.
It is not the extension's version. It moves only when a release has to change something in the
workspace itself, and the release says what.

| `version` in the file | Means |
|---|---|
| absent | `0.1.0` — every file written before the field existed |
| `0.1.x` | set up before the design styles shipped |
| `0.2.0` | current (`SETTINGS_VERSION`) |
| newer than `0.2.0` | written by a newer BFAST — read as is, never upgraded, never written down |

[`settingsVersion.ts`](../src/settings/settingsVersion.ts) is the Node-free half: the constants,
the comparison, and `WORKSPACE_UPGRADES`, the table of what each version needs.
[`workspaceUpgrade.ts`](../src/ai/workspaceUpgrade.ts) runs it.

## Who writes it

The **host**, never the settings form:

- A **new** `bfast.json` (the first Save) is written at `SETTINGS_VERSION`.
- An **existing** file keeps the version it has when the form saves it. The form's copy of the
  field is ignored, so a stale tab cannot write a version down.
- The MCP `settings` tools spread the current settings, so they keep it too.
- An **upgrade** writes the new version, and nothing else writes it.

Reading is forgiving like every other field: anything that is not `major.minor.patch` is dropped,
which reads as `0.1.0`. That is safe because every upgrade step only adds what is missing.

## Upgrading

`aiModule`'s `onSettingsApplied` runs `upgradeWorkspace` on every settings read: at activation,
on a save, and on Refresh. One run at a time. The upgrade's own write fires the next read, which
finds nothing left to do.

1. Re-read the file. No file, or a version that is current or newer: stop.
2. Run each step of every upgrade newer than the file's version, in order.
3. Write the new version **last**. A step that throws leaves the old version, so the next read
   tries again.
4. Always say so, because `bfast.json` is a committed file and a change nobody announced turns
   up in `git status` unexplained:
   - something was added: the version, the count, and that both are to be committed, with
     **Open Agents** and **Open Settings File**;
   - nothing was (every role already covered, or no built-in role left): that only the version
     moved, with **Open Settings File**.

### 0.1.x → 0.2.0: `design-skills`

`.bfast/agents/` is seeded only when it has **never existed** (`AgentStore.list`). So a workspace
set up before the design styles shipped has roles with no `design-*` skills. Runs still worked,
through `designSkill`'s fallback to the shipped skill. What was missing was the files: no skill to
open and change per role, and a Design tab in Settings that listed no role for any style.

The step copies the shipped design skills into every **built-in role the workspace still has**
that should hold them: the roles whose shipped `types` include an epic or a story, the seeding
rule. It never:

- brings back a role that was deleted. A missing role is offered by the command below, not by
  the upgrade;
- copies over a folder that is already there, even one whose `SKILL.md` does not parse;
- adds a design skill to a role that already covers that **style** with a skill of its own under
  another name.

## Add missing built-in roles and skills

`bfast.addMissingBuiltIns`, in the palette when a folder is open. It covers the general case the
upgrade does not: anything the extension ships that `.bfast/agents/` lacks.

`missingBuiltIns` in [`agent.ts`](../src/ai/agent.ts) is the pure rule, and
`AgentStore.missingBuiltIns` / `addBuiltIns` are the reads and writes:

- A **shipped role with no file** is missing as a whole: its role file and every skill the
  seeding would give it.
- A **shipped role with a file** is missing a shipped skill when nothing of its own does that
  job:
  - not the same folder;
  - not a skill of the same kind covering one of the same ticket types (`write` and `plan`);
  - for a design skill, not a skill of the same `style`.

  A second skill for the same job would shadow the user's, or be shadowed by it, because every
  lookup takes the first match.
- A role the user wrote is never touched.

The command lists all of it in a multi-select quick pick, grouped by role, with everything ticked.
Unticking is how a user keeps out something they deleted on purpose. Then it copies what is left
from `templates/` and reports added and skipped paths. Nothing is ever overwritten. A target that
exists is skipped and counted.
