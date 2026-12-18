# Changelog

All notable changes to BFAST are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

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
