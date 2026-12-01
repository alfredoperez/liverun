# LiveRun

A TypeScript playground with inline values, in VS Code. LiveRun runs the file as you type
and shows values as ghost text after the line.

Local only. Installed from a VSIX:

```sh
npm install
npm run package
code --install-extension liverun-0.1.0.vsix
```

## What shows a value

- each top-level expression: `words.map((w) => w.length);`
- each `console.log(...)`, anywhere
- a line ending in `//?`: `const total = sum(xs); //?`
- `//? <expr>` reports `<expr>` with `$` bound to the value: `users //? $.map(u => u.name)`
- `/*?*/` before an expression, mid-line: `getUser(/*?*/ id)` reports `id`;
  `/*? $ * 2 */ n` works too

Every value comes with a short one-line summary and a full structured copy (8 levels deep,
about 100 KB per value) for hovers and the side panel.

## Which files run

Off by default.

- `LiveRun: turn on for this file` / `LiveRun: turn off for this file`, remembered per workspace
- `LiveRun: new scratch file`: an untitled TypeScript buffer that runs right away
- `liverun.include`: globs of files that run by themselves, e.g. `["**/katas/*.ts"]`

A `.env` next to the file, then one at the workspace root, is loaded into the run. Variables
already in the environment win.

## Settings

- `liverun.include` (default `[]`): globs of files LiveRun runs on by itself.
- `liverun.debounceMs` (default `400`): wait after the last edit before re-running.
- `liverun.nodePath` (default empty): the node binary to run files with.

## Commands

- `LiveRun: turn on/off`
- `LiveRun: turn on for this file`
- `LiveRun: turn off for this file`
- `LiveRun: new scratch file`
