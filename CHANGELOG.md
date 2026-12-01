# Changelog

All notable changes to LiveRun are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [0.2.0] - 2026-12-01

### Added

- Pass/fail dots in the gutter for values that come from a `check()`-style assertion (`✅ …` passes, `❌ <got>  ≠  <want>` fails).
- Full-value hovers: hover a line to see its whole value, pretty-printed.
- Got-vs-want hovers on failing checks, with the first difference marked.
- A side panel beside the editor: one row per line with a value, scroll-synced with the code, objects and arrays as expandable trees, click a row to jump to its line. Setting `liverun.sidePanel`.
- A status bar menu: run now, open the side panel, run mode, turn off for this file.
- Run modes: `auto` (as you type) and `manual` (Run now, Alt+Enter). Setting `liverun.runMode`.
- Node is found on Windows (`where node`) and Linux (`which node`), and in `/usr/local/bin` on macOS.

### Changed

- The status bar shows the state of the last run only (running, ok, N failing, error on line N, stopped after 5 s, off), with no value count.
- Hovers work anywhere on the line, not only at its end.

## [0.1.0] - 2026-12-01

### Added

- Structured values: every value carries a full copy (8 levels deep) for hovers and the panel, next to its one-line summary.
- `$` transforms: `users //? $.map(u => u.name)`.
- Mid-line markers: `getUser(/*?*/ id)`.
- `.env` loading from the file's folder, then the workspace root.
- **LiveRun: turn on for this file**, **LiveRun: turn off for this file** and **LiveRun: new scratch file**.
- Setting `liverun.include`: globs of files that run by themselves.

### Changed

- Renamed from livets to LiveRun. Settings and commands moved to `liverun.*`.
- Off by default: a file runs only when turned on, matched by `liverun.include`, or a scratch file.

## [0.0.2] - 2026-11-08

### Added

- Runs the active TypeScript file as you type, with your local Node, and shows each top-level expression, `console.log` and `//?` line as ghost text after the line.
- Loop lines show their last value and a hit count; runtime errors show in red on their line.
- Stale values dim while a run is in flight; a run longer than 5 seconds is stopped.

## [0.0.1] - 2026-10-28

### Added

- First scaffold: status bar item and an on/off command.
