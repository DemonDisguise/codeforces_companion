import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'

/**
 * Cross-platform wrapper around electron-builder (no inline env vars in npm scripts).
 * Modes:
 * - `pack`: builds unpacked Windows x64 `--dir` using the smoke fuse variant
 *   (ONLY `enableNodeCliInspectArguments` is left enabled so Playwright can attach).
 * - `dist`: builds the Windows x64 NSIS installer with full hardened fuses from
 *   electron-builder.yml (`enableNodeCliInspectArguments: false`).
 */
const mode = process.argv[2]
if (mode !== 'pack' && mode !== 'dist') {
  console.error('Usage: node scripts/run-builder.mjs <pack|dist>')
  process.exit(1)
}

const builderBin = resolve(
  process.platform === 'win32'
    ? 'node_modules/.bin/electron-builder.cmd'
    : 'node_modules/.bin/electron-builder'
)

const args =
  mode === 'pack'
    ? [
        '--win',
        '--dir',
        '--publish',
        'never',
        '--config.electronFuses.enableNodeCliInspectArguments=true'
      ]
    : ['--win', 'nsis', '--publish', 'never']

const result = spawnSync(builderBin, args, {
  stdio: 'inherit',
  shell: process.platform === 'win32'
})

process.exit(result.status ?? 1)
