/* eslint-disable @typescript-eslint/explicit-function-return-type */
import {
  existsSync,
  mkdirSync,
  openSync,
  readSync,
  closeSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron as electron } from 'playwright-core'

const UNPACKED_DIR = resolve('dist/win-unpacked')
const EXE_PATH = join(UNPACKED_DIR, 'Codeforces Companion.exe')
const ASAR_PATH = join(UNPACKED_DIR, 'resources', 'app.asar')

const SIDEBAR_SCREENS = [
  'Dashboard',
  'Practice',
  'Problems',
  'Review',
  'Analytics',
  'Reports',
  'Settings'
]

function fail(message) {
  console.error(`[smoke:packaged] FAIL: ${message}`)
  process.exitCode = 1
  throw new Error(message)
}

/**
 * Minimal read-only ASAR entry reader (no external dependencies).
 * Returns the UTF-8 contents of a file entry inside `app.asar`.
 */
function readAsarTextFile(asarPath, relativeParts) {
  const fd = openSync(asarPath, 'r')
  try {
    const headerPrefix = Buffer.alloc(16)
    readSync(fd, headerPrefix, 0, 16, 0)
    const headerSize = headerPrefix.readUInt32LE(4)
    const jsonSize = headerPrefix.readUInt32LE(12)
    const headerBuf = Buffer.alloc(jsonSize)
    readSync(fd, headerBuf, 0, jsonSize, 16)
    const tree = JSON.parse(headerBuf.toString('utf8'))
    const payloadOffset = 8 + headerSize

    let node = tree
    for (const part of relativeParts) {
      node = node?.files?.[part]
      if (!node) {
        return null
      }
    }
    if (typeof node.size !== 'number' || node.offset == null) {
      return null
    }
    const contentBuf = Buffer.alloc(node.size)
    readSync(fd, contentBuf, 0, node.size, payloadOffset + Number(node.offset))
    return contentBuf.toString('utf8')
  } finally {
    closeSync(fd)
  }
}

function createFixtureWorkspace(rootDir) {
  const r800 = join(rootDir, 'r_800')
  const r800Todo = join(r800, 'todo')
  mkdirSync(r800Todo, { recursive: true })
  writeFileSync(join(r800, '4A.py'), '# fixture\n', 'utf8')
  writeFileSync(join(r800Todo, '71A.py'), '', 'utf8')
}

async function run() {
  if (!existsSync(EXE_PATH)) {
    fail(`Unpacked executable not found at ${EXE_PATH}. Run "npm run pack" first.`)
  }
  if (!existsSync(ASAR_PATH)) {
    fail(`app.asar not found at ${ASAR_PATH}. Run "npm run pack" first.`)
  }

  // 1. Verify both index.html and overlay.html inside app.asar carry the CSP <meta> tag.
  for (const htmlName of ['index.html', 'overlay.html']) {
    const html = readAsarTextFile(ASAR_PATH, ['out', 'renderer', htmlName])
    if (!html) {
      fail(`Missing out/renderer/${htmlName} inside app.asar`)
    }
    if (!html.includes('http-equiv="Content-Security-Policy"')) {
      fail(`Missing <meta http-equiv="Content-Security-Policy"> in out/renderer/${htmlName}`)
    }
    if (html.includes('unsafe-eval')) {
      fail(`CSP in out/renderer/${htmlName} must not contain unsafe-eval`)
    }
    console.log(`[smoke:packaged] OK: CSP meta present in app.asar/out/renderer/${htmlName}`)
  }

  const runId = `cf-smoke-packaged-${Date.now()}`
  const tempRoot = join(tmpdir(), runId)
  const tempUserData = join(tempRoot, 'userdata')
  const tempWorkspace = join(tempRoot, 'workspace')
  mkdirSync(tempUserData, { recursive: true })
  createFixtureWorkspace(tempWorkspace)

  const consoleErrors = []
  const pageErrors = []
  const cspViolations = []
  let electronApp = null

  try {
    electronApp = await electron.launch({
      executablePath: EXE_PATH,
      env: {
        ...process.env,
        COMPANION_USER_DATA: tempUserData
      }
    })

    const window = await electronApp.firstWindow()
    window.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text())
      }
    })
    window.on('pageerror', (err) => {
      pageErrors.push(String(err))
    })

    // Attach securitypolicyviolation listener immediately for any CSP issues.
    await window.addInitScript(() => {
      window.addEventListener('securitypolicyviolation', (event) => {
        window.__cspViolations = window.__cspViolations || []
        window.__cspViolations.push(`${event.violatedDirective}: ${event.blockedURI}`)
      })
    })
    await window.evaluate(() => {
      window.__cspViolations = window.__cspViolations || []
      window.addEventListener('securitypolicyviolation', (event) => {
        window.__cspViolations.push(`${event.violatedDirective}: ${event.blockedURI}`)
      })
    })

    await window.waitForLoadState('domcontentloaded')

    // 2. Main process invariants: packaged, no application menu, userData override honored.
    const mainChecks = await electronApp.evaluate(({ app, Menu }) => ({
      isPackaged: app.isPackaged,
      hasAppMenu: Menu.getApplicationMenu() !== null,
      userData: app.getPath('userData')
    }))
    if (!mainChecks.isPackaged) {
      fail('app.isPackaged is false')
    }
    if (mainChecks.hasAppMenu) {
      fail('Application menu must be null in packaged builds')
    }
    if (resolve(mainChecks.userData).toLowerCase() !== resolve(tempUserData).toLowerCase()) {
      fail(`userData mismatch: got ${mainChecks.userData}, expected ${tempUserData}`)
    }
    console.log('[smoke:packaged] OK: packaged=true, app menu=null, temp userData honored')

    // 3. Preload bridge & CSP meta in live document.
    const rendererChecks = await window.evaluate(() => {
      const meta = document.querySelector('meta[http-equiv="Content-Security-Policy"]')
      return {
        hasBridge: typeof window.companion === 'object' && window.companion !== null,
        cspMetaContent: meta ? meta.getAttribute('content') : null
      }
    })
    if (!rendererChecks.hasBridge) {
      fail('window.companion preload bridge missing')
    }
    if (!rendererChecks.cspMetaContent) {
      fail('CSP <meta> tag missing in live main window document')
    }
    console.log('[smoke:packaged] OK: preload bridge and live CSP meta present')

    // 4. DevTools lockdown: sending blocked shortcuts must never trigger devtools-opened.
    await electronApp.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0]
      globalThis.__smokeDevToolsOpened = false
      win.webContents.on('devtools-opened', () => {
        globalThis.__smokeDevToolsOpened = true
      })
    })
    for (const shortcut of [
      'F12',
      'Control+Shift+I',
      'Control+Shift+J',
      'Control+Shift+C',
      'Control+Alt+I'
    ]) {
      await window.keyboard.press(shortcut)
    }
    const devToolsOpened = await electronApp.evaluate(() => globalThis.__smokeDevToolsOpened)
    if (devToolsOpened) {
      fail('DevTools opened after pressing a blocked shortcut')
    }
    console.log('[smoke:packaged] OK: DevTools remained closed for all blocked shortcuts')

    // 5. Onboarding appears on fresh userData; complete it with the temp fixture workspace.
    await window.getByRole('heading', { name: 'Welcome to Codeforces Companion' }).waitFor({
      timeout: 15000
    })
    console.log('[smoke:packaged] OK: onboarding visible on fresh userData')

    await electronApp.evaluate(({ dialog }, workspacePath) => {
      dialog.showOpenDialog = async () => ({
        canceled: false,
        filePaths: [workspacePath]
      })
    }, tempWorkspace)

    await window.getByRole('button', { name: 'Get started' }).click()
    await window.getByRole('button', { name: 'Choose folder' }).click()
    await window.getByRole('button', { name: 'Scan and preview' }).click()
    await window.getByRole('button', { name: 'Review files' }).waitFor({ state: 'visible' })
    await window.getByRole('button', { name: 'Review files' }).click()
    await window.getByRole('button', { name: 'Continue to summary' }).click()
    await window.getByRole('button', { name: 'Import & open app' }).click()

    await window.getByRole('complementary', { name: 'Primary navigation' }).waitFor({
      timeout: 15000
    })
    console.log('[smoke:packaged] OK: onboarding completed with temp fixture workspace')

    // 6. Visit every sidebar screen.
    for (const label of SIDEBAR_SCREENS) {
      await window.getByRole('button', { name: label, exact: false }).first().click()
      await window.waitForTimeout(200)
    }
    console.log(`[smoke:packaged] OK: opened all sidebar screens (${SIDEBAR_SCREENS.join(', ')})`)

    const violations = await window.evaluate(() => window.__cspViolations || [])
    cspViolations.push(...violations)

    if (consoleErrors.length > 0) {
      fail(`Console errors detected:\n  - ${consoleErrors.join('\n  - ')}`)
    }
    if (pageErrors.length > 0) {
      fail(`Page errors detected:\n  - ${pageErrors.join('\n  - ')}`)
    }
    if (cspViolations.length > 0) {
      fail(`CSP violations detected:\n  - ${cspViolations.join('\n  - ')}`)
    }

    console.log('[smoke:packaged] OK: zero console errors, page errors, and CSP violations')

    // 7. Clean quit.
    await electronApp.close()
    electronApp = null
    console.log('[smoke:packaged] ALL CHECKS PASSED')
  } finally {
    if (electronApp) {
      try {
        await electronApp.close()
      } catch {
        // Ignore teardown error if already closed.
      }
    }
    rmSync(tempRoot, { recursive: true, force: true })
  }
}

run().catch((err) => {
  console.error(err)
  process.exit(1)
})
