# Codeforces Companion

A calm, local-first Windows desktop companion for practicing Codeforces problems in your existing folder structure.

> **Unofficial.** Codeforces Companion is an independent personal project and is not affiliated with, endorsed by, or sponsored by Codeforces. It never submits code and never edits your solution files. All practice data stays on your computer.
>
> License: [MIT](LICENSE).

## Install (Windows x64)

Download `Codeforces-Companion-Setup-<version>.exe` from [GitHub Releases](https://github.com/DemonDisguise/codeforces_companion/releases).

Current installers are **unsigned**. When running the installer on Windows, SmartScreen will usually show a warning ("Windows protected your PC"). To proceed:

1. Click **More info**.
2. Click **Run anyway**.

The installer is per-user (no administrator rights required), lets you choose the install directory, and creates Desktop and Start Menu shortcuts. On uninstall, it asks whether you also want to delete Codeforces Companion app data (`%APPDATA%\codeforces-companion` and `%LOCALAPPDATA%\codeforces-companion-updater`); it never deletes your solutions folder or Documents backups.

## Features

- **Workspace scanner and Import review:** Scans tracked rating folders (`r_800` to `r_3500` in steps of 100) and `todo/`, `attempted/`, `later/` subfolders without editing or moving files. Ignores `edu`, `reports`, `.git`, `node_modules`, and non-matching folder names.
- **Practice sessions and timer:** Queue builder, per-problem and session active timers, 15-second heartbeat with sleep/recovery prompt, empty `id.py` creation when starting a Todo problem with no file, confirmation before any file move, keyboard shortcuts (`S`, `A`, `L`, `K`), and an optional floating timer overlay with a configurable global pause shortcut (default `Ctrl+Alt+P`).
- **Problems library and Review:** Search, filter, add Todo problems by ID, classify/move with exact source and destination confirmation, and reconcile on-disk changes (new, moved, missing, returning files, and conflicts).
- **Optional Codeforces API sync:** Read-only public API sync for the problem catalogue cache, user submissions, and contest rating history. Suggests status updates in Review without editing files automatically.
- **Analytics:** Next-move guidance based on tracked session outcomes, 26-week Monday-start heatmap, streaks, rematches, rating bands, milestones, personal records, and separate contest rating history when linked.
- **Daily Markdown reports:** Generates daily summaries from session activity in `<workspace>\reports\markdown\` (folder name configurable), with an in-app reflection editor.
- **Read-only Git helper:** Inspects repo status, proposes `.gitignore` updates for `**/todo/`, `**/attempted/`, `**/later/`, and your reports folder, and generates a copyable commit message. Never commits or pushes.
- **Backups, snapshots, and updates:** Manual SQLite backups in `Documents\Codeforces Companion Backups`, automatic safety snapshots inside app data, JSON export, integrity checks, and opt-in manual-download updates via GitHub Releases.
- **Offline Help and themes:** Built-in Help page (`F1`), light/dark/system themes, and keyboard-accessible dialogs.

_Screenshots will be added in a future update._

## How it works

You keep your solutions in your own folder organized by rating (`r_800` through `r_3500`). Codeforces Companion tracks statuses, practice sessions, time segments, notes, and cached metadata in a separate SQLite database stored inside `%APPDATA%\codeforces-companion`. Your solution files are never rewritten, and any file move requires explicit confirmation showing both paths first.

## Privacy

Everything stays on your computer. There is no telemetry and no credentials are stored. The only network calls are to the public Codeforces API when you use sync features, and to GitHub Releases when checking for or downloading app updates.

## Build from source

Requires **Node.js 24 or later** on Windows (the database layer and unit tests use Node's built-in `node:sqlite`, including `DatabaseSync` and `backup()`, matching the Node runtime bundled with Electron 44).

```bash
npm install
npm run dev
```

Other useful commands:

```bash
npm run lint
npm run typecheck
npm run build
npm run pack       # Unpacked Windows build in dist/win-unpacked/
npm run dist       # Windows NSIS installer in dist/
```

## Run tests

```bash
npm test
```

For safety, tests and smoke runs always use temporary directories and must never point to your real solutions folder or `%APPDATA%\codeforces-companion`. When launching the app manually for testing, set the `COMPANION_USER_DATA` environment variable to a temporary directory.

## License

[MIT](LICENSE)
