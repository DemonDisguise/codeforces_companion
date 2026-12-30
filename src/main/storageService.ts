import { randomUUID } from 'node:crypto'
import * as fsPromises from 'node:fs/promises'
import path from 'node:path'
import { isPathInsideWorkspace, validateReportsFolderName, withLockedFileRetry } from '../core'
import {
  buildExportPayload,
  BUILTIN_MIGRATIONS,
  clearApiCache,
  createDocumentsBackup,
  getApiCacheStats,
  getDocumentsBackupsDir,
  getManualBackupsDir,
  getSnapshotsDir,
  isWorkspaceDbFresh,
  listAllUserBackups,
  listDocumentsBackups,
  listManualBackups,
  normalizeWorkspacePathForDb,
  readDatabaseMeta,
  runFullIntegrityCheck,
  validateRestoreCandidateFile,
  type ClearApiCacheResult,
  type FullIntegrityCheckResult,
  type ManualBackupInfo,
  type RestoreCandidateValidation
} from '../database'
import { deleteAllAppDataInUserData, type DeleteAllAppDataResult } from './appDataReset'
import { LOG_RETENTION_DAYS, pruneOldDiagnosticLogs, type LogPruneResult } from './logPruning'
import { flushSettingsWrites } from './settings'
import type { WorkspaceDbManager } from './workspaceDbManager'

export interface StorageOverview {
  dbPath: string | null
  dbSizeBytes: number
  snapshotsSizeBytes: number
  snapshotsCount: number
  manualBackupsSizeBytes: number
  manualBackupsCount: number
  lastManualBackupAt: string | null
  apiCacheCatalogueRows: number
  apiCacheApproxBytes: number
  lastCatalogueSyncAt: string | null
  lastSubmissionsSyncAt: string | null
  reportsSizeBytes: number
  reportsFolderPath: string | null
  logsSizeBytes: number
  schemaVersion: number | null
  workspaceId: string | null
  journalMode: string | null
  problemCount: number
  sessionCount: number
  submissionCount: number
  logRetentionDays: number
}

export function getMaxSupportedSchemaVersion(): number {
  return BUILTIN_MIGRATIONS.reduce((max, m) => Math.max(max, m.version), 0)
}

async function computeDirectorySizeSafe(dirPath: string, rootReal?: string): Promise<number> {
  let st
  try {
    st = await fsPromises.lstat(dirPath)
  } catch {
    return 0
  }
  if (st.isSymbolicLink() || !st.isDirectory()) {
    return 0
  }

  let resolved: string
  try {
    resolved = await fsPromises.realpath(dirPath)
  } catch {
    return 0
  }

  if (rootReal && !isPathInsideWorkspace(rootReal, resolved)) {
    return 0
  }

  let total = 0
  let entries: string[]
  try {
    entries = await fsPromises.readdir(resolved)
  } catch {
    return 0
  }

  for (const name of entries) {
    const childPath = path.join(resolved, name)
    let childStat
    try {
      childStat = await fsPromises.lstat(childPath)
    } catch {
      continue
    }
    if (childStat.isSymbolicLink()) {
      continue
    }
    if (childStat.isDirectory()) {
      total += await computeDirectorySizeSafe(childPath, rootReal ?? resolved)
    } else if (childStat.isFile()) {
      total += childStat.size
    }
  }
  return total
}

async function getFileSizeSafe(filePath: string | null): Promise<number> {
  if (!filePath) return 0
  try {
    const st = await fsPromises.stat(filePath)
    return st.isFile() ? st.size : 0
  } catch {
    return 0
  }
}

export async function writeExportFileAtomically(
  destinationPath: string,
  jsonContent: string
): Promise<void> {
  const dir = path.dirname(destinationPath)
  await fsPromises.mkdir(dir, { recursive: true })
  const base = path.basename(destinationPath)
  const tempPath = path.join(dir, `.export-${process.pid}-${Date.now()}-${randomUUID()}-${base}`)
  let renamed = false

  try {
    const handle = await fsPromises.open(tempPath, 'w')
    try {
      await handle.writeFile(jsonContent, 'utf8')
      await handle.sync()
    } finally {
      await handle.close()
    }

    await withLockedFileRetry(() => fsPromises.rename(tempPath, destinationPath), [50, 100, 200])
    renamed = true
  } finally {
    if (!renamed) {
      try {
        await fsPromises.unlink(tempPath)
      } catch {
        // Best-effort cleanup of temp file.
      }
    }
  }
}

export class StorageService {
  private readonly workspaceDbManager: WorkspaceDbManager
  private readonly getDocumentsDir: () => string
  private busy = false

  constructor(
    workspaceDbManager: WorkspaceDbManager,
    options: { getDocumentsDir?: () => string } = {}
  ) {
    this.workspaceDbManager = workspaceDbManager
    this.getDocumentsDir = options.getDocumentsDir ?? (() => '')
  }

  getDocumentsBackupDirPath(): string {
    const docsDir = this.getDocumentsDir()
    return docsDir ? getDocumentsBackupsDir(docsDir) : ''
  }

  private async runExclusive<T>(fn: () => Promise<T>): Promise<T> {
    if (this.busy) {
      throw new Error('Another storage operation is already running. Please wait for it to finish.')
    }
    this.busy = true
    try {
      return await fn()
    } finally {
      this.busy = false
    }
  }

  async getOverview(): Promise<StorageOverview> {
    const userDataDir = this.workspaceDbManager.getUserDataDir()
    const dbInfo = this.workspaceDbManager.getDatabaseInfo()
    const ctx = this.workspaceDbManager.getDbContext()
    const workspaceId = this.workspaceDbManager.getWorkspaceId()
    const workspacePath = this.workspaceDbManager.getWorkspacePath()

    const dbSizeBytes = await getFileSizeSafe(dbInfo.dbPath)
    const snapshotsSizeBytes = workspaceId
      ? await computeDirectorySizeSafe(getSnapshotsDir(userDataDir, workspaceId))
      : 0
    const snapshots = workspaceId ? this.workspaceDbManager.listSnapshots() : []

    const docsDir = this.getDocumentsDir()
    const docsBackups = listDocumentsBackups(docsDir)
    const legacyBackups = workspaceId ? listManualBackups(userDataDir, workspaceId) : []
    const allBackups = listAllUserBackups(docsDir, userDataDir, workspaceId)
    const docsSizeBytes = docsDir
      ? await computeDirectorySizeSafe(getDocumentsBackupsDir(docsDir))
      : 0
    const legacySizeBytes = workspaceId
      ? await computeDirectorySizeSafe(getManualBackupsDir(userDataDir, workspaceId))
      : 0
    const manualBackupsSizeBytes = docsSizeBytes + legacySizeBytes
    const manualBackupsCount = docsBackups.length + legacyBackups.length
    const lastManualBackupAt = allBackups[0]?.createdAt ?? null

    const logsSizeBytes = await computeDirectorySizeSafe(path.join(userDataDir, 'logs'))

    let apiCacheCatalogueRows = 0
    let apiCacheApproxBytes = 0
    let lastCatalogueSyncAt: string | null = null
    let lastSubmissionsSyncAt: string | null = null
    let sessionCount = 0

    if (ctx && ctx.db.isOpen) {
      const cacheStats = getApiCacheStats(ctx.db)
      apiCacheCatalogueRows = cacheStats.catalogueRowCount
      apiCacheApproxBytes = cacheStats.approxBytes
      lastCatalogueSyncAt = cacheStats.lastCatalogueSyncAt
      lastSubmissionsSyncAt = cacheStats.lastSubmissionsSyncAt
      try {
        const sRow = ctx.db.prepare('SELECT COUNT(*) AS count FROM practice_sessions;').get() as
          { count?: number } | undefined
        sessionCount = typeof sRow?.count === 'number' ? sRow.count : 0
      } catch {
        sessionCount = 0
      }
    }

    let reportsSizeBytes = 0
    let reportsFolderPath: string | null = null
    if (workspacePath && ctx && ctx.db.isOpen) {
      try {
        const prefs = this.workspaceDbManager.getReportService().getPrefs()
        const folderCheck = validateReportsFolderName(prefs.folderName)
        if (folderCheck.ok) {
          const wsReal = await fsPromises.realpath(workspacePath)
          const candidate = path.join(wsReal, folderCheck.folderName)
          if (isPathInsideWorkspace(wsReal, candidate)) {
            reportsFolderPath = candidate
            reportsSizeBytes = await computeDirectorySizeSafe(candidate, wsReal)
          }
        }
      } catch {
        reportsSizeBytes = 0
      }
    }

    return {
      dbPath: dbInfo.dbPath,
      dbSizeBytes,
      snapshotsSizeBytes,
      snapshotsCount: snapshots.length,
      manualBackupsSizeBytes,
      manualBackupsCount,
      lastManualBackupAt,
      apiCacheCatalogueRows,
      apiCacheApproxBytes,
      lastCatalogueSyncAt,
      lastSubmissionsSyncAt,
      reportsSizeBytes,
      reportsFolderPath,
      logsSizeBytes,
      schemaVersion: dbInfo.schemaVersion,
      workspaceId: dbInfo.workspaceId,
      journalMode: dbInfo.journalMode,
      problemCount: dbInfo.problemCount,
      sessionCount,
      submissionCount: dbInfo.submissionCount,
      logRetentionDays: LOG_RETENTION_DAYS
    }
  }

  async backupNow(): Promise<ManualBackupInfo> {
    return this.runExclusive(async () => {
      const ctx = this.workspaceDbManager.requireDbContext()
      const workspacePath = this.workspaceDbManager.getWorkspacePath()
      const folderName = workspacePath ? path.basename(workspacePath) : 'workspace'
      const docsDir = this.getDocumentsDir()
      return await createDocumentsBackup(ctx.db, docsDir, folderName)
    })
  }

  listBackups(): ManualBackupInfo[] {
    return listAllUserBackups(
      this.getDocumentsDir(),
      this.workspaceDbManager.getUserDataDir(),
      this.workspaceDbManager.getWorkspaceId()
    )
  }

  resolveManualBackupPath(backupId: string): string {
    const backups = this.listBackups()
    const found = backups.find((b) => b.id === backupId)
    if (!found) {
      throw new Error(`Backup "${backupId}" was not found.`)
    }
    return found.filePath
  }

  validateRestoreTarget(input: {
    backupId?: string
    filePath?: string
  }): RestoreCandidateValidation {
    const workspaceId = this.workspaceDbManager.getWorkspaceId()
    const workspacePath = this.workspaceDbManager.getWorkspacePath()
    const ctx = this.workspaceDbManager.getDbContext()
    if (!workspaceId || !workspacePath || !ctx || !ctx.db.isOpen) {
      throw new Error('No active workspace is open.')
    }
    const targetPath = input.backupId
      ? this.resolveManualBackupPath(input.backupId)
      : input.filePath
    if (!targetPath) {
      throw new Error('No backup file was specified.')
    }
    const allowAdoptWhenFresh = isWorkspaceDbFresh(ctx.db)
    const expectedCanonicalPath = normalizeWorkspacePathForDb(workspacePath)
    return validateRestoreCandidateFile(targetPath, {
      expectedWorkspaceId: workspaceId,
      expectedCanonicalPath,
      allowAdoptWhenFresh,
      maxSchemaVersion: getMaxSupportedSchemaVersion()
    })
  }

  async restore(input: { backupId?: string; filePath?: string }): Promise<{
    safetySnapshotId: string | null
    sourceFilePath: string
    schemaVersion: number
    problemCount: number
    sessionCount: number
    adoptedWorkspaceId: string | null
  }> {
    return this.runExclusive(async () => {
      const ctx = this.workspaceDbManager.requireDbContext()
      const sourceFilePath = input.backupId
        ? this.resolveManualBackupPath(input.backupId)
        : input.filePath
      if (!sourceFilePath) {
        throw new Error('No backup file was specified.')
      }
      const allowAdoptWhenFresh = isWorkspaceDbFresh(ctx.db)
      const result = await this.workspaceDbManager.restoreFromFile(
        sourceFilePath,
        getMaxSupportedSchemaVersion(),
        { allowAdoptWhenFresh }
      )
      return {
        safetySnapshotId: result.safetySnapshot?.id ?? null,
        sourceFilePath: result.sourceFilePath,
        schemaVersion: result.schemaVersion,
        problemCount: result.problemCount,
        sessionCount: result.sessionCount,
        adoptedWorkspaceId: result.adoptedWorkspaceId
      }
    })
  }

  async runIntegrityCheck(): Promise<FullIntegrityCheckResult> {
    return this.runExclusive(async () => {
      const ctx = this.workspaceDbManager.requireDbContext()
      return runFullIntegrityCheck(ctx.db)
    })
  }

  async clearApiCache(options: { clearSubmissions?: boolean } = {}): Promise<ClearApiCacheResult> {
    return this.runExclusive(async () => {
      const ctx = this.workspaceDbManager.requireDbContext()
      await this.workspaceDbManager.createSafetySnapshot('pre-clear-cache').catch(() => null)
      return clearApiCache(ctx.db, options)
    })
  }

  async exportData(options: { destinationPath: string; includeSubmissions?: boolean }): Promise<{
    filePath: string
    bytesWritten: number
    problemCount: number
    sessionCount: number
  }> {
    return this.runExclusive(async () => {
      const ctx = this.workspaceDbManager.requireDbContext()
      const meta = readDatabaseMeta(ctx.db)
      const payload = buildExportPayload(ctx.db, {
        includeSubmissions: Boolean(options.includeSubmissions),
        appVersion: this.workspaceDbManager.getAppVersion(),
        workspaceId: meta?.workspaceId ?? this.workspaceDbManager.getWorkspaceId()
      })
      const jsonContent = `${JSON.stringify(payload, null, 2)}\n`
      await writeExportFileAtomically(options.destinationPath, jsonContent)
      return {
        filePath: options.destinationPath,
        bytesWritten: Buffer.byteLength(jsonContent, 'utf8'),
        problemCount: payload.problems.length,
        sessionCount: payload.sessions.length
      }
    })
  }

  async clearOldLogs(): Promise<LogPruneResult> {
    return this.runExclusive(async () => {
      return await pruneOldDiagnosticLogs(this.workspaceDbManager.getUserDataDir())
    })
  }

  async deleteAllAppData(
    options: { saveBackupFirst?: boolean } = {}
  ): Promise<DeleteAllAppDataResult & { backupPath: string | null; backupError: string | null }> {
    return this.runExclusive(async () => {
      const userDataDir = this.workspaceDbManager.getUserDataDir()
      const workspacePath = this.workspaceDbManager.getWorkspacePath()
      let backupPath: string | null = null

      if (options.saveBackupFirst) {
        const ctx = this.workspaceDbManager.getDbContext()
        if (!ctx || !ctx.db.isOpen) {
          return {
            removedPaths: [],
            skippedLinks: [],
            errors: ['Cannot create backup because no workspace database is open.'],
            backupPath: null,
            backupError: 'Cannot create backup because no workspace database is open.'
          }
        }
        try {
          const folderName = workspacePath ? path.basename(workspacePath) : 'workspace'
          const saved = await createDocumentsBackup(ctx.db, this.getDocumentsDir(), folderName)
          backupPath = saved.filePath
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          return {
            removedPaths: [],
            skippedLinks: [],
            errors: [message],
            backupPath: null,
            backupError: message
          }
        }
      }

      // Flush settings writes and close the database cleanly before removing anything.
      await flushSettingsWrites().catch(() => undefined)
      await this.workspaceDbManager.closeAsync()
      const result = await deleteAllAppDataInUserData(userDataDir, { workspacePath })
      return { ...result, backupPath, backupError: null }
    })
  }
}
