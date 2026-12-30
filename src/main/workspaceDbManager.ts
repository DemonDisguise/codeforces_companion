import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {
  computeDatabaseFingerprint,
  createSnapshot,
  findExistingWorkspaceDatabaseCandidates,
  getDatabasePath,
  initializeWorkspaceDatabase,
  listManualBackups,
  listSnapshots,
  normalizeWorkspacePathForDb,
  readDatabaseMeta,
  reconcilePendingJournal,
  restoreDatabaseFromFile,
  restoreSnapshotFile,
  type DatabaseContext,
  type ManualBackupInfo,
  type SnapshotInfo,
  type WorkspaceDbOpenResult
} from '../database'
import type { DatabaseInfoPayload, StartupRecoveryReport, WorkspaceStatus } from '../shared/ipc'
import { ReconcileManager } from './reconcileManager'
import { ReportService } from './reportService'
import { SessionManager } from './sessionManager'
import {
  flushSettingsWrites,
  getActiveWorkspaceEntry,
  readSettingsSafe,
  updateSettings,
  upsertWorkspaceRegistryEntry,
  type WorkspaceRegistryEntry
} from './settings'
import { validateWorkspacePath } from './workspace'

const EMPTY_RECOVERY: StartupRecoveryReport = { reconciledCount: 0, items: [] }

function getFileSizeSafe(filePath: string | null): number {
  if (!filePath) return 0
  try {
    return fs.statSync(filePath).size
  } catch {
    return 0
  }
}

export class WorkspaceDbManager {
  private readonly userDataDir: string
  private readonly throttleMs?: number
  private readonly appVersion: string
  private currentWorkspacePath: string | null = null
  private currentWorkspaceId: string | null = null
  private dbContext: DatabaseContext | null = null
  private lastOpenMeta: WorkspaceDbOpenResult | null = null
  private lastSnapshotFingerprint: string | null = null
  private reconcileManager: ReconcileManager | null = null
  private readonly sessionManager = new SessionManager()
  private readonly reportService = new ReportService()
  private startupRecovery: StartupRecoveryReport = EMPTY_RECOVERY
  private loggedLegacyDb = false

  constructor(userDataDir: string, options: { throttleMs?: number; appVersion?: string } = {}) {
    this.userDataDir = userDataDir
    this.throttleMs = options.throttleMs
    this.appVersion = options.appVersion ?? '0.1.0'
  }

  private appendLog(entry: Record<string, unknown>): void {
    try {
      const logsDir = path.join(this.userDataDir, 'logs')
      fs.mkdirSync(logsDir, { recursive: true })
      const logFile = path.join(logsDir, 'companion.log')
      const line = `${JSON.stringify({
        timestamp: new Date().toISOString(),
        pid: process.pid,
        ...entry
      })}\n`
      fs.appendFileSync(logFile, line, 'utf8')
    } catch {
      // Never block app startup if log file cannot be written.
    }
  }

  getDatabaseInfo(): DatabaseInfoPayload {
    const meta = this.lastOpenMeta
    const ctx = this.dbContext
    const duplicateDbPaths = meta?.otherCandidatePaths ?? []
    const duplicateDbWarning =
      duplicateDbPaths.length > 0
        ? `Other database ${duplicateDbPaths.length === 1 ? 'file exists' : 'files exist'} for this workspace (${duplicateDbPaths.map((p) => path.basename(p)).join(', ')}). Nothing was deleted.`
        : null

    let problemCount = meta?.problemCount ?? 0
    let submissionCount = meta?.submissionCount ?? 0
    let importCompletedAt = meta?.importCompletedAt ?? null
    if (ctx && ctx.db.isOpen) {
      try {
        const pRow = ctx.db.prepare('SELECT COUNT(*) AS count FROM problems;').get() as
          { count?: number } | undefined
        problemCount = typeof pRow?.count === 'number' ? pRow.count : problemCount
        submissionCount = ctx.submissions.count()
        importCompletedAt = readDatabaseMeta(ctx.db)?.importCompletedAt ?? importCompletedAt
      } catch {
        // Keep lastOpenMeta fallback if DB is closing.
      }
    }

    const snapshots =
      this.currentWorkspaceId !== null
        ? listSnapshots(this.userDataDir, this.currentWorkspaceId)
        : []
    const lastSnapshotAt = snapshots[0]?.createdAt ?? null

    return {
      dbPath: ctx?.dbPath ?? null,
      workspaceId: this.currentWorkspaceId,
      canonicalKey: meta?.canonicalKey ?? null,
      existedBefore: meta?.existedBefore ?? false,
      schemaVersion: meta?.schemaVersionAfter ?? null,
      problemCount,
      submissionCount,
      fileSizeBytes: getFileSizeSafe(ctx?.dbPath ?? null),
      journalMode: meta?.journalMode ?? null,
      importCompletedAt,
      lastSnapshotAt,
      adoptedFromPath: meta?.adoptedFromPath ?? null,
      duplicateDbPaths,
      duplicateDbWarning
    }
  }

  listSnapshots(): SnapshotInfo[] {
    if (!this.currentWorkspaceId) return []
    return listSnapshots(this.userDataDir, this.currentWorkspaceId)
  }

  listManualBackups(): ManualBackupInfo[] {
    if (!this.currentWorkspaceId) return []
    return listManualBackups(this.userDataDir, this.currentWorkspaceId)
  }

  getUserDataDir(): string {
    return this.userDataDir
  }

  getAppVersion(): string {
    return this.appVersion
  }

  async createSnapshotIfNeeded(reason = 'auto'): Promise<SnapshotInfo | null> {
    if (!this.dbContext || !this.dbContext.db.isOpen || !this.currentWorkspaceId) {
      return null
    }
    const fingerprint = computeDatabaseFingerprint(this.dbContext.db)
    const existing = listSnapshots(this.userDataDir, this.currentWorkspaceId)
    if (existing.length > 0 && this.lastSnapshotFingerprint === fingerprint && reason === 'auto') {
      return null
    }
    const snap = await createSnapshot(
      this.dbContext.db,
      this.userDataDir,
      this.currentWorkspaceId,
      reason
    )
    this.lastSnapshotFingerprint = fingerprint
    this.appendLog({
      event: 'db_snapshot_created',
      workspaceId: this.currentWorkspaceId,
      reason,
      snapshotId: snap.id,
      fileSizeBytes: snap.fileSizeBytes,
      problemCount: snap.problemCount,
      submissionCount: snap.submissionCount
    })
    return snap
  }

  async createSafetySnapshot(reason: string): Promise<SnapshotInfo | null> {
    if (!this.dbContext || !this.dbContext.db.isOpen || !this.currentWorkspaceId) {
      return null
    }
    const snap = await createSnapshot(
      this.dbContext.db,
      this.userDataDir,
      this.currentWorkspaceId,
      reason
    )
    this.lastSnapshotFingerprint = computeDatabaseFingerprint(this.dbContext.db)
    this.appendLog({
      event: 'db_snapshot_created',
      workspaceId: this.currentWorkspaceId,
      reason,
      snapshotId: snap.id,
      fileSizeBytes: snap.fileSizeBytes,
      problemCount: snap.problemCount,
      submissionCount: snap.submissionCount
    })
    return snap
  }

  async restoreSnapshot(snapshotId: string): Promise<{
    safetySnapshot: SnapshotInfo | null
    restoredFrom: SnapshotInfo
  }> {
    if (!this.currentWorkspaceId || !this.currentWorkspacePath || !this.dbContext) {
      throw new Error('No active workspace database to restore.')
    }
    const workspaceId = this.currentWorkspaceId
    const workspacePath = this.currentWorkspacePath
    const targetDbPath = this.dbContext.dbPath

    // Stop reconciliation before replacing the database file.
    this.reconcileManager?.reset()
    this.reconcileManager = null

    const result = await restoreSnapshotFile({
      userDataDir: this.userDataDir,
      workspaceId,
      snapshotId,
      targetDbPath,
      currentDb: this.dbContext.db
    })

    this.dbContext = null
    this.lastOpenMeta = null
    this.lastSnapshotFingerprint = null

    this.appendLog({
      event: 'db_snapshot_restored',
      workspaceId,
      targetDbPath,
      restoredFromId: result.restoredFrom.id,
      safetySnapshotId: result.safetySnapshot?.id ?? null
    })

    await this.activateWorkspace(workspacePath)
    return result
  }

  async restoreFromFile(
    sourceFilePath: string,
    maxSchemaVersion: number,
    options: { allowAdoptWhenFresh?: boolean } = {}
  ): Promise<{
    safetySnapshot: SnapshotInfo | null
    sourceFilePath: string
    schemaVersion: number
    problemCount: number
    sessionCount: number
    adoptedWorkspaceId: string | null
  }> {
    if (!this.currentWorkspaceId || !this.currentWorkspacePath || !this.dbContext) {
      throw new Error('No active workspace database to restore.')
    }
    const workspaceId = this.currentWorkspaceId
    const workspacePath = this.currentWorkspacePath
    const targetDbPath = this.dbContext.dbPath
    const canonicalKey = normalizeWorkspacePathForDb(workspacePath)

    // Validate before stopping reconciliation or closing the active DB.
    const result = await restoreDatabaseFromFile({
      userDataDir: this.userDataDir,
      workspaceId,
      expectedCanonicalPath: canonicalKey,
      allowAdoptWhenFresh: options.allowAdoptWhenFresh,
      sourceFilePath,
      targetDbPath,
      maxSchemaVersion,
      currentDb: this.dbContext.db
    })

    // If we adopted the backup's workspace_id on a fresh DB, update settings.json atomically
    // before reopening so the registry matches meta.workspace_id.
    if (result.adoptedWorkspaceId && result.adoptedWorkspaceId !== workspaceId) {
      const adoptedId = result.adoptedWorkspaceId
      await updateSettings(this.userDataDir, (current) => {
        const nextWorkspaces = current.workspaces.map((entry) =>
          entry.id === workspaceId || entry.canonicalKey === canonicalKey
            ? { ...entry, id: adoptedId, lastOpenedAt: new Date().toISOString() }
            : entry
        )
        return {
          ...current,
          activeId: adoptedId,
          workspaces: nextWorkspaces
        }
      })
    }

    this.reconcileManager?.reset()
    this.reconcileManager = null
    this.dbContext = null
    this.lastOpenMeta = null
    this.lastSnapshotFingerprint = null

    this.appendLog({
      event: 'db_backup_restored',
      workspaceId: result.adoptedWorkspaceId ?? workspaceId,
      previousWorkspaceId: workspaceId,
      adoptedWorkspaceId: result.adoptedWorkspaceId,
      targetDbPath,
      sourceFilePath: result.sourceFilePath,
      safetySnapshotId: result.safetySnapshot?.id ?? null
    })

    await this.activateWorkspace(workspacePath)
    return result
  }

  private logLegacyDatabaseIfPresent(): void {
    if (this.loggedLegacyDb) {
      return
    }
    const legacyPath = getDatabasePath(this.userDataDir)
    if (fs.existsSync(legacyPath)) {
      this.loggedLegacyDb = true
      console.info(
        `[db] Legacy single-file database detected at "${legacyPath}" and left untouched.`
      )
    }
  }

  getDbContext(): DatabaseContext | null {
    return this.dbContext
  }

  requireDbContext(): DatabaseContext {
    if (!this.dbContext) {
      throw new Error('Workspace database is not initialized. Select a workspace first.')
    }
    return this.dbContext
  }

  getWorkspacePath(): string | null {
    return this.currentWorkspacePath
  }

  getWorkspaceId(): string | null {
    return this.currentWorkspaceId
  }

  getReconcileManager(): ReconcileManager | null {
    return this.reconcileManager
  }

  getSessionManager(): SessionManager {
    return this.sessionManager
  }

  getReportService(): ReportService {
    return this.reportService
  }

  getStartupRecovery(): StartupRecoveryReport {
    return this.startupRecovery
  }

  async initializeOnStartup(): Promise<WorkspaceStatus> {
    this.logLegacyDatabaseIfPresent()
    const readResult = await readSettingsSafe(this.userDataDir)

    this.appendLog({
      event: 'app_startup',
      userDataDir: this.userDataDir,
      settingsStatus: readResult.status,
      settingsError: readResult.error,
      registry: readResult.settings.workspaces.map((w) => ({
        id: w.id,
        dbFile: w.dbFile
      })),
      activeId: readResult.settings.activeId
    })

    if (readResult.status === 'error') {
      // Never silently reset to onboarding when settings.json exists but cannot be read/parsed.
      this.close()
      return {
        state: 'missing',
        path: path.join(this.userDataDir, 'settings.json'),
        reason: `Could not read settings.json (${readResult.error ?? 'corrupt file'}). Your database files were not touched.`
      }
    }

    const active = getActiveWorkspaceEntry(readResult.settings)
    if (!active) {
      this.close()
      return { state: 'unconfigured' }
    }

    const validation = await validateWorkspacePath(active.path)
    if (!validation.ok) {
      this.close()
      return {
        state: 'missing',
        path: active.path,
        reason: validation.reason
      }
    }

    await this.activateWorkspace(validation.path)
    return {
      state: 'ready',
      path: validation.path
    }
  }

  async getWorkspaceStatus(): Promise<WorkspaceStatus> {
    const readResult = await readSettingsSafe(this.userDataDir)
    if (readResult.status === 'error') {
      return {
        state: 'missing',
        path: path.join(this.userDataDir, 'settings.json'),
        reason: `Could not read settings.json (${readResult.error ?? 'corrupt file'}). Your database files were not touched.`
      }
    }

    const active = getActiveWorkspaceEntry(readResult.settings)
    if (!active) {
      return { state: 'unconfigured' }
    }

    const validation = await validateWorkspacePath(active.path)
    if (!validation.ok) {
      return {
        state: 'missing',
        path: active.path,
        reason: validation.reason
      }
    }

    if (
      !this.dbContext ||
      !this.currentWorkspacePath ||
      normalizeWorkspacePathForDb(this.currentWorkspacePath) !==
        normalizeWorkspacePathForDb(validation.path)
    ) {
      await this.activateWorkspace(validation.path)
    }

    return {
      state: 'ready',
      path: validation.path
    }
  }

  async activateWorkspace(workspacePath: string): Promise<{
    dbContext: DatabaseContext
    reconcileManager: ReconcileManager
    startupRecovery: StartupRecoveryReport
  }> {
    const validation = await validateWorkspacePath(workspacePath)
    if (!validation.ok) {
      throw new Error(validation.reason)
    }

    const resolvedPath = validation.path
    const canonicalKey = normalizeWorkspacePathForDb(resolvedPath)

    // 1. Stop reconciliation and close the current DB cleanly before opening the next one.
    await this.closeAsync()

    // 2. Read settings and refuse if unreadable; otherwise resolve or adopt registry entry
    // and flush settings.json BEFORE opening or creating any database.
    const readResult = await readSettingsSafe(this.userDataDir)
    if (readResult.status === 'error') {
      throw new Error(
        `Refusing to activate workspace: settings.json is unreadable (${readResult.error ?? 'corrupt file'}). Your database files were not touched.`
      )
    }

    const existingEntry =
      readResult.settings.workspaces.find((w) => w.canonicalKey === canonicalKey) ?? null
    const nowIso = new Date().toISOString()

    let candidateId = existingEntry?.id ?? null
    let candidateDbFile = existingEntry?.dbFile ?? null
    let preAdoptedPath: string | null = null

    if (!existingEntry) {
      const candidates = findExistingWorkspaceDatabaseCandidates(this.userDataDir, canonicalKey)
      if (candidates.length > 0) {
        const chosen = candidates[0]
        candidateId = chosen.workspaceId ?? randomUUID()
        candidateDbFile = path.basename(chosen.dbPath)
        preAdoptedPath = chosen.dbPath
      } else {
        candidateId = randomUUID()
        candidateDbFile = `${candidateId}.db`
      }
    }

    const preOpenEntry: WorkspaceRegistryEntry = {
      id: candidateId!,
      path: resolvedPath,
      canonicalKey,
      dbFile: candidateDbFile!,
      createdAt: existingEntry?.createdAt ?? nowIso,
      lastOpenedAt: nowIso
    }
    await updateSettings(this.userDataDir, (current) =>
      upsertWorkspaceRegistryEntry(current, preOpenEntry, true)
    )

    // 3. Open DB (adopting any existing matching DB IN PLACE by meta.workspace_id or meta.canonical_path).
    let nextDb: Awaited<ReturnType<typeof initializeWorkspaceDatabase>>
    try {
      nextDb = await initializeWorkspaceDatabase(this.userDataDir, resolvedPath, {
        workspaceId: preOpenEntry.id,
        dbFile: preOpenEntry.dbFile,
        appVersion: this.appVersion
      })
    } catch (err) {
      this.appendLog({
        event: 'db_open_failed',
        workspaceId: preOpenEntry.id,
        rawWorkspacePath: workspacePath,
        resolvedWorkspacePath: resolvedPath,
        canonicalKey,
        dbFile: preOpenEntry.dbFile,
        error: err instanceof Error ? err.message : String(err)
      })
      throw err
    }

    const resolvedDbFile = path.basename(nextDb.dbPath)
    const resolvedWorkspaceId = nextDb.openMeta.workspaceId
    if (!nextDb.openMeta.adoptedFromPath && preAdoptedPath) {
      nextDb.openMeta.adoptedFromPath = preAdoptedPath
    }

    const dbDirDiag = (() => {
      try {
        const d = path.join(this.userDataDir, 'databases')
        return fs.existsSync(d) ? fs.readdirSync(d) : ['(no-dir)']
      } catch (e) {
        return [String(e)]
      }
    })()

    this.appendLog({
      event: 'db_opened',
      dbDirBeforeOpen: dbDirDiag,
      workspaceId: resolvedWorkspaceId,
      canonicalKey: nextDb.openMeta.canonicalKey,
      dbPath: nextDb.dbPath,
      dbFile: resolvedDbFile,
      fileSizeBytes: nextDb.openMeta.fileSizeBytes,
      existedBefore: nextDb.openMeta.existedBefore,
      schemaVersionBefore: nextDb.openMeta.schemaVersionBefore,
      schemaVersionAfter: nextDb.openMeta.schemaVersionAfter,
      journalMode: nextDb.openMeta.journalMode,
      problemCount: nextDb.openMeta.problemCount,
      submissionCount: nextDb.openMeta.submissionCount,
      importCompletedAt: nextDb.openMeta.importCompletedAt,
      adoptedFromPath: nextDb.openMeta.adoptedFromPath,
      otherCandidatePaths: nextDb.openMeta.otherCandidatePaths
    })

    if (nextDb.openMeta.adoptedFromPath) {
      console.info(
        `[db] Adopted existing database "${nextDb.openMeta.adoptedFromPath}" for workspace "${nextDb.openMeta.canonicalKey}" without renaming.`
      )
    }
    if (nextDb.openMeta.otherCandidatePaths.length > 0) {
      console.warn(
        `[db] Multiple databases found for workspace "${nextDb.openMeta.canonicalKey}". Keeping all untouched: ${nextDb.openMeta.otherCandidatePaths.join(', ')}`
      )
    }

    try {
      // 4. Update registry entry if adoption resolved a different ID/file.
      if (
        resolvedWorkspaceId !== preOpenEntry.id ||
        resolvedDbFile !== preOpenEntry.dbFile ||
        nextDb.openMeta.canonicalKey !== preOpenEntry.canonicalKey
      ) {
        const entry: WorkspaceRegistryEntry = {
          id: resolvedWorkspaceId,
          path: resolvedPath,
          canonicalKey: nextDb.openMeta.canonicalKey,
          dbFile: resolvedDbFile,
          createdAt: existingEntry?.createdAt ?? nowIso,
          lastOpenedAt: nowIso
        }
        await updateSettings(this.userDataDir, (current) =>
          upsertWorkspaceRegistryEntry(current, entry, true)
        )
      }

      // 5. Run journal recovery only for this workspace's DB.
      const recovery = await reconcilePendingJournal({
        db: nextDb.db,
        problemsRepo: nextDb.problems,
        statusHistoryRepo: nextDb.statusHistory,
        operationJournalRepo: nextDb.operationJournal,
        workspacePath: resolvedPath
      })

      const manager = new ReconcileManager(nextDb, this.throttleMs)
      this.dbContext = nextDb
      this.lastOpenMeta = nextDb.openMeta
      this.currentWorkspacePath = resolvedPath
      this.currentWorkspaceId = resolvedWorkspaceId
      this.startupRecovery = recovery
      this.reconcileManager = manager
      this.sessionManager.onWorkspaceActivated(nextDb)
      this.reportService.attachWorkspace(resolvedPath, nextDb)
      // Non-blocking: refresh today's report on startup/activation without delaying DB open.
      void this.reportService.regenerateTodayOnStartup().catch(() => undefined)

      // 6. Take a snapshot after open if data exists and changed since last snapshot.
      if (nextDb.openMeta.problemCount > 0 || nextDb.openMeta.submissionCount > 0) {
        await this.createSnapshotIfNeeded('open').catch(() => null)
      }

      await manager.run({ clearIgnored: true }).catch(() => null)

      return {
        dbContext: nextDb,
        reconcileManager: manager,
        startupRecovery: recovery
      }
    } catch (err) {
      nextDb.close()
      throw err
    }
  }

  async closeAsync(): Promise<void> {
    await flushSettingsWrites().catch(() => undefined)
    this.close()
  }

  close(): void {
    this.sessionManager.stop()
    this.reportService.attachWorkspace(null, null)
    this.reconcileManager?.reset()
    this.reconcileManager = null

    if (this.dbContext) {
      const dbPath = this.dbContext.dbPath
      const workspaceId = this.currentWorkspaceId
      const schemaVersion = this.lastOpenMeta?.schemaVersionAfter ?? null
      const existedBefore = this.lastOpenMeta?.existedBefore ?? false
      let problemCount = this.lastOpenMeta?.problemCount ?? 0
      let submissionCount = this.lastOpenMeta?.submissionCount ?? 0
      try {
        if (this.dbContext.db.isOpen) {
          const pRow = this.dbContext.db
            .prepare('SELECT COUNT(*) AS count FROM problems;')
            .get() as { count?: number } | undefined
          problemCount = typeof pRow?.count === 'number' ? pRow.count : problemCount
          submissionCount = this.dbContext.submissions.count()
        }
      } catch {
        // Ignore read errors during shutdown.
      }

      this.dbContext.close()

      this.appendLog({
        event: 'db_closed',
        workspaceId,
        dbPath,
        fileSizeBytes: getFileSizeSafe(dbPath),
        schemaVersion,
        problemCount,
        submissionCount,
        existedBefore
      })
    }

    this.dbContext = null
    this.lastOpenMeta = null
    this.lastSnapshotFingerprint = null
    this.currentWorkspacePath = null
    this.currentWorkspaceId = null
    this.startupRecovery = EMPTY_RECOVERY
  }
}
