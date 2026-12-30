/* eslint-disable @typescript-eslint/explicit-function-return-type */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { _electron as electron } from 'playwright-core'

const REPO_ROOT = process.cwd()
const MAIN_ENTRY = path.join(REPO_ROOT, 'out', 'main', 'index.js')
const ELECTRON_EXE = path.join(
  REPO_ROOT,
  'node_modules',
  'electron',
  'dist',
  process.platform === 'win32' ? 'electron.exe' : 'electron'
)

function buildEnv(userDataDir) {
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  env.COMPANION_USER_DATA = userDataDir
  return env
}

function inspectStorage(userDataDir, label) {
  const dbDir = path.join(userDataDir, 'workspace-dbs')
  const files = existsSync(dbDir)
    ? readdirSync(dbDir)
        .filter((f) => f.endsWith('.db'))
        .map((name) => {
          const full = path.join(dbDir, name)
          const st = statSync(full)
          return { name, size: st.size, mtime: st.mtime.toISOString() }
        })
    : []
  const settingsPath = path.join(userDataDir, 'settings.json')
  const settingsBakPath = path.join(userDataDir, 'settings.json.bak')
  const settingsRaw = existsSync(settingsPath) ? readFileSync(settingsPath, 'utf8').trim() : null
  const settingsBakRaw = existsSync(settingsBakPath)
    ? readFileSync(settingsBakPath, 'utf8').trim()
    : null
  const logPath = path.join(userDataDir, 'logs', 'companion.log')
  const logTail = existsSync(logPath)
    ? readFileSync(logPath, 'utf8').trim().split(/\r?\n/).slice(-30).join('\n')
    : null
  console.log(`[e2e:${label}] databases=`, JSON.stringify(files))
  console.log(`[e2e:${label}] settings.json=`, settingsRaw)
  console.log(`[e2e:${label}] settings.json.bak=`, settingsBakRaw)
  console.log(`[e2e:${label}] companion.log (last 30):\n${logTail ?? '(none)'}`)
  return { files, settingsRaw, settingsBakRaw }
}

async function createFixtures(rootDir) {
  const wsA = path.join(rootDir, 'workspaceA')
  const wsB = path.join(rootDir, 'workspaceB')
  await mkdir(path.join(wsA, 'r_800'), { recursive: true })
  await mkdir(path.join(wsA, 'r_1000'), { recursive: true })
  await writeFile(path.join(wsA, 'r_800', '4A.py'), 'print("YES")\n', 'utf8')
  await writeFile(path.join(wsA, 'r_800', '71A.py'), 'print("ok")\n', 'utf8')
  await writeFile(path.join(wsA, 'r_1000', '1000A.py'), 'print(1)\n', 'utf8')

  await mkdir(path.join(wsB, 'r_1200', 'todo'), { recursive: true })
  await writeFile(path.join(wsB, 'r_1200', '1200A.py'), 'print(2)\n', 'utf8')
  await writeFile(path.join(wsB, 'r_1200', 'todo', '1200B.py'), '', 'utf8')
  return { wsA, wsB }
}

async function launchApp(userDataDir) {
  const app = await electron.launch({
    executablePath: ELECTRON_EXE,
    args: [MAIN_ENTRY],
    env: buildEnv(userDataDir),
    timeout: 30_000
  })
  const page = await app.firstWindow({ timeout: 30_000 })
  await page.waitForLoadState('domcontentloaded')
  return { app, page }
}

async function closeAppAndWait(app) {
  const proc = app.process()
  const exitPromise =
    proc && proc.exitCode === null && proc.signalCode === null
      ? new Promise((resolve) => {
          proc.once('exit', () => resolve())
          setTimeout(resolve, 5000)
        })
      : Promise.resolve()
  await app.close()
  await exitPromise
}

async function mockNextOpenDialog(app, folderPath) {
  await app.evaluate(async ({ dialog }, targetPath) => {
    const orig = dialog.showOpenDialog.bind(dialog)
    dialog.showOpenDialog = async () => {
      dialog.showOpenDialog = orig
      return { canceled: false, filePaths: [targetPath] }
    }
  }, folderPath)
}

async function waitForAppSettled(page) {
  await page.waitForFunction(
    () => {
      const text = document.body.innerText || ''
      return (
        text.includes('Welcome to Codeforces Companion') ||
        text.includes('Import review') ||
        text.includes('Problems') ||
        text.includes('Settings')
      )
    },
    { timeout: 15_000 }
  )
  // Give React effects and reconcile:updated a brief moment to settle
  await page.waitForTimeout(400)
}

async function assertNotImportReview(page, stepLabel, userDataDir) {
  const body = await page.locator('body').innerText()
  if (body.includes('Import review') || body.includes('Welcome to Codeforces Companion')) {
    if (userDataDir) {
      inspectStorage(userDataDir, `${stepLabel}-FAILED`)
      const logPath = path.join(userDataDir, 'logs', 'companion.log')
      if (existsSync(logPath)) {
        console.log(`[e2e:${stepLabel}-FAILED] companion.log:\n${readFileSync(logPath, 'utf8')}`)
      }
    }
  }
  assert.ok(!body.includes('Import review'), `[${stepLabel}] Unexpectedly showed "Import review"!`)
  assert.ok(
    !body.includes('Welcome to Codeforces Companion'),
    `[${stepLabel}] Unexpectedly showed Onboarding Welcome!`
  )
}

async function getAllProblemsCount(page, stepLabel = '') {
  // Click Problems nav item in sidebar if not already on Problems
  const allTab = page.locator('[role="tab"]', { hasText: /All/i }).first()
  if ((await allTab.count()) === 0) {
    const problemsNav = page.getByRole('button', { name: /Problems/i }).first()
    if ((await problemsNav.count()) > 0) {
      await problemsNav.click()
      await page.waitForTimeout(400)
    } else {
      const body = await page
        .locator('body')
        .innerText()
        .catch(() => '')
      console.log(`[e2e:${stepLabel}] No Problems nav button. Body snippet:`, body.slice(0, 400))
    }
  }
  await allTab.waitFor({ state: 'visible', timeout: 10_000 })
  const label = (await allTab.innerText()).replace(/\s+/g, ' ').trim()
  const match = /All\s*(\d+)/i.exec(label)
  assert.ok(match, `Could not parse problem count from tab label: "${label}"`)
  return Number.parseInt(match[1], 10)
}

async function run() {
  if (!existsSync(MAIN_ENTRY)) {
    throw new Error(`Built app not found at ${MAIN_ENTRY}. Run "npm run build" first.`)
  }
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'cf-e2e-persistence-'))
  const userDataDir = path.join(tempRoot, 'userData')
  await mkdir(userDataDir, { recursive: true })
  const { wsA, wsB } = await createFixtures(tempRoot)

  console.log(`[e2e] tempRoot=${tempRoot}`)
  console.log(`[e2e] userDataDir=${userDataDir}`)
  console.log(`[e2e] wsA=${wsA}`)
  console.log(`[e2e] wsB=${wsB}`)

  let activeApp = null
  let exitCode = 0
  try {
    // 1. First launch: complete onboarding + import for Workspace A
    {
      const { app, page } = await launchApp(userDataDir)
      activeApp = app
      await waitForAppSettled(page)
      const welcome = page.getByRole('heading', { name: 'Welcome to Codeforces Companion' })
      await welcome.waitFor({ state: 'visible', timeout: 10_000 })

      await page.getByRole('button', { name: 'Get started' }).click()
      await mockNextOpenDialog(app, wsA)
      await page.getByRole('button', { name: 'Choose folder' }).click()
      await page.getByText('Folder exists and is readable.').waitFor({ timeout: 5_000 })
      await page.getByRole('button', { name: 'Scan and preview' }).click()
      await page
        .getByRole('button', { name: 'Review files' })
        .waitFor({ state: 'visible', timeout: 10_000 })
      await page.getByRole('button', { name: 'Review files' }).click()
      await page.getByRole('button', { name: 'Continue to summary' }).click()
      await page.getByRole('button', { name: 'Import & open app' }).click()

      await page.waitForTimeout(500)
      await waitForAppSettled(page)
      await assertNotImportReview(page, 'after-onboarding', userDataDir)
      const countA = await getAllProblemsCount(page, 'after-onboarding')
      assert.equal(countA, 3, `Expected 3 problems in A after onboarding, got ${countA}`)
      inspectStorage(userDataDir, 'after-onboarding-A')

      await closeAppAndWait(app)
      activeApp = null
    }

    // 2. Five consecutive clean quit & relaunches
    for (let i = 1; i <= 5; i += 1) {
      inspectStorage(userDataDir, `before-relaunch-${i}`)
      const { app, page } = await launchApp(userDataDir)
      activeApp = app
      await waitForAppSettled(page)
      await assertNotImportReview(page, `relaunch-${i}`, userDataDir)
      const count = await getAllProblemsCount(page, `relaunch-${i}`)
      assert.equal(count, 3, `[relaunch-${i}] Expected 3 problems, got ${count}`)
      inspectStorage(userDataDir, `relaunch-${i}`)
      await closeAppAndWait(app)
      activeApp = null
    }
    console.log('[e2e] PASS: 5 consecutive clean relaunches kept all 3 problems')

    // 3. Workspace switch A -> B -> A
    {
      const { app, page } = await launchApp(userDataDir)
      activeApp = app
      await waitForAppSettled(page)
      await page.getByRole('button', { name: 'Settings' }).first().click()
      await page.waitForTimeout(300)

      await mockNextOpenDialog(app, wsB)
      await page.getByRole('button', { name: 'Change workspace' }).click()
      await page.waitForTimeout(600)

      // B is new -> should show Import review
      await page.getByRole('heading', { name: 'Import review' }).waitFor({ timeout: 10_000 })
      await page.getByRole('button', { name: 'Import all' }).click()
      await page.waitForTimeout(600)
      await assertNotImportReview(page, 'after-import-B')
      const countB = await getAllProblemsCount(page)
      assert.equal(countB, 2, `Expected 2 problems in B, got ${countB}`)
      inspectStorage(userDataDir, 'after-import-B')

      // Switch back to A
      await page.getByRole('button', { name: 'Settings' }).first().click()
      await page.waitForTimeout(300)
      await mockNextOpenDialog(app, wsA)
      await page.getByRole('button', { name: 'Change workspace' }).click()
      await page.waitForTimeout(600)
      await assertNotImportReview(page, 'switch-back-to-A')
      const countA = await getAllProblemsCount(page)
      assert.equal(countA, 3, `Expected 3 problems after switching back to A, got ${countA}`)
      inspectStorage(userDataDir, 'switch-back-to-A')

      await closeAppAndWait(app)
      activeApp = null
    }
    console.log('[e2e] PASS: workspace switch A -> B -> A kept both DBs isolated and intact')

    // 4. Hard kill (not clean quit) + relaunch
    {
      const { app, page } = await launchApp(userDataDir)
      activeApp = app
      await waitForAppSettled(page)
      const countBefore = await getAllProblemsCount(page)
      assert.equal(countBefore, 3, `Expected 3 problems before kill, got ${countBefore}`)

      const proc = app.process()
      assert.ok(proc && proc.pid, 'Expected Electron process PID')
      if (process.platform === 'win32') {
        try {
          execFileSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore' })
        } catch {
          proc.kill('SIGKILL')
        }
      } else {
        proc.kill('SIGKILL')
      }
      await new Promise((resolve) => setTimeout(resolve, 1500))
      activeApp = null
      inspectStorage(userDataDir, 'right-after-kill')
    }

    {
      const { app, page } = await launchApp(userDataDir)
      activeApp = app
      await waitForAppSettled(page)
      await assertNotImportReview(page, 'after-hard-kill')
      const countAfter = await getAllProblemsCount(page)
      assert.equal(countAfter, 3, `Expected 3 problems after hard kill, got ${countAfter}`)
      inspectStorage(userDataDir, 'after-hard-kill')
      await closeAppAndWait(app)
      activeApp = null
    }
    console.log('[e2e] PASS: hard kill + relaunch kept all 3 problems')

    const screenshotArgIdx = process.argv.indexOf('--screenshot')
    const screenshotTarget =
      process.env.E2E_SCREENSHOT_PATH ||
      (screenshotArgIdx >= 0 ? process.argv[screenshotArgIdx + 1] : null)
    if (screenshotTarget) {
      const screenshotPath = path.resolve(screenshotTarget)
      const { app, page } = await launchApp(userDataDir)
      activeApp = app
      await waitForAppSettled(page)
      await page.getByRole('button', { name: 'Settings' }).first().click()
      await page.waitForTimeout(400)
      await page.getByText('Storage').first().scrollIntoViewIfNeeded()
      await page.waitForTimeout(200)
      await page.screenshot({ path: screenshotPath, fullPage: true })
      console.log(`[e2e] Saved Settings > Storage screenshot to ${screenshotPath}`)
      await closeAppAndWait(app)
      activeApp = null
    }

    console.log('[e2e] ALL CHECKS PASSED')
  } catch (err) {
    exitCode = 1
    console.error('[e2e] ERROR:', err)
  } finally {
    if (activeApp) {
      await activeApp.close().catch(() => undefined)
    }
    await rm(tempRoot, { recursive: true, force: true }).catch(() => undefined)
    process.exit(exitCode)
  }
}

run().catch((err) => {
  console.error('[e2e] FAILED:', err)
  process.exit(1)
})
