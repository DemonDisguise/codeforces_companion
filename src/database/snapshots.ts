import { existsSync, readdirSync, statSync } from 'node:fs'
import { copyFile, mkdir, rename, rm, unlink } from 'node:fs/promises'
import path from 'node:path'
import { backup, DatabaseSync } from 'node:sqlite'
import { DEFAULT_DATABASES_DIR } from './connection'
import { validateRestoreCandidateFile } from './storage'

export interface SnapshotInfo {
  id: string
  filePath: string
  createdAt: string
  fileSizeBytes: number
  problemCount: number
  submissionCount: number
  reason: string | null
}

export interface ManualBackupInfo {
  id: string
  filePath: string
  createdAt: string
  fileSizeBytes: number
  problemCount: number
  sessionCount: number
  submissionCount: number
  schemaVersion: number
  location: 'documents' | 'app-data'
  workspaceFolderName: string | null
}

export const DOCUMENTS_BACKUP_FOLDER_NAME = 'Codeforces Companion Backups'
export const MAX_LISTED_BACKUPS = 30

const KEEP_LATEST_COUNT = 5
const KEEP_DAILY_DAYS = 7
const SNAPSHOT_FILE_RE = /^(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z)(?:-(.+))?\.db$/
const MANUAL_BACKUP_FILE_RE = /^backup-(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z)\.db$/
const DOCS_BACKUP_FILE_RE =
  /^Companion backup (.+) (\d{4}-\d{2}-\d{2}) (\d{2})-(\d{2})(?: \(\d+\))?\.db$/i

export function getSnapshotsDir(userDataDir: string, workspaceId: string): string {
  return path.join(userDataDir, DEFAULT_DATABASES_DIR, 'snapshots', workspaceId)
}

export function getManualBackupsDir(userDataDir: string, workspaceId: string): string {
  return path.join(userDataDir, 'backups', workspaceId)
}

export function getDocumentsBackupsDir(documentsDir: string): string {
  return path.join(documentsDir, DOCUMENTS_BACKUP_FOLDER_NAME)
}

export function sanitizeBackupFolderLabel(workspaceFolderName: string): string {
  const cleaned = workspaceFolderName
    .replace(/[^A-Za-z0-9 ._()-]+/g, ' ')
    .replace(/[()]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 64)
  return cleaned.length > 0 ? cleaned : 'workspace'
}

export function formatDocumentsBackupFilename(
  workspaceFolderName: string,
  date: Date = new Date()
): string {
  const label = sanitizeBackupFolderLabel(workspaceFolderName)
  const pad = (n: number): string => String(n).padStart(2, '0')
  const y = date.getFullYear()
  const m = pad(date.getMonth() + 1)
  const d = pad(date.getDate())
  const hh = pad(date.getHours())
  const mm = pad(date.getMinutes())
  return `Companion backup ${label} ${y}-${m}-${d} ${hh}-${mm}.db`
}

function formatSnapshotTimestamp(date: Date): string {
  return date.toISOString().replace(/[:.]/g, '-')
}

function parseSnapshotTimestamp(filename: string): { iso: string; reason: string | null } | null {
  const match = SNAPSHOT_FILE_RE.exec(filename)
  if (!match) return null
  const raw = match[1]
  // 2026-12-21T00-30-00-123Z -> 2026-12-21T00:30:00.123Z
  const iso = raw.replace(
    /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/,
    '$1T$2:$3:$4.$5Z'
  )
  const parsed = Date.parse(iso)
  if (!Number.isFinite(parsed)) return null
  return { iso, reason: match[2] ?? null }
}

function readSnapshotCounts(filePath: string): {
  problemCount: number
  sessionCount: number
  submissionCount: number
  schemaVersion: number
  canonicalPath: string | null
} {
  let ro: DatabaseSync | null = null
  try {
    ro = new DatabaseSync(filePath, { readOnly: true })
    let problemCount = 0
    let sessionCount = 0
    let submissionCount = 0
    let schemaVersion = 0
    let canonicalPath: string | null = null
    const hasProblems = ro
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'problems';")
      .get()
    if (hasProblems) {
      const row = ro.prepare('SELECT COUNT(*) AS count FROM problems;').get() as
        { count?: number } | undefined
      problemCount = typeof row?.count === 'number' ? row.count : 0
    }
    const hasSessions = ro
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'practice_sessions';")
      .get()
    if (hasSessions) {
      const row = ro.prepare('SELECT COUNT(*) AS count FROM practice_sessions;').get() as
        { count?: number } | undefined
      sessionCount = typeof row?.count === 'number' ? row.count : 0
    }
    const hasSubs = ro
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'submissions';")
      .get()
    if (hasSubs) {
      const row = ro.prepare('SELECT COUNT(*) AS count FROM submissions;').get() as
        { count?: number } | undefined
      submissionCount = typeof row?.count === 'number' ? row.count : 0
    }
    const hasMigrations = ro
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations';")
      .get()
    if (hasMigrations) {
      const row = ro.prepare('SELECT MAX(version) AS version FROM schema_migrations;').get() as
        { version?: number | null } | undefined
      schemaVersion = typeof row?.version === 'number' ? row.version : 0
    }
    const hasMeta = ro
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'meta';")
      .get()
    if (hasMeta) {
      const row = ro.prepare('SELECT canonical_path FROM meta WHERE id = 1;').get() as
        { canonical_path?: string | null } | undefined
      canonicalPath = typeof row?.canonical_path === 'string' ? row.canonical_path : null
    }
    return { problemCount, sessionCount, submissionCount, schemaVersion, canonicalPath }
  } catch {
    return {
      problemCount: 0,
      sessionCount: 0,
      submissionCount: 0,
      schemaVersion: 0,
      canonicalPath: null
    }
  } finally {
    if (ro?.isOpen) {
      ro.close()
    }
  }
}

export function listSnapshots(userDataDir: string, workspaceId: string): SnapshotInfo[] {
  const dir = getSnapshotsDir(userDataDir, workspaceId)
  if (!existsSync(dir)) {
    return []
  }

  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return []
  }

  const snapshots: SnapshotInfo[] = []
  for (const name of entries) {
    if (!name.toLowerCase().endsWith('.db')) continue
    const fullPath = path.join(dir, name)
    let st
    try {
      st = statSync(fullPath)
      if (!st.isFile()) continue
    } catch {
      continue
    }
    const parsed = parseSnapshotTimestamp(name)
    const createdAt = parsed?.iso ?? st.mtime.toISOString()
    const counts = readSnapshotCounts(fullPath)
    snapshots.push({
      id: name,
      filePath: fullPath,
      createdAt,
      fileSizeBytes: st.size,
      problemCount: counts.problemCount,
      submissionCount: counts.submissionCount,
      reason: parsed?.reason ?? null
    })
  }

  snapshots.sort(
    (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.id.localeCompare(a.id)
  )
  return snapshots
}

/**
 * Selects which snapshot IDs to delete under rotation policy:
 * keep the last 5 snapshots, plus 1 per calendar day (UTC) for the past 7 days.
 */
export function selectSnapshotsToPrune(
  snapshots: readonly SnapshotInfo[],
  nowMs: number = Date.now(),
  keepLatest: number = KEEP_LATEST_COUNT,
  keepDailyDays: number = KEEP_DAILY_DAYS
): SnapshotInfo[] {
  const sorted = [...snapshots].sort(
    (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.id.localeCompare(a.id)
  )
  const kept = new Set<string>()

  // 1. Always keep the latest N.
  for (let i = 0; i < Math.min(keepLatest, sorted.length); i += 1) {
    kept.add(sorted[i].id)
  }

  // 2. Keep 1 (newest) per UTC calendar day for the past keepDailyDays days.
  const cutoffMs = nowMs - keepDailyDays * 24 * 60 * 60 * 1000
  const seenDays = new Set<string>()
  for (const snap of sorted) {
    const ts = Date.parse(snap.createdAt)
    if (!Number.isFinite(ts) || ts < cutoffMs) continue
    const dayKey = new Date(ts).toISOString().slice(0, 10)
    if (!seenDays.has(dayKey)) {
      seenDays.add(dayKey)
      kept.add(snap.id)
    }
  }

  return sorted.filter((s) => !kept.has(s.id))
}

export async function pruneSnapshots(
  userDataDir: string,
  workspaceId: string,
  nowMs: number = Date.now()
): Promise<string[]> {
  const snapshots = listSnapshots(userDataDir, workspaceId)
  const toDelete = selectSnapshotsToPrune(snapshots, nowMs)
  const deletedIds: string[] = []
  for (const snap of toDelete) {
    try {
      await unlink(snap.filePath)
      deletedIds.push(snap.id)
    } catch {
      // Ignore missing or busy snapshot files during rotation.
    }
  }
  return deletedIds
}

function sanitizeReason(reason: string): string {
  return reason
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24)
}

export async function createSnapshot(
  db: DatabaseSync,
  userDataDir: string,
  workspaceId: string,
  reason = 'auto'
): Promise<SnapshotInfo> {
  const dir = getSnapshotsDir(userDataDir, workspaceId)
  await mkdir(dir, { recursive: true })
  const now = new Date()
  const safeReason = sanitizeReason(reason) || 'auto'
  const filename = `${formatSnapshotTimestamp(now)}-${safeReason}.db`
  const filePath = path.join(dir, filename)

  await backup(db, filePath)
  await pruneSnapshots(userDataDir, workspaceId, now.getTime())

  const st = statSync(filePath)
  const counts = readSnapshotCounts(filePath)
  return {
    id: filename,
    filePath,
    createdAt: now.toISOString(),
    fileSizeBytes: st.size,
    problemCount: counts.problemCount,
    submissionCount: counts.submissionCount,
    reason: safeReason
  }
}

export function computeDatabaseFingerprint(db: DatabaseSync): string {
  const countTable = (name: string): number => {
    const exists = db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?;")
      .get(name)
    if (!exists) return 0
    const row = db.prepare(`SELECT COUNT(*) AS count FROM "${name}";`).get() as
      { count?: number } | undefined
    return typeof row?.count === 'number' ? row.count : 0
  }

  let newestSubId = 0
  let lastSyncedAt = ''
  const hasSyncMeta = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sync_meta';")
    .get()
  if (hasSyncMeta) {
    const row = db
      .prepare('SELECT last_synced_at, newest_submission_id FROM sync_meta WHERE id = 1;')
      .get() as { last_synced_at?: string | null; newest_submission_id?: number | null } | undefined
    newestSubId = typeof row?.newest_submission_id === 'number' ? row.newest_submission_id : 0
    lastSyncedAt = typeof row?.last_synced_at === 'string' ? row.last_synced_at : ''
  }

  let catFetchedAt = ''
  const hasCatMeta = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'catalogue_meta';")
    .get()
  if (hasCatMeta) {
    const row = db.prepare('SELECT fetched_at FROM catalogue_meta WHERE id = 1;').get() as
      { fetched_at?: string | null } | undefined
    catFetchedAt = typeof row?.fetched_at === 'string' ? row.fetched_at : ''
  }

  let importCompletedAt = ''
  const hasMeta = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'meta';")
    .get()
  if (hasMeta) {
    const row = db.prepare('SELECT import_completed_at FROM meta WHERE id = 1;').get() as
      { import_completed_at?: string | null } | undefined
    importCompletedAt = typeof row?.import_completed_at === 'string' ? row.import_completed_at : ''
  }

  return JSON.stringify({
    problems: countTable('problems'),
    history: countTable('problem_status_history'),
    submissions: countTable('submissions'),
    rating: countTable('rating_history'),
    catalogue: countTable('catalogue'),
    newestSubId,
    lastSyncedAt,
    catFetchedAt,
    importCompletedAt
  })
}

/**
 * Restores a chosen snapshot into `targetDbPath`.
 * Caller MUST close any active writable connection to `targetDbPath` before invoking,
 * or pass `currentDb` to take a safety snapshot first and close it inside.
 */
export async function restoreSnapshotFile(input: {
  userDataDir: string
  workspaceId: string
  snapshotId: string
  targetDbPath: string
  currentDb?: DatabaseSync | null
}): Promise<{ safetySnapshot: SnapshotInfo | null; restoredFrom: SnapshotInfo }> {
  const snapshots = listSnapshots(input.userDataDir, input.workspaceId)
  const chosen = snapshots.find((s) => s.id === input.snapshotId)
  if (!chosen) {
    throw new Error(`Snapshot "${input.snapshotId}" was not found.`)
  }

  let safetySnapshot: SnapshotInfo | null = null
  if (input.currentDb && input.currentDb.isOpen) {
    safetySnapshot = await createSnapshot(
      input.currentDb,
      input.userDataDir,
      input.workspaceId,
      'pre-restore'
    )
    input.currentDb.close()
  }

  const targetDir = path.dirname(input.targetDbPath)
  await mkdir(targetDir, { recursive: true })
  const tempPath = path.join(targetDir, `restore.${process.pid}.${Date.now()}.tmp.db`)
  await copyFile(chosen.filePath, tempPath)
  try {
    // Clean any stale WAL/SHM sidecars for the target DB before replacing it.
    await rm(`${input.targetDbPath}-wal`, { force: true })
    await rm(`${input.targetDbPath}-shm`, { force: true })
    await rm(`${input.targetDbPath}-journal`, { force: true })
    await rename(tempPath, input.targetDbPath)
  } catch (err) {
    await unlink(tempPath).catch(() => undefined)
    throw err
  }

  return { safetySnapshot, restoredFrom: chosen }
}

/**
 * Creates a manual backup using the SQLite backup API into `<userData>/backups/<workspaceId>/`.
 * Manual backups are never auto-pruned.
 */
export async function createManualBackup(
  db: DatabaseSync,
  userDataDir: string,
  workspaceId: string
): Promise<ManualBackupInfo> {
  const dir = getManualBackupsDir(userDataDir, workspaceId)
  await mkdir(dir, { recursive: true })
  const now = new Date()
  const filename = `backup-${formatSnapshotTimestamp(now)}.db`
  const filePath = path.join(dir, filename)

  await backup(db, filePath)

  const st = statSync(filePath)
  const counts = readSnapshotCounts(filePath)
  return {
    id: filename,
    filePath,
    createdAt: now.toISOString(),
    fileSizeBytes: st.size,
    problemCount: counts.problemCount,
    sessionCount: counts.sessionCount,
    submissionCount: counts.submissionCount,
    schemaVersion: counts.schemaVersion,
    location: 'app-data',
    workspaceFolderName: counts.canonicalPath ? path.basename(counts.canonicalPath) : null
  }
}

/**
 * Creates a user backup in `<documentsDir>/Codeforces Companion Backups/` using the SQLite
 * backup API: writes to a `.partial` file in the same folder, runs `PRAGMA integrity_check`,
 * then atomically renames to the final `.db` filename. Never falls back to app data.
 */
export async function createDocumentsBackup(
  db: DatabaseSync,
  documentsDir: string,
  workspaceFolderName: string,
  now: Date = new Date()
): Promise<ManualBackupInfo> {
  if (!documentsDir || !existsSync(documentsDir)) {
    throw new Error(
      `Documents folder is missing or unavailable (${documentsDir || 'unknown'}). Backup was not saved.`
    )
  }

  const backupDir = getDocumentsBackupsDir(documentsDir)
  try {
    await mkdir(backupDir, { recursive: true })
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err)
    throw new Error(
      `Could not create backups folder in Documents (${backupDir}): ${detail}. Backup was not saved.`,
      { cause: err }
    )
  }

  const baseName = formatDocumentsBackupFilename(workspaceFolderName, now)
  let filename = baseName
  let finalPath = path.join(backupDir, filename)
  let suffix = 2
  while (existsSync(finalPath)) {
    filename = baseName.replace(/\.db$/i, ` (${suffix}).db`)
    finalPath = path.join(backupDir, filename)
    suffix += 1
  }

  const partialPath = `${finalPath}.${process.pid}.${Date.now()}.partial`
  try {
    await backup(db, partialPath)

    // Verify integrity of the .partial backup before renaming into place.
    let ro: DatabaseSync | null = null
    try {
      ro = new DatabaseSync(partialPath, { readOnly: true })
      const rows = ro.prepare('PRAGMA integrity_check;').all() as Array<{
        integrity_check: string
      }>
      const messages = rows.map((r) => String(r.integrity_check))
      if (messages.length !== 1 || messages[0] !== 'ok') {
        throw new Error(`Backup integrity check failed: ${messages[0] ?? 'corrupt database'}.`)
      }
    } finally {
      if (ro?.isOpen) {
        ro.close()
      }
    }

    await rename(partialPath, finalPath)
  } catch (err) {
    await unlink(partialPath).catch(() => undefined)
    const detail = err instanceof Error ? err.message : String(err)
    throw new Error(`Failed to save backup to Documents (${backupDir}): ${detail}`, {
      cause: err
    })
  }

  const st = statSync(finalPath)
  const counts = readSnapshotCounts(finalPath)
  return {
    id: filename,
    filePath: finalPath,
    createdAt: now.toISOString(),
    fileSizeBytes: st.size,
    problemCount: counts.problemCount,
    sessionCount: counts.sessionCount,
    submissionCount: counts.submissionCount,
    schemaVersion: counts.schemaVersion,
    location: 'documents',
    workspaceFolderName: sanitizeBackupFolderLabel(workspaceFolderName)
  }
}

function parseDocumentsBackupMeta(filename: string): {
  createdAt: string | null
  workspaceFolderName: string | null
} {
  const match = DOCS_BACKUP_FILE_RE.exec(filename)
  if (!match) {
    return { createdAt: null, workspaceFolderName: null }
  }
  const [, folderLabel, datePart, hh, mm] = match
  const parsed = Date.parse(`${datePart}T${hh}:${mm}:00`)
  return {
    createdAt: Number.isFinite(parsed) ? new Date(parsed).toISOString() : null,
    workspaceFolderName: folderLabel.trim() || null
  }
}

function parseManualBackupTimestamp(filename: string): string | null {
  const match = MANUAL_BACKUP_FILE_RE.exec(filename)
  if (!match) return null
  const iso = match[1].replace(
    /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/,
    '$1T$2:$3:$4.$5Z'
  )
  return Number.isFinite(Date.parse(iso)) ? iso : null
}

export function listManualBackups(userDataDir: string, workspaceId: string): ManualBackupInfo[] {
  const dir = getManualBackupsDir(userDataDir, workspaceId)
  if (!existsSync(dir)) {
    return []
  }

  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return []
  }

  const backups: ManualBackupInfo[] = []
  for (const name of entries) {
    if (!name.toLowerCase().endsWith('.db')) continue
    const fullPath = path.join(dir, name)
    let st
    try {
      st = statSync(fullPath)
      if (!st.isFile()) continue
    } catch {
      continue
    }
    const createdAt = parseManualBackupTimestamp(name) ?? st.mtime.toISOString()
    const counts = readSnapshotCounts(fullPath)
    backups.push({
      id: name,
      filePath: fullPath,
      createdAt,
      fileSizeBytes: st.size,
      problemCount: counts.problemCount,
      sessionCount: counts.sessionCount,
      submissionCount: counts.submissionCount,
      schemaVersion: counts.schemaVersion,
      location: 'app-data',
      workspaceFolderName: counts.canonicalPath ? path.basename(counts.canonicalPath) : null
    })
  }

  backups.sort(
    (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.id.localeCompare(a.id)
  )
  return backups
}

export function listDocumentsBackups(documentsDir: string): ManualBackupInfo[] {
  if (!documentsDir) return []
  const dir = getDocumentsBackupsDir(documentsDir)
  if (!existsSync(dir)) {
    return []
  }

  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return []
  }

  const backups: ManualBackupInfo[] = []
  for (const name of entries) {
    if (!name.toLowerCase().endsWith('.db')) continue
    const fullPath = path.join(dir, name)
    let st
    try {
      st = statSync(fullPath)
      if (!st.isFile()) continue
    } catch {
      continue
    }
    const parsed = parseDocumentsBackupMeta(name)
    const counts = readSnapshotCounts(fullPath)
    const createdAt = st.mtime.toISOString()
    const folderLabel =
      parsed.workspaceFolderName ??
      (counts.canonicalPath ? path.basename(counts.canonicalPath) : null)
    backups.push({
      id: name,
      filePath: fullPath,
      createdAt: parsed.createdAt ?? createdAt,
      fileSizeBytes: st.size,
      problemCount: counts.problemCount,
      sessionCount: counts.sessionCount,
      submissionCount: counts.submissionCount,
      schemaVersion: counts.schemaVersion,
      location: 'documents',
      workspaceFolderName: folderLabel
    })
  }

  backups.sort(
    (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.id.localeCompare(a.id)
  )
  return backups
}

/**
 * Lists all user backups from `<documentsDir>/Codeforces Companion Backups/` plus any legacy
 * backups in `<userDataDir>/backups/<workspaceId>/` (tagged with location: 'app-data'),
 * sorted newest first and capped at MAX_LISTED_BACKUPS (30).
 */
export function listAllUserBackups(
  documentsDir: string,
  userDataDir: string,
  workspaceId: string | null,
  limit: number = MAX_LISTED_BACKUPS
): ManualBackupInfo[] {
  const docs = listDocumentsBackups(documentsDir)
  const legacy = workspaceId ? listManualBackups(userDataDir, workspaceId) : []
  const combined = [...docs, ...legacy]
  combined.sort(
    (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.id.localeCompare(a.id)
  )
  return combined.slice(0, Math.max(0, limit))
}

/**
 * Validates and restores a database from an arbitrary backup/snapshot file path.
 * 1. Validates SQLite integrity, matching workspace_id (or fresh DB + matching canonical path),
 *    and schemaVersion <= maxSchemaVersion BEFORE touching or closing the current database.
 * 2. Takes a safety snapshot of the current database first.
 * 3. Copies to a temp file beside targetDbPath and atomically renames over targetDbPath.
 * Any failure before rename leaves the current database untouched.
 */
export async function restoreDatabaseFromFile(input: {
  userDataDir: string
  workspaceId: string
  expectedCanonicalPath?: string | null
  allowAdoptWhenFresh?: boolean
  sourceFilePath: string
  targetDbPath: string
  maxSchemaVersion: number
  currentDb?: DatabaseSync | null
}): Promise<{
  safetySnapshot: SnapshotInfo | null
  sourceFilePath: string
  schemaVersion: number
  problemCount: number
  sessionCount: number
  adoptedWorkspaceId: string | null
}> {
  const validation = validateRestoreCandidateFile(input.sourceFilePath, {
    expectedWorkspaceId: input.workspaceId,
    expectedCanonicalPath: input.expectedCanonicalPath,
    allowAdoptWhenFresh: input.allowAdoptWhenFresh,
    maxSchemaVersion: input.maxSchemaVersion
  })
  if (!validation.ok) {
    throw new Error(validation.error ?? 'Selected backup file failed validation.')
  }

  const targetDir = path.dirname(input.targetDbPath)
  await mkdir(targetDir, { recursive: true })
  const tempPath = path.join(targetDir, `restore.${process.pid}.${Date.now()}.tmp.db`)
  await copyFile(input.sourceFilePath, tempPath)

  let safetySnapshot: SnapshotInfo | null = null
  try {
    if (input.currentDb && input.currentDb.isOpen) {
      safetySnapshot = await createSnapshot(
        input.currentDb,
        input.userDataDir,
        input.workspaceId,
        'pre-restore'
      )
      input.currentDb.close()
    }

    // Clean any stale WAL/SHM/journal sidecars for the target DB before replacing it.
    await rm(`${input.targetDbPath}-wal`, { force: true })
    await rm(`${input.targetDbPath}-shm`, { force: true })
    await rm(`${input.targetDbPath}-journal`, { force: true })
    await rename(tempPath, input.targetDbPath)
  } catch (err) {
    await unlink(tempPath).catch(() => undefined)
    throw err
  }

  return {
    safetySnapshot,
    sourceFilePath: input.sourceFilePath,
    schemaVersion: validation.schemaVersion,
    problemCount: validation.problemCount,
    sessionCount: validation.sessionCount,
    adoptedWorkspaceId: validation.willAdoptWorkspaceId ? validation.workspaceId : null
  }
}
