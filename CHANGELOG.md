# Changelog

All notable changes to BFAST are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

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
