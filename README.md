# livets

Live inline values for TypeScript katas in VS Code. A small replacement for Quokka's
auto-start in `coding-practice`: the value of each top-level expression, each
`console.log`, and each `//?` line, as ghost text that updates while you type.

Local only. Installed from a VSIX:

```sh
npm install
npm run package
code --install-extension livets-0.0.1.vsix
```

## Settings

- `livets.fileRegex` (default `coding-practice.*\.ts$`): files livets runs on.
- `livets.debounceMs` (default `400`): wait after the last edit before re-running.

## Commands

- `livets: turn on/off`
- `livets: turn on for this file`

## Status

- L2 scaffold: status bar item, commands, settings.
- L3 probe transform: `src/instrument.ts`, tested with vitest.
- Runner and decorations: not yet.
