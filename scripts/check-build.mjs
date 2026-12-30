import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

const require = createRequire(import.meta.url)
const FORBIDDEN_PATTERN = 'externalized for browser compatibility'

const electronVitePkgDir = dirname(require.resolve('electron-vite/package.json'))
const electronViteCli = join(electronVitePkgDir, 'bin', 'electron-vite.js')

const child = spawn(process.execPath, [electronViteCli, 'build'], {
  stdio: ['inherit', 'pipe', 'pipe']
})

let combinedOutput = ''

child.stdout.on('data', (chunk) => {
  const text = chunk.toString()
  combinedOutput += text
  process.stdout.write(text)
})

child.stderr.on('data', (chunk) => {
  const text = chunk.toString()
  combinedOutput += text
  process.stderr.write(text)
})

child.on('close', (code) => {
  if (code !== 0) {
    process.exit(code ?? 1)
  }
  if (combinedOutput.toLowerCase().includes(FORBIDDEN_PATTERN)) {
    console.error(
      `\n[build-check] FAILED: Vite printed "${FORBIDDEN_PATTERN}". Remove Node-only imports from renderer code.`
    )
    process.exit(1)
  }
})
