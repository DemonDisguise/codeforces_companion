import { randomUUID } from 'node:crypto'
import { copyFile, mkdir, open, readFile, rename } from 'node:fs/promises'
import path from 'node:path'
import {
  clampOverlayOpacity,
  defaultOverlaySettings,
  defaultReminderSettings,
  normalizeReminderSettings,
  type OverlaySettings,
  type ReminderSettings
} from '../core'
import type { SettingsRepository } from '../database'

export interface WorkspaceRegistryEntry {
  id: string
  path: string
  canonicalKey: string
  dbFile: string
  createdAt: string
  lastOpenedAt: string
}

export interface UpdateSettings {
  autoCheck: boolean
  lastCheckedAt: string | null
}

export interface AppSettings {
  version: 2
  activeId: string | null
  cfHandle: string | null
  workspaces: WorkspaceRegistryEntry[]
  overlay?: OverlaySettings
  updates?: UpdateSettings
  reminders?: ReminderSettings
  oneDriveNoticeDismissed?: boolean
  ignoredFoldersDismissedSignature?: string | null
}

export type SettingsReadStatus = 'ok' | 'missing' | 'recovered-bak' | 'error'

export interface SettingsReadResult {
  status: SettingsReadStatus
  settings: AppSettings
  error: string | null
}

export const WORKSPACE_PATH_SETTING_KEY = 'workspacePath'
const SETTINGS_FILENAME = 'settings.json'
const SETTINGS_BAK_FILENAME = 'settings.json.bak'
const SETTINGS_WRITE_MAX_RETRIES = 4

export function getSettingsFilePath(userDataDir: string): string {
  return path.join(userDataDir, SETTINGS_FILENAME)
}

export function getSettingsBackupFilePath(userDataDir: string): string {
  return path.join(userDataDir, SETTINGS_BAK_FILENAME)
}

export function defaultUpdateSettings(): UpdateSettings {
  return {
    autoCheck: true,
    lastCheckedAt: null
  }
}

function normalizeUpdateSettings(raw: unknown): UpdateSettings {
  const defaults = defaultUpdateSettings()
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return defaults
  }
  const rec = raw as Record<string, unknown>
  const autoCheck = typeof rec.autoCheck === 'boolean' ? rec.autoCheck : defaults.autoCheck
  const lastCheckedAt =
    typeof rec.lastCheckedAt === 'string' &&
    rec.lastCheckedAt.trim().length > 0 &&
    Number.isFinite(Date.parse(rec.lastCheckedAt))
      ? rec.lastCheckedAt.trim()
      : null
  return { autoCheck, lastCheckedAt }
}

export function emptySettings(): AppSettings {
  return {
    version: 2,
    activeId: null,
    cfHandle: null,
    workspaces: [],
    overlay: defaultOverlaySettings(),
    updates: defaultUpdateSettings(),
    reminders: defaultReminderSettings(),
    oneDriveNoticeDismissed: false,
    ignoredFoldersDismissedSignature: null
  }
}

function normalizeOverlaySettings(raw: unknown): OverlaySettings {
  const defaults = defaultOverlaySettings()
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return defaults
  }
  const rec = raw as Record<string, unknown>
  const x = typeof rec.x === 'number' && Number.isFinite(rec.x) ? Math.round(rec.x) : null
  const y = typeof rec.y === 'number' && Number.isFinite(rec.y) ? Math.round(rec.y) : null
  const opacity = clampOverlayOpacity(rec.opacity)
  const pinOverlay = typeof rec.pinOverlay === 'boolean' ? rec.pinOverlay : defaults.pinOverlay
  const pauseShortcut =
    typeof rec.pauseShortcut === 'string' && rec.pauseShortcut.trim().length > 0
      ? rec.pauseShortcut.trim()
      : defaults.pauseShortcut
  return { x, y, opacity, pinOverlay, pauseShortcut }
}

function normalizeHandle(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  return trimmed.length > 0 ? trimmed : null
}

function normalizeRegistryEntry(raw: unknown): WorkspaceRegistryEntry | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return null
  }
  const rec = raw as Record<string, unknown>
  if (
    typeof rec.id !== 'string' ||
    rec.id.trim().length === 0 ||
    typeof rec.path !== 'string' ||
    rec.path.trim().length === 0 ||
    typeof rec.canonicalKey !== 'string' ||
    rec.canonicalKey.trim().length === 0 ||
    typeof rec.dbFile !== 'string' ||
    rec.dbFile.trim().length === 0
  ) {
    return null
  }
  const now = new Date().toISOString()
  return {
    id: rec.id.trim(),
    path: rec.path.trim(),
    canonicalKey: rec.canonicalKey.trim(),
    dbFile: path.basename(rec.dbFile.trim()),
    createdAt: typeof rec.createdAt === 'string' && rec.createdAt.trim() ? rec.createdAt : now,
    lastOpenedAt:
      typeof rec.lastOpenedAt === 'string' && rec.lastOpenedAt.trim() ? rec.lastOpenedAt : now
  }
}

function normalizeCanonicalKey(
  workspacePath: string,
  caseInsensitive: boolean = process.platform === 'win32'
): string {
  let normalized = path.resolve(workspacePath).replace(/\\/g, '/')
  if (/^[A-Za-z]:\/+$/.test(normalized)) {
    normalized = `${normalized.slice(0, 2)}/`
  } else if (/^\/+$/.test(normalized)) {
    normalized = '/'
  } else {
    normalized = normalized.replace(/\/+$/, '')
  }
  return caseInsensitive ? normalized.toLowerCase() : normalized
}

export function normalizeSettingsPayload(raw: unknown): AppSettings | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return null
  }
  const record = raw as Record<string, unknown>

  // v2 registry shape
  if (record.version === 2 || Array.isArray(record.workspaces)) {
    const workspaces: WorkspaceRegistryEntry[] = []
    if (Array.isArray(record.workspaces)) {
      for (const item of record.workspaces) {
        const entry = normalizeRegistryEntry(item)
        if (entry) {
          workspaces.push(entry)
        }
      }
    }
    const activeIdRaw = typeof record.activeId === 'string' ? record.activeId.trim() : ''
    const activeId =
      activeIdRaw.length > 0 && workspaces.some((w) => w.id === activeIdRaw) ? activeIdRaw : null
    return {
      version: 2,
      activeId,
      cfHandle: normalizeHandle(record.cfHandle),
      workspaces,
      overlay: normalizeOverlaySettings(record.overlay),
      updates: normalizeUpdateSettings(record.updates),
      reminders: normalizeReminderSettings(record.reminders),
      oneDriveNoticeDismissed: record.oneDriveNoticeDismissed === true,
      ignoredFoldersDismissedSignature:
        typeof record.ignoredFoldersDismissedSignature === 'string' &&
        record.ignoredFoldersDismissedSignature.length > 0
          ? record.ignoredFoldersDismissedSignature
          : null
    }
  }

  // Legacy v1 shape: { workspacePath, cfHandle }
  const workspacePath =
    typeof record.workspacePath === 'string' && record.workspacePath.trim().length > 0
      ? record.workspacePath.trim()
      : null
  const cfHandle = normalizeHandle(record.cfHandle)

  if (workspacePath) {
    const id = randomUUID()
    const now = new Date().toISOString()
    return {
      version: 2,
      activeId: id,
      cfHandle,
      workspaces: [
        {
          id,
          path: workspacePath,
          canonicalKey: normalizeCanonicalKey(workspacePath),
          // dbFile will be reconciled/adopted on activation without renaming any existing file.
          dbFile: `${id}.db`,
          createdAt: now,
          lastOpenedAt: now
        }
      ],
      overlay: normalizeOverlaySettings(record.overlay),
      updates: normalizeUpdateSettings(record.updates),
      reminders: normalizeReminderSettings(record.reminders)
    }
  }

  if ('workspacePath' in record || 'cfHandle' in record) {
    return {
      version: 2,
      activeId: null,
      cfHandle,
      workspaces: [],
      overlay: normalizeOverlaySettings(record.overlay),
      updates: normalizeUpdateSettings(record.updates),
      reminders: normalizeReminderSettings(record.reminders)
    }
  }

  return null
}

export function getActiveWorkspaceEntry(settings: AppSettings): WorkspaceRegistryEntry | null {
  if (!settings.activeId) return null
  return settings.workspaces.find((w) => w.id === settings.activeId) ?? null
}

// Serialize all writes in-process so concurrent updates cannot clobber each other.
let writeQueue: Promise<void> = Promise.resolve()

async function renameWithRetry(src: string, dest: string): Promise<void> {
  let lastErr: unknown
  for (let attempt = 0; attempt <= SETTINGS_WRITE_MAX_RETRIES; attempt += 1) {
    try {
      await rename(src, dest)
      return
    } catch (err) {
      lastErr = err
      const code = (err as NodeJS.ErrnoException)?.code
      if (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES') {
        throw err
      }
      if (attempt < SETTINGS_WRITE_MAX_RETRIES) {
        await new Promise((resolve) => setTimeout(resolve, 25 * (attempt + 1)))
      }
    }
  }
  throw lastErr
}

/**
 * Reads settings.json safely with .bak fallback.
 * Never silently resets workspace on read/parse error when files exist.
 */
export async function readSettingsSafe(userDataDir: string): Promise<SettingsReadResult> {
  const filePath = getSettingsFilePath(userDataDir)
  const bakPath = getSettingsBackupFilePath(userDataDir)

  let primaryError: string | null
  try {
    const content = await readFile(filePath, 'utf8')
    const parsed: unknown = JSON.parse(content)
    const normalized = normalizeSettingsPayload(parsed)
    if (normalized) {
      return { status: 'ok', settings: normalized, error: null }
    }
    primaryError = 'settings.json has an unrecognized structure.'
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code
    if (code === 'ENOENT') {
      // Check if a backup exists even though primary is missing.
      try {
        const bakContent = await readFile(bakPath, 'utf8')
        const bakParsed: unknown = JSON.parse(bakContent)
        const bakNormalized = normalizeSettingsPayload(bakParsed)
        if (bakNormalized) {
          return { status: 'recovered-bak', settings: bakNormalized, error: null }
        }
      } catch {
        // Neither primary nor valid backup exists.
      }
      return { status: 'missing', settings: emptySettings(), error: null }
    }
    primaryError = err instanceof Error ? err.message : String(err)
  }

  // Primary exists but was unreadable or corrupt; try settings.json.bak.
  try {
    const bakContent = await readFile(bakPath, 'utf8')
    const bakParsed: unknown = JSON.parse(bakContent)
    const bakNormalized = normalizeSettingsPayload(bakParsed)
    if (bakNormalized) {
      return {
        status: 'recovered-bak',
        settings: bakNormalized,
        error: primaryError
      }
    }
  } catch {
    // Backup unavailable or invalid too.
  }

  return {
    status: 'error',
    settings: emptySettings(),
    error: primaryError ?? 'Failed to read settings.json and settings.json.bak.'
  }
}

/**
 * Compatibility wrapper returning the normalized AppSettings object.
 */
export async function readSettings(userDataDir: string): Promise<AppSettings> {
  const result = await readSettingsSafe(userDataDir)
  return result.settings
}

/**
 * Writes settings atomically (write + fsync + close, backup existing, rename).
 */
async function writeSettingsInternal(userDataDir: string, settings: AppSettings): Promise<void> {
  await mkdir(userDataDir, { recursive: true })
  const filePath = getSettingsFilePath(userDataDir)
  const bakPath = getSettingsBackupFilePath(userDataDir)
  const tempPath = path.join(userDataDir, `settings.${process.pid}.${Date.now()}.tmp.json`)

  const normalized: AppSettings = {
    version: 2,
    activeId:
      settings.activeId && settings.workspaces.some((w) => w.id === settings.activeId)
        ? settings.activeId
        : null,
    cfHandle: normalizeHandle(settings.cfHandle),
    workspaces: settings.workspaces
      .map((w) => normalizeRegistryEntry(w))
      .filter((w): w is WorkspaceRegistryEntry => w !== null),
    overlay: normalizeOverlaySettings(settings.overlay),
    updates: normalizeUpdateSettings(settings.updates),
    reminders: normalizeReminderSettings(settings.reminders),
    oneDriveNoticeDismissed: settings.oneDriveNoticeDismissed === true,
    ignoredFoldersDismissedSignature:
      typeof settings.ignoredFoldersDismissedSignature === 'string' &&
      settings.ignoredFoldersDismissedSignature.length > 0
        ? settings.ignoredFoldersDismissedSignature
        : null
  }

  const payload = `${JSON.stringify(normalized, null, 2)}\n`
  const handle = await open(tempPath, 'w')
  try {
    await handle.writeFile(payload, 'utf8')
    await handle.sync()
  } finally {
    await handle.close()
  }

  // Best-effort copy of the existing settings.json to settings.json.bak before replacing.
  try {
    const existingRaw = await readFile(filePath, 'utf8')
    const parsed: unknown = JSON.parse(existingRaw)
    if (normalizeSettingsPayload(parsed)) {
      await copyFile(filePath, bakPath)
    }
  } catch {
    // Ignore if settings.json does not exist or is currently corrupt.
  }

  await renameWithRetry(tempPath, filePath)
}

/**
 * Atomically persists global settings to `settings.json` (temp file + fsync + rename)
 * and keeps the previous valid file at `settings.json.bak`.
 */
export async function writeSettings(userDataDir: string, settings: AppSettings): Promise<void> {
  const next = writeQueue.then(
    () => writeSettingsInternal(userDataDir, settings),
    () => writeSettingsInternal(userDataDir, settings)
  )
  writeQueue = next.catch(() => undefined)
  await next
}

export async function flushSettingsWrites(): Promise<void> {
  await writeQueue
}

export async function updateSettings(
  userDataDir: string,
  updater: (current: AppSettings) => AppSettings
): Promise<AppSettings> {
  const runUpdate = async (): Promise<AppSettings> => {
    const currentResult = await readSettingsSafe(userDataDir)
    if (currentResult.status === 'error') {
      throw new Error(
        `Refusing to overwrite unreadable settings.json: ${currentResult.error ?? 'unknown error'}`
      )
    }
    const updated = updater(currentResult.settings)
    await writeSettingsInternal(userDataDir, updated)
    return updated
  }

  const next = writeQueue.then(runUpdate, runUpdate)
  writeQueue = next.then(
    () => undefined,
    () => undefined
  )
  return await next
}

export function upsertWorkspaceRegistryEntry(
  settings: AppSettings,
  entry: WorkspaceRegistryEntry,
  setActive = true
): AppSettings {
  const idx = settings.workspaces.findIndex(
    (w) => w.id === entry.id || w.canonicalKey === entry.canonicalKey
  )
  const nextWorkspaces = [...settings.workspaces]
  if (idx >= 0) {
    nextWorkspaces[idx] = {
      ...nextWorkspaces[idx],
      ...entry,
      id: nextWorkspaces[idx].id,
      dbFile: nextWorkspaces[idx].dbFile,
      createdAt: nextWorkspaces[idx].createdAt
    }
    const keptId = nextWorkspaces[idx].id
    return {
      ...settings,
      activeId: setActive ? keptId : settings.activeId,
      workspaces: nextWorkspaces
    }
  }
  nextWorkspaces.push(entry)
  return {
    ...settings,
    activeId: setActive ? entry.id : settings.activeId,
    workspaces: nextWorkspaces
  }
}

export async function readGlobalCfHandle(userDataDir: string): Promise<string | null> {
  const result = await readSettingsSafe(userDataDir)
  return result.settings.cfHandle
}

export async function writeGlobalCfHandle(
  userDataDir: string,
  cfHandle: string | null
): Promise<string | null> {
  const normalizedHandle = normalizeHandle(cfHandle)
  await updateSettings(userDataDir, (current) => ({
    ...current,
    cfHandle: normalizedHandle
  }))
  return normalizedHandle
}

export async function readOverlaySettings(userDataDir: string): Promise<OverlaySettings> {
  const result = await readSettingsSafe(userDataDir)
  return normalizeOverlaySettings(result.settings.overlay)
}

/**
 * Updates overlay preferences through the serialized settings.json write queue.
 */
export async function updateOverlaySettings(
  userDataDir: string,
  patch: Partial<OverlaySettings>
): Promise<OverlaySettings> {
  const updated = await updateSettings(userDataDir, (current) => {
    const baseOverlay = normalizeOverlaySettings(current.overlay)
    const merged: OverlaySettings = {
      x: patch.x !== undefined ? patch.x : baseOverlay.x,
      y: patch.y !== undefined ? patch.y : baseOverlay.y,
      opacity: patch.opacity !== undefined ? patch.opacity : baseOverlay.opacity,
      pinOverlay: patch.pinOverlay !== undefined ? patch.pinOverlay : baseOverlay.pinOverlay,
      pauseShortcut:
        patch.pauseShortcut !== undefined ? patch.pauseShortcut : baseOverlay.pauseShortcut
    }
    return {
      ...current,
      overlay: normalizeOverlaySettings(merged)
    }
  })
  return normalizeOverlaySettings(updated.overlay)
}

export async function readUpdateSettings(userDataDir: string): Promise<UpdateSettings> {
  const result = await readSettingsSafe(userDataDir)
  return normalizeUpdateSettings(result.settings.updates)
}

export async function updateUpdateSettings(
  userDataDir: string,
  patch: Partial<UpdateSettings>
): Promise<UpdateSettings> {
  const updated = await updateSettings(userDataDir, (current) => {
    const base = normalizeUpdateSettings(current.updates)
    return {
      ...current,
      updates: normalizeUpdateSettings({
        autoCheck: patch.autoCheck !== undefined ? patch.autoCheck : base.autoCheck,
        lastCheckedAt: patch.lastCheckedAt !== undefined ? patch.lastCheckedAt : base.lastCheckedAt
      })
    }
  })
  return normalizeUpdateSettings(updated.updates)
}

export async function readOneDriveNoticeDismissed(userDataDir: string): Promise<boolean> {
  const result = await readSettingsSafe(userDataDir)
  return result.settings.oneDriveNoticeDismissed === true
}

export async function setOneDriveNoticeDismissed(
  userDataDir: string,
  dismissed: boolean
): Promise<boolean> {
  const updated = await updateSettings(userDataDir, (current) => ({
    ...current,
    oneDriveNoticeDismissed: dismissed
  }))
  return updated.oneDriveNoticeDismissed === true
}

export async function readIgnoredFoldersDismissedSignature(
  userDataDir: string
): Promise<string | null> {
  const result = await readSettingsSafe(userDataDir)
  return result.settings.ignoredFoldersDismissedSignature ?? null
}

export async function readReminderSettings(userDataDir: string): Promise<ReminderSettings> {
  const result = await readSettingsSafe(userDataDir)
  return normalizeReminderSettings(result.settings.reminders)
}

export async function updateReminderSettings(
  userDataDir: string,
  patch: Partial<ReminderSettings>
): Promise<ReminderSettings> {
  const updated = await updateSettings(userDataDir, (current) => {
    const base = normalizeReminderSettings(current.reminders)
    const merged: ReminderSettings = {
      enabled: patch.enabled !== undefined ? patch.enabled : base.enabled,
      time: patch.time !== undefined ? patch.time : base.time,
      skipIfPractised:
        patch.skipIfPractised !== undefined ? patch.skipIfPractised : base.skipIfPractised,
      lastFiredLocalDate:
        patch.lastFiredLocalDate !== undefined ? patch.lastFiredLocalDate : base.lastFiredLocalDate
    }
    return {
      ...current,
      reminders: normalizeReminderSettings(merged)
    }
  })
  return normalizeReminderSettings(updated.reminders)
}

export async function setIgnoredFoldersDismissedSignature(
  userDataDir: string,
  signature: string | null
): Promise<string | null> {
  const updated = await updateSettings(userDataDir, (current) => ({
    ...current,
    ignoredFoldersDismissedSignature: signature
  }))
  return updated.ignoredFoldersDismissedSignature ?? null
}

/**
 * One-time import of `workspacePath` from legacy `userData/settings.json` into SQLite `settings`.
 * Leaves `settings.json` untouched on disk.
 */
export async function importWorkspacePathFromSettingsJson(
  userDataDir: string,
  settingsRepo: SettingsRepository
): Promise<string | null> {
  const existing = settingsRepo.get<string>(WORKSPACE_PATH_SETTING_KEY)
  if (typeof existing === 'string' && existing.trim().length > 0) {
    return existing
  }

  const readResult = await readSettingsSafe(userDataDir)
  const active = getActiveWorkspaceEntry(readResult.settings)
  if (active?.path) {
    settingsRepo.set(WORKSPACE_PATH_SETTING_KEY, active.path)
    return active.path
  }

  return null
}
