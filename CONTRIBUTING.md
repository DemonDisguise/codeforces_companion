# Contributing

Thanks for your interest in Codeforces Companion. Because the app manages users' local files and practice history, changes prioritize safety and predictability.

## Proposing changes

Please open an issue first at [GitHub Issues](https://github.com/DemonDisguise/codeforces_companion/issues) before starting a larger change so we can agree on scope and safety rules.

## Setup

Requires Windows and **Node.js 24 or later** (for built-in `node:sqlite`).

```bash
npm install
```

## Scripts

- `npm run dev` — Start the app in development mode.
- `npm run build` — Run TypeScript checks and build with browser-isolation checks.
- `npm run lint` — Run ESLint across the repository.
- `npm run typecheck` — Run `tsc --noEmit` for both Node and renderer configs.
- `npm test` — Run the Vitest unit and integration test suite.
- `npm run e2e` — Run the Electron persistence end-to-end check.
- `npm run pack` — Build an unpacked Windows app in `dist/win-unpacked/`.
- `npm run dist` — Build the Windows NSIS installer in `dist/`.

## Project layout

- `src/core/` — Pure business logic (scanner, parser, move engine, sessions, reports, analytics). No Electron imports.
- `src/shared/` — Types, validators, rating-folder rules, and browser-safe helpers shared across processes.
- `src/database/` — SQLite connection, migrations, repositories, snapshots, backups, and queries.
- `src/api/` — Read-only throttled Codeforces public API client.
- `src/main/` — Electron main process, IPC handlers, settings, updater, and window hardening.
- `src/preload/` — Narrow `window.companion` IPC bridge.
- `src/renderer/` — React UI, themes, and floating overlay renderer.
- `tests/` — Vitest unit and integration tests.

## Code rules

- **Strict TypeScript:** Keep types strict and modules small.
- **Renderer isolation:** Files in `src/renderer/` may import shared code only from `src/shared/` (never from `src/core/`, `src/database/`, `src/main/`, or Node built-ins).
- **Test safety:** Tests must use temporary directories and fixtures only — never touch a real solutions workspace or `%APPDATA%\codeforces-companion`. Set `COMPANION_USER_DATA` to a temp folder for manual test runs.
- **Never run the installer in tests:** Do not execute `Codeforces-Companion-Setup-*.exe` automatically during tests or scripts.
- **File safety:** Never edit user solution code, never overwrite files, and never move files without explicit confirmation.

## Commit message style

Write short, plain-language commit messages describing the change (for example, `Add Help page and shared keyboard shortcut list`). Do not include internal task codes.
