# Changelog

All notable changes to BFAST are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.4.1]

### Changed

- **BFAST is easier to find on the Marketplace.** Its description says what it does, it is listed under the
  AI, Testing and Visualization categories, and it has keywords such as `project management`, `user story` and
  `ai agent`.

## [0.4.0]

🔴 **The security review and the security audit are experimental.** They are still being tested, so consider carefully
before you use them.

### Added

- **Security review of a change (experimental).** Right-click an environment → **Run Security Review**: your
  AI assistant reads the change on that branch as an attacker would and lists what it brings, each
  finding with who attacks, how, what is missing and the fix. It only reads files, and nothing is spent
  before you click **Review**. The ticket's history gets the counts, never the findings, which stay in
  `.bfast/security/` on your machine, outside git. **Review Workspace Changes** does the same for the
  workspace. [How to run one](https://bfast.hanhthong.me/docs/guides/security-review/).
- **Security audit of a repository (experimental).** **Security Audit…** in the Code Quality section makes a
  sealed copy of your stack with Docker, with no Internet and no way to your machine, and hands your
  coding agent the request to attack it. The tab shows every step the agents take while they take it, every
  attack with its script and output, and what was covered. It says when the agent waits for your answer. BFAST then runs each confirmed attack again itself on a fresh copy, and
  waits for a slow service to start there. An audit goes on after a lost remote connection, and its copy never takes the addresses you connect from.
  [How to run one](https://bfast.hanhthong.me/docs/guides/security-audit/).
- **An audit runs in one of two modes, and you choose which.** **Local Docker** is the one described above: your app
  is attacked in a sealed copy, and the agents run on your machine with your permissions. **Isolated VM** puts
  both in a Debian virtual machine that reaches only Claude, for code you do not trust. BFAST makes the machine with KVM
  inside Docker, so it installs nothing and needs no `sudo`; your API key stays outside it; and to run
  an attack again it rolls the machine back to before the agents came. Needs Linux with KVM and an Anthropic API
  key, set with **Set API Key for Isolated VM**, which is used for nothing else. [How the two differ](https://bfast.hanhthong.me/docs/guides/security-audit/#choose-where-it-runs).
- **An audit says so when the agent may not ask you.** Claude Code starts in *auto* mode unless it is told
  otherwise, so in Local Docker it can run a command on your machine without a question. The setup screen names the
  setting that is the reason, and what to do about it.
- **An audit's agent limit is held to.** In an Isolated VM an agent over the limit is refused. In Local Docker, where
  BFAST cannot stop your coding agent, it warns you.
- **An audit can be of any branch**, not only the one that is open. BFAST takes its last commit into a folder
  outside the workspace, and nothing switches in yours.
- **The copy an audit attacks has a row in Environments**, with its containers and their logs, from the moment
  it is made until it is removed.
- **Reproduce** runs a finding's attack again at any time on the code as it is now, with no agent, which is
  how you check a fix. A finding can also be handed to the coding agent with **Fix with**, or made into a
  story with **Create ticket…**. Findings that still need validation have the same buttons, and a severity
  marked as a guess, such as **HIGH IF PROVEN**: the agent is asked to settle first whether they are real.
- **An audit begins with choosing its skill.** There is one for now, the open-source
  [security-audit-skill](https://github.com/cloudflare/security-audit-skill) by Cloudflare, Inc., which reviews
  use too. It ships with BFAST, and every screen names it and links to the version in use.
  Nothing is sent to Cloudflare, and BFAST is not affiliated with them.
- Settings for them: a **Security reviews and audits** section on the **Scan** tab (`audit.cloudflare`), with
  the severity that needs attention, the branch to compare with, and an audit's mode, depth, agent limit and
  sandbox, and the size of its virtual machine.
- **Choose how hard the model thinks.** The AI assistant's settings have an **Effort** level (`ai.effort`),
  from *Low* to *Maximum*, and a board's AI panel and the generate tab have a picker that changes it for
  that tab's runs. Left on *Default*, nothing changes. The ticket's history names the level that ran, when
  Claude Code reports it.
- Documentation: new **Security review** and **Security audit** guides, the new settings and commands, and
  troubleshooting entries for a sealed copy that cannot be made and an audit that does not go on.

### Changed

- The Code Quality section has a second row beside the SonarQube server, **Security**, with
  the last reviews and the audits under it.
- A new environment remembers the branch it was cut from, and a security review compares with that. One made
  before 0.4.0, or on a branch that already existed, does not know it: the review's setup screen says which
  branch it uses instead, and **Compare with** in the settings names another.
- `.bfast/security/` is a new folder for reviews and audits. It lists open defects, so it ignores itself in git, and
  on Linux and macOS other users of the machine cannot open it. BFAST keeps the last 10 reviews of each ticket. It never deletes an audit
  by itself: right-click one → **Delete Audit…**.
- The extension comes with `THIRD_PARTY_NOTICES.txt`: the licenses of the packages, the icons and the audit skill it
  uses directly, which earlier versions left out.
- The guides say what your AI provider may do with the code you send it, and how that depends on your plan.

### Removed

- **Set AI OAuth token.** Anthropic does not let other tools
  [store the sign-in of a Claude plan or pass it on](https://code.claude.com/docs/en/legal-and-compliance), so BFAST
  no longer takes the token of `claude setup-token`, and deletes one it had stored. To go on using your plan, run
  `claude` in a terminal and sign in there: BFAST starts that CLI and never sees the sign-in. The **Claude Agent SDK**
  provider needs an API key now.

### Fixed

- **Starting an environment or SonarQube could cut your remote connection.** On a Linux machine reached over
  SSH, Docker could give the new network a range of addresses with yours in it, and every answer to you then
  went into that network until it was stopped. When somebody connected could be covered, BFAST now chooses
  the range and keeps clear of them. The log says so. The same goes for compose services that a service's
  tests bring up. Networks that exist already are not moved.
  [What it does not cover](https://bfast.hanhthong.me/docs/reference/troubleshooting/#the-remote-connection-drops-when-an-environment-or-sonarqube-starts).

### Known limits

- The sealed copy of an audit was tried on Linux only. On macOS and Windows BFAST still checks the seal
  before the first attack, and makes no sandbox when it cannot.
- The Isolated VM needs a 64-bit Intel or AMD Linux machine with KVM, and works with Claude Code only.
- An audit needs environments set up for Docker Compose. Without Docker the agent only reads the code, and
  nothing can be confirmed.

## [0.3.0]

### Added

- **The Tests tab has a tab for the project and one per service.** **Project** holds the test cases that
  run with your test command. A service's tab holds its **Unit** suite and its **E2E** tests: this
  ticket's test cases, or the whole suite. Every board has the same ones, and each tab shows how many
  tests failed there. Without services in the settings there is one list, as before.
- **Run a service's whole unit or e2e suite** from its tab, or with **BFAST: Run Service Tests…** in the
  Command Palette with no board open. Until now the settings form took these commands and nothing ran
  them. A suite changes no ticket.
- **Every test in a suite is listed**, by folder and file, with the ones that failed first, a search, the
  error, a link to the line, and which earlier runs it failed in. Your test tool has to write a JUnit XML
  report, and the new **Test report** field of the suite (`unit.report`, `e2e.report`) names it:
  [how to set it up](https://bfast.hanhthong.me/docs/guides/run-tests/#list-every-test). A suite without
  one shows its result and output.
- **Run history for everything.** A test case picked on an epic's or a story's board shows all its runs,
  not only the latest, and a suite shows its last 30.
- **A test case's steps** are listed on its own board when the run kept a Playwright trace. A failed run
  opens on the step that failed, with its error and the page at that moment.
- **Run one tab's test cases, or a single one**, from an epic's, a story's or a criterion's board.
- Before an e2e suite, BFAST brings the service's compose services up in the Master environment.
  With no Master environment it says so at once, and the command offers to create one. A suite that
  was stopped or could not start says why, with the last recorded run still shown.
- **Coverage.** BFAST now reads the lcov file a suite or the test command writes, and a suite shows its
  own line and branch figures. Everything is also merged into one report for the project, in the results
  folder. Reports of different ages are added up only where the source has not changed in between.
  Your test tool has to write lcov, which Vitest does not by default:
  [how to set it up](https://bfast.hanhthong.me/docs/guides/run-tests/#see-the-coverage).
- **Scan Workspace sends that coverage to SonarQube**, and the scan tab says beforehand what it
  will send. Nothing is sent when the project already names its own reports, when you scan with your
  own command, or for a ticket's environment. A file edited since its tests ran is left out, and
  SonarQube shows it as not covered until they run again.
- A setting for it: **Coverage property for SonarQube** (`tests.coverageProperty`), for a language
  other than JavaScript or TypeScript whose analyzer reads lcov. The MCP `update_test_settings` tool
  takes it too.
- The settings form warns about a `{{token}}` in a suite command, which takes none.
- Documentation: the new Tests tab, running a service's suite, listing its tests, reading the coverage
  and sending it to SonarQube, with new troubleshooting entries for a suite that times out, lists no
  tests or shows no coverage.
- Documentation: a new **Starter project** page (Getting started), from opening the
  [React and NestJS starter](https://github.com/HanhThong/bfast-react-nestjs-boilerplate) to running its
  tests on every tab. The Quick Quiz example now lists each suite's tests too.

### Changed

- On a test case's board, the **Service** picker is gone: open the service's tab and click **Run it in …
  instead**. A test case's output is shown without opening a block first, and its steps are read from the
  trace as the tab opens.
- Links between a story's and a test case's **Tests** tabs open the other board on its **Tests** tab.
- **A quality gate with a coverage condition may give another verdict** on the first workspace scan
  that carries coverage.
- **Project e2e coverage** (`tests.coverage`) was saved and never read. It is now read after each
  test case with no service, and a passed run that wrote no such file carries a warning. Clear the
  field if your test command writes no lcov.
- The results folder has two new folders: `services/`, with the suites' runs, and `coverage/`, with
  the merged report, which ignores itself in git. A run that wrote coverage also holds
  `coverage.lcov` and `coverage.json`, and one with a test report `tests.json`.
- Suites and test cases share **Tests at once**. At its default of 1, a long e2e suite holds back
  other test runs until it ends.
- While a test run brings compose services up, the Master environment shows as starting, and its
  Start and Stop are not offered.
- A service id can no longer be a name Windows reserves, such as `aux` or `con`, because it now
  names a results folder. A settings file that has one still opens, with the error on the form.

### Fixed

- **Stop** turned blue while the mouse was over it.
- Stop was lost when pressed while a test run was about to bring compose services up, and
  `docker compose up` ran to its end.
- Two test runs could bring compose services up at the same time, or in the middle of a Start or
  Stop of the Master environment. They now wait for each other.
- A stopped test run that was waiting for another one did not end until that one finished. It now
  ends at once.

## [0.2.1]

### Fixed

- MCP server: clients such as Claude Code could not connect on Windows machines running Norton
  or Avast, and failed with `InvalidHTTPResponse`. The antivirus rewrites answers from local MCP
  servers and breaks those sent with a `Content-Length`; BFAST now sends every answer chunked,
  which it leaves alone.

## [0.2.0]

### Added

- **UI Design**, a fourth design style for epics and stories. Instead of a diagram, the AI
  assistant draws a **web page you can click through** on the board, previewed at Desktop,
  Tablet and Phone widths. A run lands as a **draft** under `.bfast/ui-drafts/` (ignored by
  git); **Request changes…** continues the same conversation, and **Approve & save to ticket**
  writes the page into the ticket as `UI-<n>-<Title>.html`, beside a `.mdx` design log of what
  was asked for. **Open in browser** and **Open HTML** take the page outside the board.
- Before it draws, the assistant is pointed at the project's **earlier approved pages**, the
  ticket's other design documents, the **source of the ticket's environment**, and a
  **screenshot** of the running app taken with the workspace's own Playwright. A new page
  starts from the project's design conversation, so screens keep one look.
- The preview is sandboxed: a page cannot reach the network, VS Code or the board.
- A workspace can add page styles of its own with `output: html` in a design skill.
- **Implement** and the MCP `get_design` tool name the approved page, so a coding agent builds
  from the screen you approved.
- **BFAST: Add missing built-in roles and skills** lists the roles and skills shipped since a
  workspace was set up and copies the ones you keep ticked. It never overwrites a file.
- `.vscode/bfast.json` now has a `version`. A workspace at `0.1.x` (or with none) is upgraded to
  `0.2.0` when it opens: BFAST adds the design skills its built-in roles were missing and says
  so. Nothing else in the file changes.
- Documentation: a new **UI design** guide, with screenshots from the Quick Quiz example
  project, which now has an approved UI design on every story that adds a screen.

### Changed

- A design run's prompt says its answer is the design, no longer the ticket's description.
- A failed design run that continued the project's design conversation forgets it only when
  the conversation no longer exists; any other failure keeps it.

### Fixed

- A failed AI run on a design tab now shows its error. It used to go back to **Generate**
  without a word, which read as the button doing nothing.
- Renaming a design document onto a name another file already has is refused before anything
  moves, instead of leaving the document and its page apart.
- A container's log tab no longer shows terminal colour codes such as `[32m` in its text.
- A scan's summary line and a ticket's history comments show `**OK**` in bold instead of
  printing the asterisks.
- Implement prompts name design styles by their real label — *UI Design*,
  *Entity-Relationship Diagram* — instead of *Ui Design* or *Erd*.
- In the settings form, a long skill description no longer pushes the row's button onto a
  line of its own.
- A skill's label keeps initialisms in capitals: *Design UI design*, no longer *Design ui design*.
- Documentation: every screenshot in the README and the web docs now comes from the Quick
  Quiz example project.

## [0.1.2]

### Added

- Documentation: a new **Example project** page (Getting started) introduces
  [Quick Quiz](https://github.com/HanhThong/bfast-demo-quiz), a small app with every BFAST
  feature already set up. It has screenshots of the app and explains how each part is wired
  to BFAST: the tickets and design documents, a custom agent, the compose stack and its port
  variables, Playwright and API tests with their videos and traces, the SonarQube scan,
  Implement and the MCP server. The last section shows how to clone the project and try it.
- MCP server: four new tools for editing tickets. `update_ticket_description` replaces a
  ticket's description (with `baseUpdatedAt` to refuse overwriting a change made since),
  `set_ticket_assignee` sets or clears the assignee, and `change_ticket_type` turns an epic
  into a story or back — all three in the **Create and edit tickets** function (`write`).
  `delete_ticket` deletes a ticket and its subtree, in a new **Delete tickets** function
  (`delete`) that is off by default and never implied by `write`.

### Fixed

- The Environments section no longer shows its loading bar every ten seconds. Its
  background check now reads Docker quietly and repaints only when something changed,
  never runs twice at once (a slow Docker, such as one waking up after a while idle, used to
  keep the bar on screen), and pauses while the VS Code window is in the background.
- The Code Quality section no longer flashes its loading bar every twenty seconds, for the
  same reason and with the same fix.
- The documentation site's icon now shows in Google search results. The site offered only
  an SVG icon, and `/favicon.ico` answered 404. It now also has PNG icons (48, 96 and 192 px),
  an Apple touch icon and a `favicon.ico`.

## [0.1.1]

### Added

- **Restart Container** in the Environments section: right-click a container row, or press
  its ↻ button, to restart that one container in place (`docker restart`). The environment
  shows `restarting` while it runs, the restart waits for a Start or Stop already running on
  the same environment, and a log tab open on the container keeps following it from the
  moment of the restart.
- Two MCP tools in the `environments` function: `list_containers` lists an environment's
  containers with their state and status, and `restart_container` restarts one of them,
  named by its service or by its name.

### Fixed

- The extension's icon now shows on the Visual Studio Marketplace. The manifest had no
  `icon`, and the Marketplace accepts only a PNG, not the activity bar's SVG.
