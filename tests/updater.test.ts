import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PracticeSessionSnapshot } from '../src/core'
import { isIpcSenderAuthorized } from '../src/main/overlaySender'
import { flushSettingsWrites, readUpdateSettings, updateUpdateSettings } from '../src/main/settings'
import {
  AUTO_CHECK_INTERVAL_MS,
  DEV_MODE_UPDATE_MESSAGE,
  formatUpdaterError,
  getInstallBlockReason,
  resolveElectronUpdaterProvider,
  sanitizeReleaseNotesToPlainText,
  UpdaterService,
  type UpdaterProvider,
  type UpdaterUpdateInfo
} from '../src/main/updater'
import { validateSetAutoCheckUpdatesRequest } from '../src/shared/ipc'

class FakeUpdaterProvider extends EventEmitter implements UpdaterProvider {
  autoDownload = true
  autoInstallOnAppQuit = true
  checkCalls = 0
  downloadCalls = 0
  quitAndInstallCalls: Array<{ isSilent?: boolean; isForceRunAfter?: boolean }> = []
  onCheckImpl: () => Promise<void> = async () => undefined
  onDownloadImpl: () => Promise<void> = async () => undefined
  onQuitAndInstall: (() => void) | null = null

  async checkForUpdates(): Promise<void> {
    this.checkCalls += 1
    await this.onCheckImpl()
  }

  async downloadUpdate(): Promise<void> {
    this.downloadCalls += 1
    await this.onDownloadImpl()
  }

  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void {
    this.quitAndInstallCalls.push({ isSilent, isForceRunAfter })
    this.onQuitAndInstall?.()
  }
}

function makeSessionSnapshot(
  status: 'active' | 'paused' | 'ended',
  needsRecoveryDecision = false
): PracticeSessionSnapshot {
  return {
    session: {
      id: 1,
      status,
      needsRecoveryDecision,
      startedAt: '2026-12-30T00:00:00.000Z',
      lastSeenAt: '2026-12-30T00:05:00.000Z',
      endedAt: status === 'ended' ? '2026-12-30T00:10:00.000Z' : null,
      targetCount: null,
      targetMinutes: null,
      currentProblemId: null
    },
    queue: [],
    segments: [],
    totalActiveTimeMs: 0,
    problemActiveTimeMs: {}
  }
}

const tempDirs: string[] = []

async function createTempUserData(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cf-updater-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  await flushSettingsWrites()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      await rm(dir, { recursive: true, force: true })
    }
  }
})

describe('updater helpers', () => {
  it('resolves autoUpdater from named export, default CJS wrapper, and throws on missing', async () => {
    const namedProvider = new FakeUpdaterProvider()
    expect(resolveElectronUpdaterProvider({ autoUpdater: namedProvider })).toBe(namedProvider)

    const defaultProvider = new FakeUpdaterProvider()
    expect(resolveElectronUpdaterProvider({ default: { autoUpdater: defaultProvider } })).toBe(
      defaultProvider
    )

    expect(() => resolveElectronUpdaterProvider({})).toThrow(
      'electron-updater did not expose autoUpdater'
    )

    // Verify UpdaterService still sets autoDownload = false and autoInstallOnAppQuit = false
    // when resolving through the default CJS wrapper shape.
    const userDataDir = await createTempUserData()
    const cjsWrapped = new FakeUpdaterProvider()
    expect(cjsWrapped.autoDownload).toBe(true)
    expect(cjsWrapped.autoInstallOnAppQuit).toBe(true)
    cjsWrapped.onCheckImpl = async () => {
      cjsWrapped.emit('update-not-available', { version: '0.1.0' })
    }
    const service = new UpdaterService({
      userDataDir,
      currentVersion: '0.1.0',
      isPackaged: true,
      providerFactory: async () =>
        resolveElectronUpdaterProvider({ default: { autoUpdater: cjsWrapped } })
    })
    await service.checkForUpdates()
    expect(cjsWrapped.autoDownload).toBe(false)
    expect(cjsWrapped.autoInstallOnAppQuit).toBe(false)
  })

  it('sanitizes HTML release notes to safe plain text', () => {
    const raw =
      '<h2>What changed</h2><script>alert(1)</script><p>Added <b>updater</b> &amp; fixed bugs.</p><ul><li>Item 1</li><li>Item 2</li></ul><br/>Done.'
    const plain = sanitizeReleaseNotesToPlainText(raw)
    expect(plain).not.toContain('<script')
    expect(plain).not.toContain('alert(1)')
    expect(plain).not.toContain('<b>')
    expect(plain).toContain('What changed')
    expect(plain).toContain('Added updater & fixed bugs.')
    expect(plain).toContain('- Item 1')
    expect(plain).toContain('- Item 2')
    expect(plain).toContain('Done.')
  })

  it('sanitizes array release notes entries to plain text', () => {
    const notes = sanitizeReleaseNotesToPlainText([
      { version: '0.2.0', note: '<p>Bug fixes</p>' },
      { version: '0.1.1', note: null }
    ])
    expect(notes).toContain('0.2.0\nBug fixes')
    expect(notes).toContain('0.1.1')
    expect(notes).not.toContain('<p>')
  })

  it('maps offline, rate-limited, and missing-release errors to calm messages', () => {
    expect(formatUpdaterError(new Error('getaddrinfo ENOTFOUND api.github.com'))).toMatch(
      /offline/i
    )
    expect(formatUpdaterError(new Error('403 API rate limit exceeded'))).toMatch(/rate-limited/i)
    expect(formatUpdaterError(new Error('Cannot find latest.yml (404)'))).toMatch(
      /no published updates/i
    )
    expect(formatUpdaterError(new Error('unexpected failure'))).toMatch(/could not complete/i)
  })

  it('blocks install only for active or recovery-pending paused sessions', () => {
    expect(getInstallBlockReason(null)).toBeNull()
    expect(getInstallBlockReason(makeSessionSnapshot('ended'))).toBeNull()
    expect(getInstallBlockReason(makeSessionSnapshot('paused', false))).toBeNull()
    expect(getInstallBlockReason(makeSessionSnapshot('paused', true))).toMatch(/recovery/i)
    expect(getInstallBlockReason(makeSessionSnapshot('active', false))).toMatch(/active practice/i)
  })
})

describe('UpdaterService state machine and guards', () => {
  it('returns neutral idle state in dev mode without calling the provider', async () => {
    const userDataDir = await createTempUserData()
    const provider = new FakeUpdaterProvider()
    const service = new UpdaterService({
      userDataDir,
      currentVersion: '0.1.0',
      isPackaged: false,
      providerFactory: async () => provider
    })

    const initial = await service.loadState()
    expect(initial.status).toBe('idle')
    expect(initial.message).toBe(DEV_MODE_UPDATE_MESSAGE)

    const checked = await service.checkForUpdates()
    expect(checked.status).toBe('idle')
    expect(checked.message).toBe(DEV_MODE_UPDATE_MESSAGE)
    expect(provider.checkCalls).toBe(0)
  })

  it('transitions idle -> checking -> up-to-date and persists lastCheckedAt', async () => {
    const userDataDir = await createTempUserData()
    const provider = new FakeUpdaterProvider()
    const statuses: string[] = []
    const nowMs = Date.parse('2026-12-30T10:00:00.000Z')

    provider.onCheckImpl = async () => {
      provider.emit('checking-for-update')
      provider.emit('update-not-available', { version: '0.1.0' } satisfies UpdaterUpdateInfo)
    }

    const service = new UpdaterService({
      userDataDir,
      currentVersion: '0.1.0',
      isPackaged: true,
      now: () => nowMs,
      providerFactory: async () => provider,
      onStateChange: (s) => statuses.push(s.status)
    })

    const result = await service.checkForUpdates()
    expect(provider.autoDownload).toBe(false)
    expect(provider.autoInstallOnAppQuit).toBe(false)
    expect(statuses).toContain('checking')
    expect(result.status).toBe('up-to-date')
    expect(result.lastCheckedAt).toBe(new Date(nowMs).toISOString())

    // Wait briefly for async settings persistence.
    await vi.waitFor(async () => {
      const saved = await readUpdateSettings(userDataDir)
      expect(saved.lastCheckedAt).toBe(new Date(nowMs).toISOString())
    })
  })

  it('does NOT write lastCheckedAt on failed or offline check', async () => {
    const userDataDir = await createTempUserData()
    const provider = new FakeUpdaterProvider()
    const logs: Record<string, unknown>[] = []

    provider.onCheckImpl = async () => {
      throw new Error('getaddrinfo ENOTFOUND github.com')
    }

    const service = new UpdaterService({
      userDataDir,
      currentVersion: '0.1.0',
      isPackaged: true,
      providerFactory: async () => provider,
      log: (entry) => logs.push(entry)
    })

    const result = await service.checkForUpdates()
    expect(result.status).toBe('error')
    expect(result.lastCheckedAt).toBeNull()
    expect(result.message).toMatch(/offline/i)
    expect(logs.some((e) => e.event === 'update_check_failed')).toBe(true)

    const saved = await readUpdateSettings(userDataDir)
    expect(saved.lastCheckedAt).toBeNull()
  })

  it('throttles automatic startup check to 24 hours and stays silent on failure', async () => {
    const userDataDir = await createTempUserData()
    const provider = new FakeUpdaterProvider()
    const baseMs = Date.parse('2026-12-30T12:00:00.000Z')
    const logs: Record<string, unknown>[] = []

    await updateUpdateSettings(userDataDir, {
      autoCheck: true,
      lastCheckedAt: new Date(baseMs - AUTO_CHECK_INTERVAL_MS + 60_000).toISOString()
    })

    const throttledService = new UpdaterService({
      userDataDir,
      currentVersion: '0.1.0',
      isPackaged: true,
      now: () => baseMs,
      providerFactory: async () => provider,
      log: (entry) => logs.push(entry)
    })

    await throttledService.maybeAutoCheckOnStartup()
    expect(provider.checkCalls).toBe(0)

    // Move past 24 hours and fail silently.
    provider.onCheckImpl = async () => {
      throw new Error('fetch failed')
    }
    const dueService = new UpdaterService({
      userDataDir,
      currentVersion: '0.1.0',
      isPackaged: true,
      now: () => baseMs + 120_000,
      providerFactory: async () => provider,
      log: (entry) => logs.push(entry)
    })

    const afterFail = await dueService.maybeAutoCheckOnStartup()
    expect(provider.checkCalls).toBe(1)
    expect(afterFail.status).toBe('idle')
    expect(afterFail.message).toBeNull()
    expect(logs.some((e) => e.event === 'update_check_failed' && e.silent === true)).toBe(true)
  })

  it('blocks install during active or recovery-pending session and on snapshot failure', async () => {
    const userDataDir = await createTempUserData()
    const provider = new FakeUpdaterProvider()
    provider.onCheckImpl = async () => {
      provider.emit('update-available', {
        version: '0.2.0',
        releaseNotes: '<p>New release</p>'
      })
    }
    provider.onDownloadImpl = async () => {
      provider.emit('download-progress', { percent: 50 })
      provider.emit('update-downloaded', { version: '0.2.0' })
    }

    let currentSession: PracticeSessionSnapshot | null = makeSessionSnapshot('active')
    let snapshotOk = true

    const service = new UpdaterService({
      userDataDir,
      currentVersion: '0.1.0',
      isPackaged: true,
      providerFactory: async () => provider,
      getCurrentSession: () => currentSession,
      hasOpenDatabase: () => true,
      createPreUpdateSnapshot: async () => snapshotOk
    })

    const available = await service.checkForUpdates()
    expect(available.status).toBe('available')
    expect(available.releaseNotes).toBe('New release')

    const dl = await service.downloadUpdate()
    expect(dl.ok).toBe(true)
    expect(dl.state.status).toBe('ready')

    // Active session blocks install.
    const blockedActive = await service.installUpdate()
    expect(blockedActive.ok).toBe(false)
    expect(blockedActive.error).toMatch(/active practice/i)
    expect(provider.quitAndInstallCalls).toHaveLength(0)

    // Paused with recovery pending blocks install.
    currentSession = makeSessionSnapshot('paused', true)
    const blockedRecovery = await service.installUpdate()
    expect(blockedRecovery.ok).toBe(false)
    expect(blockedRecovery.error).toMatch(/recovery/i)
    expect(provider.quitAndInstallCalls).toHaveLength(0)

    // Snapshot failure blocks install.
    currentSession = null
    snapshotOk = false
    const blockedSnapshot = await service.installUpdate()
    expect(blockedSnapshot.ok).toBe(false)
    expect(blockedSnapshot.error).toMatch(/safety backup/i)
    expect(provider.quitAndInstallCalls).toHaveLength(0)
  })

  it('installs in exact order: snapshot -> closeDb -> quitAndInstall(true, true)', async () => {
    const userDataDir = await createTempUserData()
    const provider = new FakeUpdaterProvider()
    const callOrder: string[] = []

    provider.onCheckImpl = async () => {
      provider.emit('update-available', { version: '0.2.0', releaseNotes: 'Notes' })
    }
    provider.onDownloadImpl = async () => {
      provider.emit('update-downloaded', { version: '0.2.0' })
    }
    provider.onQuitAndInstall = () => {
      callOrder.push('quitAndInstall')
    }

    const service = new UpdaterService({
      userDataDir,
      currentVersion: '0.1.0',
      isPackaged: true,
      providerFactory: async () => provider,
      hasOpenDatabase: () => true,
      createPreUpdateSnapshot: async () => {
        callOrder.push('snapshot')
        return true
      },
      prepareForInstallQuit: async () => {
        callOrder.push('closeDb')
      }
    })

    await service.checkForUpdates()
    await service.downloadUpdate()
    const res = await service.installUpdate()

    expect(res.ok).toBe(true)
    expect(callOrder).toEqual(['snapshot', 'closeDb', 'quitAndInstall'])
    expect(provider.quitAndInstallCalls).toEqual([{ isSilent: true, isForceRunAfter: true }])
  })
})

describe('updater IPC validation and sender guard', () => {
  it('validates updates:setAutoCheck payloads strictly', () => {
    expect(validateSetAutoCheckUpdatesRequest({ autoCheck: true })).toEqual({ autoCheck: true })
    expect(validateSetAutoCheckUpdatesRequest({ autoCheck: false })).toEqual({ autoCheck: false })
    expect(() => validateSetAutoCheckUpdatesRequest(null)).toThrow()
    expect(() => validateSetAutoCheckUpdatesRequest({ autoCheck: 'yes' })).toThrow()
  })

  it('enforces main-window sender check', () => {
    expect(isIpcSenderAuthorized(1, 1)).toBe(true)
    expect(isIpcSenderAuthorized(2, 1)).toBe(false)
    expect(isIpcSenderAuthorized(1, null)).toBe(false)
  })
})

describe('NSIS uninstaller macro and builder config', () => {
  it('installer.nsh contains only the two exact guarded folder paths and update/silent guards', () => {
    const nshPath = path.resolve(process.cwd(), 'build', 'installer.nsh')
    const content = readFileSync(nshPath, 'utf8')

    expect(content).toContain('!macro customUnInstall')
    expect(content).toContain('${IfNot} ${isUpdated}')
    expect(content).toContain('${IfNot} ${Silent}')
    expect(content).toContain('/SD IDNO')
    expect(content).toContain('${If} $APPDATA != ""')
    expect(content).toContain('${If} $LOCALAPPDATA != ""')

    const rmLines = content
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.toLowerCase().startsWith('rmdir'))

    expect(rmLines).toEqual([
      'RMDir /r "$APPDATA\\codeforces-companion"',
      'RMDir /r "$LOCALAPPDATA\\codeforces-companion-updater"'
    ])
    expect(content).not.toContain('*')
    expect(content).not.toContain('Documents')
    expect(content).not.toContain('Codeforces Companion Backups')
  })

  it('electron-builder.yml configures GitHub publish, custom include, and deleteAppDataOnUninstall false', () => {
    const ymlPath = path.resolve(process.cwd(), 'electron-builder.yml')
    const content = readFileSync(ymlPath, 'utf8')

    expect(content).toContain('provider: github')
    expect(content).toContain('owner: DemonDisguise')
    expect(content).toContain('repo: codeforces_companion')
    expect(content).toContain('include: build/installer.nsh')
    expect(content).toContain('deleteAppDataOnUninstall: false')
  })
})
