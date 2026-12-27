# Services — per-service test suites and merged coverage

> Status: **in progress.** Written before the code, like the rest of `docs/tests/`.
> Everything here is implemented except the [MCP tools](#mcp): the settings, assigning a test
> case to a service, the compose bring-up, suite runs and the tests in them, the board's tabs,
> merged coverage and SonarQube.

A repository often holds several services (`services/orders`, `services/billing`, `web/`).
Each has its own unit tests and, often, its own end-to-end tests that need some of the
stack running. BFAST already runs the **project's** end-to-end tests, one ticket test case
at a time (README.md). This adds three levels around that:

| Level | What runs | Tied to tickets? |
|---|---|---|
| Service unit tests | one service's unit suite, in its folder | no — a suite |
| Service e2e tests | one service's e2e suite, after its compose services are up — **or** one test case ticket assigned to that service | both |
| Project e2e tests | `tests.command`, once per test case ticket, as today | yes |

The board's Tests tab has a tab per place the tests run in: **Project**, then one per service.

Coverage is **merged into one report for the whole project** from every level's lcov file,
written to disk and handed to SonarQube. The board shows each suite's own figure.

## Settings — `tests.services` and `tests.coverage`

Still in `.vscode/bfast.json`, still the `tests` block (no new row in `SETTINGS_BLOCKS`,
two new fields in `parseTestsSettings`), still parse-forgiving / validate-strict / omitted
when empty.

```jsonc
"tests": {
  "command": "pnpm e2e --grep {{id}}",          // project e2e, per test case — unchanged
  "coverage": "coverage/e2e/lcov.info",         // NEW — project e2e lcov, relative to `cwd`
  "services": [                                  // NEW
    {
      "id": "orders",                            // [a-z0-9-], unique — the folder results go in
      "name": "Orders",                          // shown on the board; defaults to the id
      "folder": "services/orders",               // workspace-relative; every command runs here
      "unit": {
        "command": "npm test -- --coverage",
        "coverage": "coverage/lcov.info",        // relative to `folder`
        "report": "test-results/unit.xml"        // JUnit XML: what lists its tests on the board
      },
      "e2e": {
        "command": "npm run e2e",                // the whole suite
        "testCommand": "npm run e2e -- --grep {{id}}",  // one test case ticket; {{id}} {{key}} {{folder}}
        "coverage": "coverage/e2e/lcov.info",
        "report": "test-results/e2e.xml",
        "compose": ["orders", "postgres"]        // compose services brought up first
      }
    }
  ]
}
```

| Field | Rules |
|---|---|
| `services[].id` | required, `^[a-z0-9][a-z0-9-]*$`, ≤ 40, unique. A row without one is dropped on read and refused on save. It names a results folder, so the names Windows reserves (`con`, `prn`, `aux`, `nul`, `com1`–`com9`, `lpt1`–`lpt9`) are refused on save too (`reservedServiceIdError`) — but **kept** on read, since dropping the row would lose the service at the next save; such a service's suites refuse to start. `suggestServiceId` proposes `aux-service` for a folder called `aux`. |
| `services[].name` | optional free text. |
| `services[].folder` | required, workspace-relative, the `cwd` rules (no absolute path, no `..`). May not be or sit inside the tracker. |
| `unit` / `e2e` | each optional; a service with neither is allowed (it can still own test cases once `e2e.testCommand` is set). |
| `*.command`, `e2e.testCommand` | shell lines run like `tests.command` (`shellCommand`, idle timeout `tests.idleTimeout`). A suite `command` takes **no** placeholders; `testCommand` takes `{{id}}`/`{{key}}`/`{{folder}}`. Unknown tokens — any token, in a suite command — are a form hint, never an error. |
| `*.coverage`, `tests.coverage` | optional, relative to the command's working directory, may not escape the workspace. Must be **lcov** (`SF:` / `DA:` / `BRDA:` / `end_of_record`). |
| `*.report` | optional, relative to the service's folder, the `*.coverage` path rules. One **JUnit XML** file — see [The tests of a suite](#the-tests-of-a-suite). `tests` has none: the project's command runs one test case at a time. |
| `tests.coverageProperty` | optional, default `sonar.javascript.lcov.reportPaths`: the analysis property a scan sends the merged report under — see [SonarQube](#sonarqube). One property name, and never one `scan.properties` would refuse (`isReservedProperty`). |
| `e2e.compose` | optional list of service names from the environments compose chain (`environmentComposeFiles`). Unknown names are a form warning, not a refusal — the compose file may be edited later. |

The form's **Tests** tab gains a **Services** section (`ServicesSection.tsx`): one card per
service, **Add service…**, **Remove**, a folder picker (`pickServiceFolder` →
`serviceFolderPicked`, the `pickTrackerFolder` shape, refusing a folder outside the workspace;
a blank id and name are proposed from the folder by `suggestServiceId`), collapsible **Unit
tests** / **E2E tests** sections, and a checklist of compose services read from
`docker compose config --services` over the compose chain (`listComposeServices` →
`composeServices`). The message carries the form's **unsaved** environments block, normalised
by the host before any path reaches `docker`, so a compose file typed a moment ago is the one
read. When docker or the file is missing the checklist falls back to a comma-separated field
with the reason and a **Refresh** link; a ticked name the files no longer declare stays ticked
and is flagged. The **Project e2e coverage** field (`tests.coverage`) sits above it.
`testsConfigured` — a project command **or** one service's `e2e.testCommand` — is what the
Run button, the batch guard and the board's "not configured" notice now read.

## Assigning a test case to a service

A test case ticket may carry `service: orders` in its `metadata.yaml` — a new optional
field, the `assignee` path (`KNOWN_KEYS`, `TicketMetadata`, `TicketSummary.service?`).
Set from the sidebar (**Set Service…** on a test case, `bfast.setTestCaseService`, menu group
`2_modify@5`, hidden from the palette) or the test case board's Tests tab (**Run it in … instead** on
another place's tab, `testsSetService` → the same command with the id and the place; a service the
settings no longer declare keeps a tab, which says so). The store's `setService` refuses any ticket that is not a test
case, and the same service again is a non-event. Setting it writes one `changed — service` history entry and bumps `updatedAt`,
like a status change: it changes what the ticket *is*.

When a test case runs (Run Tests from any ticket, or its own board):

| The test case | Runs |
|---|---|
| has no `service` | `tests.command` in `tests.cwd` — exactly as today |
| names a service with `e2e.testCommand` | that line, in the service's `folder`, after its `e2e.compose` services are up |
| names a service with no `e2e.testCommand`, or one not in settings | outcome `error`: "ST-… is assigned to *orders*, which has no e2e testCommand." — never a silent fallback to `tests.command` |

Everything else about a test case run is unchanged: the run is filed under
`<resultsFolder>/<TC id>/<runId>/`, the verdict moves the status, the batch rules hold.

## Bringing compose services up

Before a service's e2e suite or a test case assigned to it, BFAST runs, in the **master
environment** (the workspace folder itself — the tests run there too):

```
docker compose -p <master project> --file … up -d --wait <e2e.compose…>
```

- The master environment must exist (Environments → **Create Master Environment**). BFAST
  never invents a project name, because two names would mean two stacks fighting over the same
  ports. A suite asks **before** it starts (`masterStack.check()`), so the refusal comes at the
  click, with a button that creates one; a batch records it on the service's test cases.
- It goes through the master environment's **own queue** (`EnvironmentStore.runExclusive`), so two
  bring-ups never overlap, whoever asked, and neither meets a Start or a Stop half way. The queue
  is one window's. Meanwhile the master shows as starting and offers neither button. How it went is
  the run's to say: a failed or stopped bring-up leaves the master's status as it was.
- **Stop** reaches it from the first moment: the cancel is handed over before anything is awaited,
  so a press that lands while the master is looked up, or while a Start ahead holds the queue, is
  not lost.
- The networks keep clear of whoever is connected to the machine, as with Start:
  [Which addresses the networks get](../environments/docker-compose.md#which-addresses-the-networks-get).
- `--wait` makes "up" mean healthy where the compose file has health checks; the idle
  watchdog still guards the wait.
- The services are **left running** afterwards: the next run reuses them, and Stop on the
  master environment is the way down.
- Every test command — service or project — now receives the master environment's
  `stackEnvironment` (its port variables, `BFAST_PROJECT_NAME`) when the master exists,
  so a test can find `ORDERS_PORT` without hard-coding it. A command that ignores them
  is unaffected.
- One bring-up per batch, not per test case: a batch of twelve orders test cases runs
  `up` once. It happens before the fan-out, in `runTests`; a suite's happens before it takes a
  slot. An image build can take minutes and holds back nothing else. `serviceStack.ts` is the
  part the two share, so both refuse in the same words.
- `environments/masterStack.ts` is the glue (`vscode`-free): `stackEnvironment()`, `check()` and
  `composeUp(services, run)` over the environment store's `find` and `runExclusive`, handed to the
  tests module as `environments` in `extension.ts`. A provider other than docker-compose refuses in
  words (`MasterStackError`).

## Running and where results go

A suite (unit, e2e) is started from a service's tab on any board but a test case's, or with **BFAST: Run
Service Tests…** (`bfast.runServiceTests`) in the Command Palette, which lists every service and
suite that has a command — a suite belongs to no ticket, so it must not need a board.

`testing/serviceSuites.ts` is the runner: a Map, a listener Set and no `vscode`, the
`testBatches.ts` shape, and deliberately **not** that factory. A batch's root is a ticket and its
events carry ticket summaries; a suite has neither. They share what matters — the window-wide
`tests.concurrency` limiter, `commandRun.ts` (the shell, the tree-kill, the idle timeout, the
output tail) and the **BFAST Tests** channel. One suite of one service runs once at a time; its
other suite, and every other service's, may run beside it when the limiter allows.

```
<resultsFolder>/
  TC-1.2.1.1/<runId>/…                 test case runs — unchanged (+ coverage.lcov, coverage.json)
  services/<id>/unit/<runId>/          run.json  output.log  coverage.lcov  coverage.json  tests.json
  services/<id>/e2e/<runId>/           run.json  output.log  coverage.lcov  coverage.json  tests.json
  coverage/lcov.info                   the merged report  (rewritten after every run)
  coverage/summary.json                totals, each group's and each file's figures
  coverage/.gitignore                  `*` — both are rebuilt, and would conflict on every merge
```

| Outcome | Recorded on disk | Shown |
|---|---|---|
| exit 0 | `passed` | yes |
| any other exit | `failed` | yes |
| silent for `tests.idleTimeout` | `timeout` | yes |
| Stop | no | "Stopped.", from memory |
| missing folder, compose did not come up, shell did not start | no | the reason, from memory |

What was not recorded stays in memory (`SuiteNotice`) until the suite next starts or the window
reloads, under the last recorded run on its row: without it, a suite whose stack failed to come up would go on
reading "passed 2h ago". A suite changes **no ticket** — no status, no history — the rule that
keeps Scan's results out of `done`/`blocked`; its runner is never handed a ticket store.

A suite holds its place from the press, before it asks whether there is a Master environment, so two
presses cannot both pass. It counts as **running** only from its first event: a start that is refused has
none, and a board that had read it as running would show **Stop** for good.

**Stop** works at every step: in the master's queue, during the bring-up, while waiting for a slot
(`acquire` takes an `AbortSignal`, so a stopped batch or suite ends at once instead of when some
other run frees the slot) and while the command runs.

## The tests of a suite

BFAST runs a command and knows how it ended. Which tests were in it is the tool's to say, and the
format nearly every tool can write is JUnit XML, so `unit.report` and `e2e.report` name such a file.
`testing/suiteTestsFile.ts` takes it after the run, inside the slot, under the rules a coverage file
has (`writtenFile.ts` is the part they share): written by this run, not through a symbolic link, at
most 20 MB. It is read whatever the outcome — a failed run is the one whose list matters — so a missing
one is always a warning on the run, and never its outcome.

`testing/junitReport.ts` reads it, hand-rolled for the reason `yaml.ts` is. It knows `testsuite`,
`testcase`, `failure`, `error` and `skipped`, and skips the rest:

- **A test's file** is the first of these that is there: `file` on the test case or the suite; a path
  in the suite's name (Vitest, Playwright) or the class name; a dotted class name (pytest, Surefire);
  the suite's name (gotestsum's package, jest-junit's outer `describe`). Absolute paths are made
  relative to the service's folder, however that folder was reached: both its own path and its real one
  are tried, since a tool reports the resolved one.
- **A class is looked for on disk** (`classSource`): `tests.test_login.TestLogin` is `TestLogin` in
  `tests/test_login.py`, and only the disk can say where the path ends. Python's is looked for under the
  service's folder, Java's and Kotlin's under `src/test/java` and `src/test/kotlin`. What is left of the
  name goes before the test's: *TestLogin > test_ok*. What is no file after that — a Go package, a class
  that was not found, a `describe` — is `noSource`, and the board offers no link to open it.
- **No two tests of a file share a name** (`nameApart`), since the name is what picks a test on the board
  and finds it in an earlier run. One test in two browsers gets the suite's `hostname`, where Playwright
  puts the project: *signs in [firefox]*. Any other repeat — a table of cases with one title — gets a
  number: *adds (2)*.
- **Why it failed** is the `message`, else the first line of the text, at most 1,000 characters.
  gotestsum writes *Failed* as the message of every test, so there it is what the test printed, without
  Go's own `=== RUN` and `--- FAIL` lines (`reasonOf`).
- **Where** is the first stack frame in that text that names the test's own file, else the first mention
  of it: Playwright's first line names the test and its frame the assertion. It looks for the file's
  name, never for anything shaped like a path: a failure may hold one line of a megabyte, and a pattern
  tried from every character of it would stop the extension host.

The run folder gets `tests.json` — `[{ path, noSource?, tests: [{ name, outcome, ms?, message?, line? }] }]` —
and `run.json` the counts as `tests: { total, failed, skipped, failing, passedIds }`. `failing` holds the
first 50 failed tests, file and name; `passedIds` every passed one as five characters (`testId`), left out
past 20,000. They are what lets a list of runs say *2 of 115 failed*, and one test have a history, without
a `tests.json` being read. A test that is in neither has **no verdict** in that run: it was skipped, or was
not written yet, and how its suite did says nothing of it.

`shared/suiteTests.ts` draws the tree: folder → file → test, folders that hold a single thing joined.
A filter or a search opens what it found, the counts always stay of everything, and past 500 rows the
tree says how many are left. A run that failed with every test green — a coverage threshold — reads
*Failed · 115 passed*, never *115 passed*.

What it does not do: read several files (Gradle and Surefire write one per class; merge them in the
command), re-run a single test, or touch a ticket.

## Coverage

A run's coverage file is the one its settings name: `unit.coverage` or `e2e.coverage` in the
service's folder, or `tests.coverage` in `tests.cwd` for a test case with no service. A test case
assigned to a service uses the service's `e2e.coverage`. `testing/coverageFile.ts` takes it, inside
the slot, only when **this run wrote it** — a stale report from yesterday must not count as today's —
and never through a symbolic link. It is parsed in memory, so the cap is 20 MB.

Whether this run wrote it is told by its size and time **before the command and after** (`stampFile`),
not by comparing its time with the run's start, as evidence is: the file has the same name every run,
and in a batch one command starts milliseconds after the last one wrote it.

What is filed is **rewritten**, not copied:

- `coverage.lcov` has every `SF:` path resolved against the folder the command ran in and made
  **workspace-relative** with forward slashes, because two services can both report `src/main.ts`.
  A path outside the workspace — a dependency, a path inside a container — or one that names no
  file is dropped, with one warning that counts them.
- `coverage.json` is the hash of each of those source files, line endings ignored.
- The totals go into `run.json` as `coverage`, so a list of runs needs to parse no report.

Totals are **always counted** from `DA` and `BRDA`; a report's own `LF`/`LH`/`BRF`/`BRH` are never
read. Reading is forgiving — an unknown record type is skipped, a broken line counted — the
`historyFile.ts` posture. `shared/coverage.ts` is the reader and writer, pure and Node-free, so the
board bundles its types.

A missing, old, oversized or unreadable file is a **warning on the run**, never its outcome. A
missing or old one is silent in two cases: a run that did not pass, since many tools write no report
then, and a test case assigned to a service, since the setting describes the suite's file. With
`tests.concurrency` above 1 a line at the start warns that two runs may write one file.

### Merged coverage

`testing/coverageStore.ts` merges one report from each source: every service's unit and e2e suite,
and every test case in the tracker — only those whose coverage file is still set. A source's report
is its latest run **that has one** (within its last 20), so one red run does not take a whole suite
out of the figure. There is no separate report for a project batch: `tests.command` runs once per
test case and rewrites the file each time, so each test case keeps its own.

**Only reports on the same code are added up** (`shared/coverageMerge.ts`). Reports are of different
ages, and once a file is edited its line numbers move: adding last week's hits to today's counts
lines that no longer exist. So, per file, the newest report says which version counts, and another is
used for that file only when its hash is the same. The order they are read in does not matter. What a
group lost this way is `leftOut`, in `summary.json`.

Within one version, line hits (`DA`) and branch hits (`BRDA`) are **summed** and functions joined by
name; a line is covered when any source hit it.

`summary.json` carries the totals, each **group's** own figures (`unit:<service>`, `e2e:<service>`,
`testcases:<service>`, `testcases`), each file's with its hash, and which run each source was read
from. That last list is what makes a look cheap: the same runs mean the same figures, and no report
is read. A look happens after a suite is filed, once at the end of a batch, and when a scan
asks after something may have moved — the settings, or runs that arrived with a `git pull`. That goes
for both things a scan asks, whether anything was measured and the report itself: the merged report is
ignored by git, so runs can be there with none made of them yet. A workspace with no coverage file set
is never scanned for any.

## The board's Tests tab

A row of tabs, one per place: **Project**, then each service, in the settings' order. Every board has
the same ones. With no service there is nothing to choose between, and no row.

```
[✓ Project]  [✗ API  2 failed]  [✓ Web]

Unit   services/api · pnpm test                         ✗ 2 of 115 failed  Today, 09:12   [Run all 115]
┌──────────────────────────────────────┬──────────────────────────────────────────────────────────┐
│ (Failed 2) (All 115)  [Find a test ] │ answers 413 IMAGE_TOO_LARGE for an upload over 2 MB       │
│  All 115 tests                       │ src/app.test.ts                                           │
│  ⌄ ✗ src/               2 failed 115 │ ✗ Failed   Today, 09:12 · 3.0s                            │
│    ⌄ ✗ app.test.ts      1 failed  13 │ Run history  [✗ Today 09:12] [✓ Today 01:11] …            │
│        ✗ answers 413 …          3.0s │ expected 400 to be 413                                    │
│    › ✗ modules/         1 failed  72 │ src/app.test.ts:148                                       │
└──────────────────────────────────────┴──────────────────────────────────────────────────────────┘

E2E    services/api · pnpm e2e -t "{{id}} "     (This story 5 | Whole suite 53)  ✓ 5 passed   [Run 5]
```

| Tab | On an epic, a story or a criterion | On a test case |
|---|---|---|
| **Project** | **E2E**: the test cases with no service, under their stories and criteria | its one test case, and the steps of the run's trace |
| a service | **Unit**: the whole suite. **E2E**: the ticket's test cases assigned to it, or — **Whole suite** — all of it | the same as Project when it runs there; else where it does, and **Run it in API instead** |

- **The box is one component** (`Box`, `Row`, `Strip`, `DetailHead` in `testsParts.tsx`), so a test case
  and a suite cannot come to look different: a tree on the left, the picked row on the right with its run
  history as a strip. Each row and each run in the strip carries the same four marks: passed, failed,
  running, no verdict.
- **A tab's badge** counts failed tests: its unit suite's, plus the larger of its e2e suite's and its red
  test cases', since a test case that failed both ways is one failed test.
- **It opens where the test cases are**: Project when any has no service, else the first one's service.
- **Run** runs one tab's test cases: a batch takes a `TestScope` (`{ service }`, `null` for the project's),
  and `testsRun` carries it. The **Run** beside a picked test case starts a batch of that one. A board has
  one batch at a time, so the other tabs' Run waits for it; suites are apart and can run beside it.
- **A criterion with no test case** belongs to no place and is listed on Project, saying so.
- A large epic — more than 20 test cases on a tab — opens on its stories, and inside those where something
  failed.
- **Failures first.** The picked row, until one is clicked, is the test case that is running, else the
  first that failed, else the first. A suite's tree opens on **Failed** when a test failed. A failed test
  case's board opens on the step that failed (`shownStep`); a passed one on the test case, though its trace
  may hold failed steps, from a `toPass` that was retried or a timeout that was caught.
- **What no run on disk says comes first** (`laneStanding`): a test case that is going, could not run, or
  ran without the run being kept (`TestLane.unrecorded`: a full disk) stands as that says, with the reason
  above the earlier run. While it goes its board lists no steps: those on disk are the run before's. Like a
  suite's notice, it is gone when the window reloads.
- **Why a batch ended early** (`TestsState.aborted`) stays up until the next run starts. It is apart from
  `error`, which the report that follows every batch clears.
- **A test case's steps** are `testSteps(trace)` — the trace's actions without the runner's hooks and
  fixtures, unless one of those failed. The archive is read as the run is shown, by the route **Show trace**
  already has. A step's picture is the last frame before the next step began (`stepFrame`): the recording
  runs a little behind the test. With no trace the test case is a single row, and the list says why.
- While a batch runs, the picked test case shows its output as it comes. A suite's is in the **BFAST
  Tests** channel: output chunks never cross the bridge.
- A suite with no `report` is one row, its output and coverage, and a line saying what to set.
- **Coverage** shows on a suite's *All tests*. Percentages are rounded **down**, so 99.96% reads 99.9% and
  never 100%. The project's merged figure is not on the board; it is SonarQube's, and on disk.
- Links between boards land on the Tests tab (`openTicket` with `tab`, then `showTab` once the other
  board's webview is up).

`shared/testsView.ts` is the pure half — tabs, trees, standings, defaults — and `shared/servicesPanel.ts`
what each message does to the suites; tests hold both. What is picked, opened, filtered and typed is
`TestsView`, kept by the app because the pane unmounts on a tab switch, and not across a reload: a run
folder may not survive a `git pull`. `board/servicesController.ts` is the host half for suites, beside
`testsController.ts` for test cases: a batch concerns some boards, and the suites all of them.

| Message | Direction | Carries, besides the board's ticket id |
|---|---|---|
| `servicesRun`, `servicesCancel` | to the host | the service and the suite — several can run at once |
| `servicesRuns` | both | the service and the suite; the answer, the newest 30 runs and how many there are |
| `servicesOutput`, `servicesTests` | both | the service, the suite and the run; the answer adds the text, or the list of tests |
| `servicesOpenRun` | to the host | a run, and whether to open its log or show its folder |
| `servicesSource` | to the host | a file of the service's folder and a line. Opened only inside the workspace; one that is not where the path says is looked for under the folder, since Playwright reports from its `testDir` |
| `servicesReport` | to the webview | every service with its latest runs, live state and notice. Sent after each `testsReport` answer, to every board but a test case's |
| `servicesProgress` | to the webview | the suite's new state; the last one carries the run or the notice, since a stopped suite writes no file for the watcher to see |
| `servicesError` | to the webview | why a start was refused |

The host checks the service against the settings, the suite against the two there are and the run id
against `isSafeEvidenceSegment`.

## SonarQube

When a scan belongs to no ticket — **Scan Workspace**, or **Run Scan** on the Master environment —
the scanner gets the merged coverage as a **default**, like `sonar.sources`:

```
-v <scan home>/scanner-coverage:/tmp/bfast-coverage:ro
-D<tests.coverageProperty>=/tmp/bfast-coverage/lcov.info
```

It is a copy made for that scan (`coverageStore.reportFor(directory)`), not the merged report
itself. With `scan.cwd` set, the container sees only that folder: the report would be outside it, and
its paths would start at the workspace. The copy holds the files under the analysed folder, with paths
relative to it. A file whose source **changed since it was measured** is left out — its covered lines
may be other lines now — and SonarQube then shows it as not covered, so the scan tab says how many
there are and to run the tests again first.

`scan/scanCoverage.ts` decides, and the scan tab says the answer before the scan runs:

| | Sent |
|---|---|
| `sonar-project.properties` or `scan.properties` names the property | nothing: the project's own reports stand |
| `scannerMode: command` | nothing: BFAST adds no property to your command. Add one yourself |
| a ticket's environment | nothing: the figures were measured on the workspace's code, and a wrong figure is worse than none |
| nothing measured | nothing, and nothing is said |
| otherwise | the copy |

The seam knows nothing of lcov's whereabouts: `ScanProvider.coverageSource?` answers whose reports an
analysis would use, and `ScanRequest.coverage` is the report's text and the property. A tool that omits
the first is never handed the second. Sending coverage for the first time can move a quality gate that
has a coverage condition.

## MCP

**Not built yet.** `list_services`, `run_service_tests { serviceId, kind }` (starts and answers at once, the
`run_tests` rule) and `get_coverage` (the summary) under the `tests` function; `service`
appears on `get_ticket` and is settable through a `set_test_case_service` write tool.

## What it does not do

- Parse a test report in any format but JUnit XML, or coverage in any but lcov. Cobertura and JaCoCo are left for later; a tool
  that only writes those can usually also write lcov.
- Start a ticket environment's stack for a service — e2e runs against the master
  environment, in the workspace, like every other test run.
- Stop the compose services it started.
- Gate anything on coverage: no threshold, no status change.

## Delivery order

1. Settings (`tests.services`, `tests.coverage`), the form's Services section, the `service`
   field on a test case and the run routing — usable on its own.
2. Compose bring-up and the master environment's variables in every test command.
3. Suite runs, their results folder, and the board's service tabs.
4. lcov merge, `summary.json`, each suite's coverage on the board.
5. SonarQube property.
6. The tests of a suite, and the steps of a test case.
7. MCP tools.
