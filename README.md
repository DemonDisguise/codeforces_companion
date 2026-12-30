# Codeforces Companion

A calm, local-first Windows desktop companion for practicing Codeforces problems in your existing folder structure.

> **Unofficial.** Codeforces Companion is an independent personal project and is not affiliated with, endorsed by, or sponsored by Codeforces. It never submits code and never edits your solution files. All practice data stays on your computer.
>
> License: [MIT](LICENSE).

## Recommended IDE Setup

- [VSCode](https://code.visualstudio.com/) + [ESLint](https://marketplace.visualstudio.com/items?itemName=dbaeumer.vscode-eslint) + [Prettier](https://marketplace.visualstudio.com/items?itemName=esbenp.prettier-vscode)

## Install and build

### Development

```bash
npm install
npm run dev
```

### Package (Windows x64)

```bash
# Unpacked build (dist/win-unpacked/) with smoke fuse variant
npm run pack

# Playwright smoke test against the unpacked build (uses temp userData)
npm run smoke:packaged

# Final NSIS installer (dist/Codeforces-Companion-Setup-<version>.exe)
npm run dist
```

### Installing the unsigned Windows installer

v1 installers are **unsigned**. When running `Codeforces-Companion-Setup-<version>.exe` on Windows, SmartScreen will usually show a warning ("Windows protected your PC"). To proceed:

1. Click **More info**.
2. Click **Run anyway**.

The installer is per-user (no administrator rights required), lets you choose the install directory, creates Desktop and Start Menu shortcuts, and **keeps your app data** (`%APPDATA%\codeforces-companion`) when uninstalling.

For release checklists and versioning rules, see [docs/RELEASING.md](docs/RELEASING.md).
