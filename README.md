# LiveRun

A TypeScript playground with inline values, in VS Code. LiveRun runs the file as you type
and shows the value of each top-level expression, each `console.log`, and each `//?` line
as ghost text after the line.

Local only. Installed from a VSIX:

```sh
npm install
npm run package
code --install-extension liverun-0.1.0.vsix
```

## Settings

- `liverun.fileRegex` (default `coding-practice.*\.ts$`): files LiveRun runs on.
- `liverun.debounceMs` (default `400`): wait after the last edit before re-running.
- `liverun.nodePath` (default empty): the node binary to run files with.

## Commands

- `LiveRun: turn on/off`
- `LiveRun: turn on for this file`
