<div align="center">

<img src="build/icon.png" alt="Codeforces Companion icon" width="120" height="120">

# Codeforces Companion

**A calm, local-first Windows app that keeps your Codeforces practice consistent.**
It works on top of the solutions folder you already have. Nothing is uploaded, nothing is rewritten.

[![Latest release](https://img.shields.io/github/v/release/DemonDisguise/codeforces_companion?label=release&color=0F3D3E)](https://github.com/DemonDisguise/codeforces_companion/releases/latest)
[![License: MIT](https://img.shields.io/github/license/DemonDisguise/codeforces_companion?color=E9B44C)](LICENSE)
![Platform: Windows 10/11](https://img.shields.io/badge/platform-Windows%2010%2F11%20x64-0F3D3E)

[Download](https://github.com/DemonDisguise/codeforces_companion/releases/latest) ·
[Quick start](#quick-start) ·
[Features](#features) ·
[Build from source](#build-from-source) ·
[Contributing](CONTRIBUTING.md)

</div>

> **Unofficial.** Codeforces Companion is an independent personal project. It is not affiliated with, endorsed by, or sponsored by Codeforces, and "Codeforces" belongs to its owners. The app never submits code to Codeforces and never edits your solution files.

## Why this exists

When you are learning competitive programming, the hard part is not solving one problem. It is staying consistent and not forgetting the ones you left unfinished. Codeforces Companion keeps a timer and a history of every problem you touch, reminds you what you left half done, and shows your progress, while your solutions stay exactly where you keep them.

## Highlights

- **Works with your folders.** Point it at your `r_800`, `r_900` ... `r_3500` solutions folder. It reads, it does not restructure.
- **Practice sessions with a timer.** Pick a queue, work in your editor, mark each problem Solved, Attempted, Later or Skip. An optional floating timer stays on top while you code.
- **Never forgets an unfinished problem.** "Pick up where you left off" and the Review screen keep attempted problems in front of you.
- **Analytics that tell you what to do next.** A next-move suggestion, a 26-week streak calendar, rematches won, rating bands, milestones and personal records.
- **Safe by design.** Every file move needs your confirmation, data is backed up, and nothing is ever deleted automatically.
- **Private.** No account, no telemetry, everything stays on your computer. Updates install from inside the app.

## Install

1. Open the [latest release](https://github.com/DemonDisguise/codeforces_companion/releases/latest) and download **`Codeforces-Companion-Setup-<version>.exe`**. You can ignore the other files; they are used by the in-app updater.
2. Run it. The installer is **not code-signed yet**, so Windows SmartScreen shows "Windows protected your PC". Click **More info**, then **Run anyway**.
3. Choose the install folder, finish, and start the app from the Desktop or Start Menu shortcut.

It installs per user (no administrator rights), and later versions install from **Settings > Updates** inside the app. On uninstall you are asked whether to also delete the app's own data. Your solutions folder and your backups in Documents are never deleted.

**Requirements:** Windows 10 or 11, 64-bit.

## Quick start

1. **Choose your workspace**, the folder that contains your `r_800`, `r_900` ... folders. The app shows which folders it will track and which it ignores.
2. **Review the import.** Existing files are suggested a status (Solved, Attempted, Later, Todo) and nothing is assumed. You confirm.
3. **Start a practice session** from the Practice screen. The timer runs only while you work.
4. **Mark outcomes** with the buttons or with `S`, `A`, `L`, `K`. Moving a file between folders always asks first.
5. **Check Analytics and Reports** to see streaks, progress and the daily Markdown report.

Press **F1** at any time for the built-in help.

## Your folders

```text
codeforces/                  your solutions folder (the "workspace")
├── r_800/
│   ├── 4a.py                solved solutions live at the rating folder root
│   ├── todo/                problems you plan to do
│   ├── attempted/           problems you tried but did not solve
│   └── later/               problems you parked on purpose
├── r_900/ ...
├── r_3500/
├── edu/                     ignored by the app
└── reports/                 daily reports written by the app
```

Only folders named `r_800` to `r_3500` in steps of 100 are tracked. Any other `r_...` folder is ignored, with a small note on the Dashboard. The app keeps its own database separately in `%APPDATA%\codeforces-companion`, so your solutions folder stays clean.

## Features

**Practice**
- Queue builder, a timer per problem and per session, and recovery if your computer sleeps or the app is closed mid-session.
- Starting a Todo problem with no file creates an empty `<id>.py` for you, never overwriting anything.
- Optional floating timer overlay with a configurable global pause shortcut (`Ctrl+Alt+P` by default).

**Organising**
- Problems library with search and filters, adding problems by ID (checked against the Codeforces problem list, with an "Add anyway" option).
- Review screen that reconciles changes on disk: new, moved, missing and returning files, each with a clear explanation before anything changes.

**Progress**
- Analytics: next-move suggestion, 26-week Monday-start heatmap, current and best streak, rematches won, rating bands, milestones, personal records, and where to focus.
- Optional read-only sync with the public Codeforces API: problem catalogue, your submissions and your contest rating history.
- Daily Markdown reports in `<workspace>\reports\markdown\`, with a reflection editor in the app.
- Optional daily reminder (Settings > Reminders) that shows a Windows notification while the app is open or minimized.

**Git helper (read only)**
- Shows repository status, suggests `.gitignore` lines for `todo/`, `attempted/`, `later/` and reports, and builds a copyable commit message for your day. It never commits or pushes for you.

**Data and comfort**
- Manual backups to `Documents\Codeforces Companion Backups`, automatic safety snapshots, integrity check, JSON export and restore.
- In-app updates from GitHub Releases, light, dark and system themes, keyboard-accessible dialogs and an offline Help page.

## Keyboard shortcuts

| Key | What it does |
|---|---|
| `F1` | Open Help |
| `S` / `A` / `L` / `K` | Mark the current problem Solved / Attempted / Later / Skip (when focus is in the app) |
| `Ctrl+Alt+P` | Pause or resume the timer from anywhere (default, configurable in Settings) |
| `Esc` | Close a dialog |
| `Tab` / `Shift+Tab` | Move between controls |

## Safety and privacy

- Your solution files are **never edited**, and a file is **never moved** without showing you the exact source and destination first.
- Nothing is deleted automatically. Practice history stays until you choose to delete it.
- The app never submits code and never asks for your Codeforces password.
- No telemetry. The only network calls are to the public Codeforces API when you use sync, and to GitHub when checking for or downloading an update.

## Build from source

Requires **Node.js 24 or later** on Windows. The database layer uses Node's built-in `node:sqlite`.

```bash
git clone https://github.com/DemonDisguise/codeforces_companion.git
cd codeforces_companion
npm install
npm run dev
```

More commands:

```bash
npm run lint
npm run typecheck
npm test
npm run build
npm run pack    # unpacked build in dist/win-unpacked/
npm run dist    # Windows installer in dist/
```

Tests and manual runs must use temporary folders, never your real solutions folder or `%APPDATA%\codeforces-companion`. When launching the app by hand for testing, set the environment variable `COMPANION_USER_DATA` to a temporary folder.

## Contributing and support

- Found a bug or have an idea? [Open an issue](https://github.com/DemonDisguise/codeforces_companion/issues).
- Want to contribute code? Read [CONTRIBUTING.md](CONTRIBUTING.md) first.
- Security concerns: see [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE). Copyright (c) 2026 Rohit Kumar.