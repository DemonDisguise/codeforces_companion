import fs from 'node:fs'
import path from 'node:path'
import type { PracticeSessionSnapshot } from '../core'
import type { UpdateActionResult, UpdateStatePayload } from '../shared/ipc'
import { readUpdateSettings, updateUpdateSettings } from './settings'

export const AUTO_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000
export const DEV_MODE_UPDATE_MESSAGE = 'Updates work only in the installed app'

export interface UpdaterUpdateInfo {
  version: string
  releaseNotes?: string | Array<{ version?: string; note?: string | null }> | null
}

export interface UpdaterProgressInfo {
  percent: number
}

export interface UpdaterProvider {
  autoDownload: boolean
  autoInstallOnAppQuit: boolean
  on(event: 'checking-for-update', listener: () => void): unknown
  on(event: 'update-available', listener: (info: UpdaterUpdateInfo) => void): unknown
  on(event: 'update-not-available', listener: (info: UpdaterUpdateInfo) => void): unknown
  on(event: 'download-progress', listener: (progress: UpdaterProgressInfo) => void): unknown
  on(event: 'update-downloaded', listener: (info: UpdaterUpdateInfo) => void): unknown
  on(event: 'error', listener: (error: Error) => void): unknown
  removeListener(event: 'checking-for-update', listener: () => void): unknown
  removeListener(event: 'update-available', listener: (info: UpdaterUpdateInfo) => void): unknown
  removeListener(
    event: 'update-not-available',
    listener: (info: UpdaterUpdateInfo) => void
  ): unknown
  removeListener(
    event: 'download-progress',
    listener: (progress: UpdaterProgressInfo) => void
  ): unknown
  removeListener(event: 'update-downloaded', listener: (info: UpdaterUpdateInfo) => void): unknown
  removeListener(event: 'error', listener: (error: Error) => void): unknown
  checkForUpdates(): Promise<unknown>
  downloadUpdate(): Promise<unknown>
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void
}

export interface ElectronUpdaterModuleShape {
  autoUpdater?: unknown
  default?: {
    autoUpdater?: unknown
  } | null
}

/**
 * Resolves `autoUpdater` from either a named ESM export or a CommonJS `.default` wrapper.
 * Throws a clear error if neither shape provides it.
 */
export function resolveElectronUpdaterProvider(mod: unknown): UpdaterProvider {
  const candidate =
    typeof mod === 'object' && mod !== null ? (mod as ElectronUpdaterModuleShape) : null
  const updater = candidate?.autoUpdater ?? candidate?.default?.autoUpdater
  if (!updater || typeof updater !== 'object') {
    throw new Error('electron-updater did not expose autoUpdater')
  }
  return updater as UpdaterProvider
}

/**
 * Lazily imports `electron-updater` only when actually needed in a packaged build,
 * so dev mode and unit tests never load it.
 */
export async function loadElectronUpdaterProvider(): Promise<UpdaterProvider> {
  const mod = await import('electron-updater')
  return resolveElectronUpdaterProvider(mod)
}

function decodeBasicHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex: string) => {
      const code = Number.parseInt(hex, 16)
      return Number.isFinite(code) ? String.fromCodePoint(code) : ''
    })
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      const code = Number.parseInt(dec, 10)
      return Number.isFinite(code) ? String.fromCodePoint(code) : ''
    })
}

/**
 * Converts release notes (HTML string, plain text, or electron-updater array shape)
 * into safe plain text. Never preserves HTML tags or scripts.
 */
export function sanitizeReleaseNotesToPlainText(
  raw: UpdaterUpdateInfo['releaseNotes']
): string | null {
  if (!raw) {
    return null
  }

  let combined = ''
  if (typeof raw === 'string') {
    combined = raw
  } else if (Array.isArray(raw)) {
    combined = raw
      .map((entry) => {
        const heading = entry.version ? `${entry.version}\n` : ''
        const body = typeof entry.note === 'string' ? entry.note : ''
        return `${heading}${body}`.trim()
      })
      .filter((part) => part.length > 0)
      .join('\n\n')
  }

  if (!combined.trim()) {
    return null
  }

  const stripped = combined
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
    .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h[1-6]|li|tr|blockquote)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '- ')
    .replace(/<[^>]+>/g, '')

  const decoded = decodeBasicHtmlEntities(stripped)
  const normalized = decoded
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()

  return normalized.length > 0 ? normalized.slice(0, 4000) : null
}

/**
 * Maps raw updater/network errors to a calm one-line user-facing message.
 */
export function formatUpdaterError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? '')
  const lower = raw.toLowerCase()

  if (
    lower.includes('enotfound') ||
    lower.includes('err_internet_disconnected') ||
    lower.includes('err_name_not_resolved') ||
    lower.includes('econnrefused') ||
    lower.includes('econnreset') ||
    lower.includes('etimedout') ||
    lower.includes('network') ||
    lower.includes('offline') ||
    lower.includes('fetch failed')
  ) {
    return 'Could not check for updates while offline. Check your connection and try again.'
  }

  if (
    lower.includes('429') ||
    lower.includes('403') ||
    lower.includes('rate limit') ||
    lower.includes('too many requests')
  ) {
    return 'Update check was rate-limited by GitHub. Please try again later.'
  }

  if (
    lower.includes('404') ||
    lower.includes('no published versions') ||
    lower.includes('cannot find latest.yml') ||
    lower.includes('latest.yml') ||
    lower.includes('release not found') ||
    lower.includes('no releases')
  ) {
    return 'No published updates are available yet.'
  }

  return 'Could not complete the update request. Please try again later.'
}

/**
 * Returns a calm refusal reason when installing an update would interrupt an active
 * or recovery-pending practice session.
 */
export function getInstallBlockReason(snapshot: PracticeSessionSnapshot | null): string | null {
  if (!snapshot) {
    return null
  }
  if (snapshot.session.status === 'active') {
    return 'Finish or pause your active practice session before installing the update.'
  }
  if (snapshot.session.status === 'paused' && snapshot.session.needsRecoveryDecision) {
    return 'Resolve your paused session recovery prompt before installing the update.'
  }
  return null
}

export interface UpdaterServiceOptions {
  userDataDir: string
  currentVersion: string
  isPackaged: boolean
  providerFactory?: () => Promise<UpdaterProvider>
  getCurrentSession?: () => PracticeSessionSnapshot | null
  hasOpenDatabase?: () => boolean
  createPreUpdateSnapshot?: () => Promise<boolean>
  prepareForInstallQuit?: () => Promise<void>
  now?: () => number
  onStateChange?: (state: UpdateStatePayload) => void
  log?: (entry: Record<string, unknown>) => void
}

export class UpdaterService {
  private readonly userDataDir: string
  private readonly currentVersion: string
  private readonly isPackaged: boolean
  private readonly providerFactory: () => Promise<UpdaterProvider>
  private readonly getCurrentSession: () => PracticeSessionSnapshot | null
  private readonly hasOpenDatabase: () => boolean
  private readonly createPreUpdateSnapshot: () => Promise<boolean>
  private readonly prepareForInstallQuit: () => Promise<void>
  private readonly now: () => number
  private readonly onStateChange?: (state: UpdateStatePayload) => void
  private readonly logFn: (entry: Record<string, unknown>) => void

  private provider: UpdaterProvider | null = null
  private listenersAttached = false
  private state: UpdateStatePayload
  private initialized = false
  private silentCheckInFlight = false
  private checkInFlight: Promise<UpdateStatePayload> | null = null
  private downloadInFlight: Promise<UpdateActionResult> | null = null

  private readonly handleChecking = (): void => {
    if (this.silentCheckInFlight) {
      return
    }
    this.setState({
      status: 'checking',
      message: null
    })
  }

  private readonly handleAvailable = (info: UpdaterUpdateInfo): void => {
    const nowIso = new Date(this.now()).toISOString()
    const releaseNotes = sanitizeReleaseNotesToPlainText(info.releaseNotes)
    this.writeLog({
      event: 'update_available',
      currentVersion: this.currentVersion,
      availableVersion: info.version
    })
    void this.persistLastCheckedAt(nowIso)
    this.setState({
      status: 'available',
      availableVersion: info.version,
      releaseNotes,
      progressPercent: null,
      lastCheckedAt: nowIso,
      message: null
    })
  }

  private readonly handleNotAvailable = (): void => {
    const nowIso = new Date(this.now()).toISOString()
    this.writeLog({
      event: 'update_not_available',
      currentVersion: this.currentVersion
    })
    void this.persistLastCheckedAt(nowIso)
    this.setState({
      status: 'up-to-date',
      availableVersion: null,
      releaseNotes: null,
      progressPercent: null,
      lastCheckedAt: nowIso,
      message: 'You are up to date.'
    })
  }

  private readonly handleProgress = (progress: UpdaterProgressInfo): void => {
    const rawPercent = typeof progress?.percent === 'number' ? progress.percent : 0
    const clamped = Math.max(0, Math.min(100, Math.round(rawPercent)))
    this.setState({
      status: 'downloading',
      progressPercent: clamped,
      message: null
    })
  }

  private readonly handleDownloaded = (info: UpdaterUpdateInfo): void => {
    this.writeLog({
      event: 'update_downloaded',
      currentVersion: this.currentVersion,
      availableVersion: info.version
    })
    this.setState({
      status: 'ready',
      availableVersion: info.version || this.state.availableVersion,
      progressPercent: 100,
      message: null
    })
  }

  private readonly handleError = (error: Error): void => {
    const friendly = formatUpdaterError(error)
    this.writeLog({
      event: 'update_error',
      silent: this.silentCheckInFlight,
      error: error instanceof Error ? error.message : String(error)
    })
    if (this.silentCheckInFlight) {
      return
    }
    if (this.state.status === 'ready') {
      this.setState({ message: friendly })
      return
    }
    this.setState({
      status: 'error',
      progressPercent: null,
      message: friendly
    })
  }

  constructor(options: UpdaterServiceOptions) {
    this.userDataDir = options.userDataDir
    this.currentVersion = options.currentVersion
    this.isPackaged = options.isPackaged
    this.providerFactory = options.providerFactory ?? loadElectronUpdaterProvider
    this.getCurrentSession = options.getCurrentSession ?? (() => null)
    this.hasOpenDatabase = options.hasOpenDatabase ?? (() => false)
    this.createPreUpdateSnapshot = options.createPreUpdateSnapshot ?? (async () => true)
    this.prepareForInstallQuit = options.prepareForInstallQuit ?? (async () => undefined)
    this.now = options.now ?? (() => Date.now())
    this.onStateChange = options.onStateChange
    this.logFn =
      options.log ??
      ((entry) => {
        try {
          const logsDir = path.join(this.userDataDir, 'logs')
          fs.mkdirSync(logsDir, { recursive: true })
          const logFile = path.join(logsDir, 'companion.log')
          const line = `${JSON.stringify({
            timestamp: new Date(this.now()).toISOString(),
            pid: process.pid,
            ...entry
          })}\n`
          fs.appendFileSync(logFile, line, 'utf8')
        } catch {
          // Never crash if writing to log fails.
        }
      })

    this.state = {
      status: 'idle',
      currentVersion: this.currentVersion,
      availableVersion: null,
      releaseNotes: null,
      progressPercent: null,
      lastCheckedAt: null,
      autoCheck: true,
      isPackaged: this.isPackaged,
      message: this.isPackaged ? null : DEV_MODE_UPDATE_MESSAGE
    }
  }

  private writeLog(entry: Record<string, unknown>): void {
    try {
      this.logFn(entry)
    } catch {
      // Never crash on logging failures.
    }
  }

  private setState(patch: Partial<UpdateStatePayload>): UpdateStatePayload {
    this.state = {
      ...this.state,
      ...patch
    }
    this.onStateChange?.(this.getState())
    return this.getState()
  }

  private async persistLastCheckedAt(iso: string): Promise<void> {
    try {
      await updateUpdateSettings(this.userDataDir, { lastCheckedAt: iso })
    } catch {
      // Do not fail update flow if settings persistence temporarily fails.
    }
  }

  private async ensureInitialized(): Promise<void> {
    if (this.initialized) {
      return
    }
    this.initialized = true
    try {
      const prefs = await readUpdateSettings(this.userDataDir)
      this.state = {
        ...this.state,
        autoCheck: prefs.autoCheck,
        lastCheckedAt: prefs.lastCheckedAt
      }
    } catch {
      // Keep safe defaults.
    }
  }

  private async ensureProvider(): Promise<UpdaterProvider> {
    if (!this.provider) {
      this.provider = await this.providerFactory()
      this.provider.autoDownload = false
      this.provider.autoInstallOnAppQuit = false
    }
    if (!this.listenersAttached) {
      this.listenersAttached = true
      this.provider.on('checking-for-update', this.handleChecking)
      this.provider.on('update-available', this.handleAvailable)
      this.provider.on('update-not-available', this.handleNotAvailable)
      this.provider.on('download-progress', this.handleProgress)
      this.provider.on('update-downloaded', this.handleDownloaded)
      this.provider.on('error', this.handleError)
    }
    return this.provider
  }

  getState(): UpdateStatePayload {
    return { ...this.state }
  }

  async loadState(): Promise<UpdateStatePayload> {
    await this.ensureInitialized()
    return this.getState()
  }

  async setAutoCheck(autoCheck: boolean): Promise<UpdateStatePayload> {
    await this.ensureInitialized()
    const saved = await updateUpdateSettings(this.userDataDir, { autoCheck })
    return this.setState({ autoCheck: saved.autoCheck })
  }

  async maybeAutoCheckOnStartup(): Promise<UpdateStatePayload> {
    await this.ensureInitialized()
    if (!this.isPackaged) {
      return this.getState()
    }
    if (!this.state.autoCheck) {
      return this.getState()
    }
    if (this.state.lastCheckedAt) {
      const lastMs = Date.parse(this.state.lastCheckedAt)
      if (Number.isFinite(lastMs) && this.now() - lastMs < AUTO_CHECK_INTERVAL_MS) {
        return this.getState()
      }
    }
    return this.checkForUpdates({ silent: true })
  }

  async checkForUpdates(options: { silent?: boolean } = {}): Promise<UpdateStatePayload> {
    const silent = options.silent === true
    await this.ensureInitialized()

    if (!this.isPackaged) {
      // Dev mode reports a calm neutral idle state, never an error state.
      return this.setState({
        status: 'idle',
        progressPercent: null,
        message: DEV_MODE_UPDATE_MESSAGE
      })
    }

    if (this.state.status === 'downloading' || this.state.status === 'ready') {
      return this.getState()
    }

    if (this.checkInFlight) {
      return this.checkInFlight
    }

    const run = async (): Promise<UpdateStatePayload> => {
      this.silentCheckInFlight = silent
      if (!silent) {
        this.setState({
          status: 'checking',
          progressPercent: null,
          message: null
        })
      }

      try {
        const provider = await this.ensureProvider()
        await provider.checkForUpdates()
      } catch (err) {
        const friendly = formatUpdaterError(err)
        this.writeLog({
          event: 'update_check_failed',
          silent,
          error: err instanceof Error ? err.message : String(err)
        })
        if (silent) {
          // Do not update lastCheckedAt and do not show an error on silent startup check.
          if (this.state.status === 'checking') {
            this.setState({ status: 'idle', message: null })
          }
        } else {
          // Do not update lastCheckedAt on a failed check.
          this.setState({
            status: 'error',
            progressPercent: null,
            message: friendly
          })
        }
      } finally {
        this.silentCheckInFlight = false
      }
      return this.getState()
    }

    this.checkInFlight = run().finally(() => {
      this.checkInFlight = null
    })
    return this.checkInFlight
  }

  async downloadUpdate(): Promise<UpdateActionResult> {
    await this.ensureInitialized()
    if (!this.isPackaged) {
      return {
        ok: false,
        state: this.setState({ status: 'idle', message: DEV_MODE_UPDATE_MESSAGE }),
        error: DEV_MODE_UPDATE_MESSAGE
      }
    }
    if (this.state.status !== 'available') {
      return {
        ok: false,
        state: this.getState(),
        error: 'No update is currently available to download.'
      }
    }
    if (this.downloadInFlight) {
      return this.downloadInFlight
    }

    const run = async (): Promise<UpdateActionResult> => {
      this.setState({ status: 'downloading', progressPercent: 0, message: null })
      try {
        const provider = await this.ensureProvider()
        await provider.downloadUpdate()
        if (this.state.status !== 'ready') {
          this.setState({ status: 'ready', progressPercent: 100, message: null })
        }
        return { ok: true, state: this.getState(), error: null }
      } catch (err) {
        const friendly = formatUpdaterError(err)
        this.writeLog({
          event: 'update_download_failed',
          error: err instanceof Error ? err.message : String(err)
        })
        this.setState({
          status: 'error',
          progressPercent: null,
          message: friendly
        })
        return { ok: false, state: this.getState(), error: friendly }
      }
    }

    this.downloadInFlight = run().finally(() => {
      this.downloadInFlight = null
    })
    return this.downloadInFlight
  }

  async installUpdate(): Promise<UpdateActionResult> {
    await this.ensureInitialized()
    if (!this.isPackaged) {
      return {
        ok: false,
        state: this.setState({ status: 'idle', message: DEV_MODE_UPDATE_MESSAGE }),
        error: DEV_MODE_UPDATE_MESSAGE
      }
    }
    if (this.state.status !== 'ready') {
      return {
        ok: false,
        state: this.getState(),
        error: 'Download the update before restarting to install.'
      }
    }

    let currentSession: PracticeSessionSnapshot | null
    try {
      currentSession = this.getCurrentSession()
    } catch {
      currentSession = null
    }
    const blockReason = getInstallBlockReason(currentSession)
    if (blockReason) {
      this.writeLog({
        event: 'update_install_blocked_session',
        reason: blockReason
      })
      return {
        ok: false,
        state: this.setState({ message: blockReason }),
        error: blockReason
      }
    }

    if (this.hasOpenDatabase()) {
      let snapshotOk: boolean
      try {
        snapshotOk = await this.createPreUpdateSnapshot()
      } catch (err) {
        this.writeLog({
          event: 'update_pre_snapshot_failed',
          error: err instanceof Error ? err.message : String(err)
        })
        snapshotOk = false
      }
      if (!snapshotOk) {
        const message =
          'Could not create a safety backup of your database. Update install was cancelled.'
        return {
          ok: false,
          state: this.setState({ message }),
          error: message
        }
      }
    }

    // Flush session/settings and close DB cleanly BEFORE handing off to quitAndInstall.
    try {
      await this.prepareForInstallQuit()
    } catch (err) {
      const message = 'Could not close the database cleanly. Update install was cancelled.'
      this.writeLog({
        event: 'update_prepare_quit_failed',
        error: err instanceof Error ? err.message : String(err)
      })
      return {
        ok: false,
        state: this.setState({ message }),
        error: message
      }
    }

    this.writeLog({
      event: 'update_install_starting',
      currentVersion: this.currentVersion,
      availableVersion: this.state.availableVersion
    })

    const provider = await this.ensureProvider()
    provider.quitAndInstall(true, true)
    return { ok: true, state: this.getState(), error: null }
  }

  dispose(): void {
    if (!this.provider || !this.listenersAttached) {
      return
    }
    this.provider.removeListener('checking-for-update', this.handleChecking)
    this.provider.removeListener('update-available', this.handleAvailable)
    this.provider.removeListener('update-not-available', this.handleNotAvailable)
    this.provider.removeListener('download-progress', this.handleProgress)
    this.provider.removeListener('update-downloaded', this.handleDownloaded)
    this.provider.removeListener('error', this.handleError)
    this.listenersAttached = false
  }
}
