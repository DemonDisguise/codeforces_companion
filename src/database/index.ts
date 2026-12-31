import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  backupDatabase,
  checkIntegrity,
  closeDatabase,
  DEFAULT_DATABASES_DIR,
  DEFAULT_DB_FILENAME,
  getDatabasePath,
  getWorkspaceDatabaseFilename,
  getWorkspaceDatabasePath,
  normalizeWorkspacePathForDb,
  openDatabase,
  withTransaction,
  type IntegrityCheckResult,
  type OpenDatabaseOptions
} from './connection'
import {
  BUILTIN_MIGRATIONS,
  loadMigrationsFromDir,
  runMigrations,
  type MigrationDefinition,
  type MigrationRunResult,
  type RunMigrationsOptions
} from './migrator'
import { addTodoProblem, commitWorkspaceImport } from './importer'
import {
  applyProblemStatusChange,
  previewProblemStatusChange,
  reconcilePendingJournal
} from './classify'
import { CatalogueRepository } from './repositories/catalogueRepo'
import { DailyNotesRepository } from './repositories/dailyNotesRepo'
import { OperationJournalRepository } from './repositories/operationJournalRepo'
import { ProblemsRepository, toProblemListItem } from './repositories/problemsRepo'
import { SessionsRepository } from './repositories/sessionsRepo'
import { SettingsRepository } from './repositories/settingsRepo'
import { StatusHistoryRepository } from './repositories/statusHistoryRepo'
import { SubmissionsRepository } from './repositories/submissionsRepo'
import {
  computeDatabaseFingerprint,
  createDocumentsBackup,
  createManualBackup,
  createSnapshot,
  DOCUMENTS_BACKUP_FOLDER_NAME,
  formatDocumentsBackupFilename,
  getDocumentsBackupsDir,
  getManualBackupsDir,
  getSnapshotsDir,
  listAllUserBackups,
  listDocumentsBackups,
  listManualBackups,
  listSnapshots,
  MAX_LISTED_BACKUPS,
  pruneSnapshots,
  restoreDatabaseFromFile,
  restoreSnapshotFile,
  sanitizeBackupFolderLabel,
  selectSnapshotsToPrune,
  type ManualBackupInfo,
  type SnapshotInfo
} from './snapshots'

export interface DatabaseMeta {
  workspaceId: string
  canonicalPath: string
  createdAt: string
  appVersion: string
  importCompletedAt: string | null
}

export function readDatabaseMeta(db: DatabaseSync): DatabaseMeta | null {
  const exists = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'meta';")
    .get()
  if (!exists) return null
  const row = db
    .prepare(
      'SELECT workspace_id, canonical_path, created_at, app_version, import_completed_at FROM meta WHERE id = 1;'
    )
    .get() as
    | {
        workspace_id: string
        canonical_path: string
        created_at: string
        app_version: string
        import_completed_at: string | null
      }
    | undefined
  if (!row) return null
  return {
    workspaceId: row.workspace_id,
    canonicalPath: row.canonical_path,
    createdAt: row.created_at,
    appVersion: row.app_version,
    importCompletedAt: row.import_completed_at
  }
}

export function ensureDatabaseMeta(
  db: DatabaseSync,
  input: {
    workspaceId: string
    canonicalPath: string
    appVersion: string
    now?: () => string
  }
): DatabaseMeta {
  const existing = readDatabaseMeta(db)
  if (existing) {
    if (existing.workspaceId !== input.workspaceId) {
      throw new Error(
        `Database workspace_id mismatch: expected "${input.workspaceId}", found "${existing.workspaceId}".`
      )
    }
    return existing
  }

  const nowIso = (input.now ?? (() => new Date().toISOString()))()
  // Backfill import_completed_at ONLY for existing databases that already contain problems.
  const countRow = db.prepare('SELECT COUNT(*) AS count FROM problems;').get() as
    { count?: number } | undefined
  const problemCount = typeof countRow?.count === 'number' ? countRow.count : 0
  const importCompletedAt = problemCount > 0 ? nowIso : null

  db.prepare(
    `INSERT INTO meta (id, workspace_id, canonical_path, created_at, app_version, import_completed_at)
     VALUES (1, ?, ?, ?, ?, ?);`
  ).run(input.workspaceId, input.canonicalPath, nowIso, input.appVersion, importCompletedAt)

  return {
    workspaceId: input.workspaceId,
    canonicalPath: input.canonicalPath,
    createdAt: nowIso,
    appVersion: input.appVersion,
    importCompletedAt
  }
}

export function markDatabaseImportCompleted(
  db: DatabaseSync,
  at: string = new Date().toISOString()
): void {
  const exists = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'meta';")
    .get()
  if (!exists) return
  db.prepare(
    'UPDATE meta SET import_completed_at = COALESCE(import_completed_at, ?) WHERE id = 1;'
  ).run(at)
}

export interface DatabaseContext {
  db: DatabaseSync
  dbPath: string
  catalogue: CatalogueRepository
  dailyNotes: DailyNotesRepository
  problems: ProblemsRepository
  statusHistory: StatusHistoryRepository
  operationJournal: OperationJournalRepository
  sessions: SessionsRepository
  settings: SettingsRepository
  submissions: SubmissionsRepository
  checkIntegrity: () => IntegrityCheckResult
  backup: (destinationPath: string) => Promise<number>
  transaction: <T>(fn: () => T) => T
  close: () => void
}

export async function initializeDatabase(
  dbPath: string,
  options: OpenDatabaseOptions & Omit<RunMigrationsOptions, 'dbPath'> = {}
): Promise<DatabaseContext & { migrationResult: MigrationRunResult }> {
  const db = openDatabase(dbPath, options)
  try {
    const migrationResult = await runMigrations(db, {
      dbPath,
      migrationsDir: options.migrationsDir,
      backupsDir: options.backupsDir
    })
    return {
      db,
      dbPath,
      catalogue: new CatalogueRepository(db),
      dailyNotes: new DailyNotesRepository(db),
      problems: new ProblemsRepository(db),
      statusHistory: new StatusHistoryRepository(db),
      operationJournal: new OperationJournalRepository(db),
      sessions: new SessionsRepository(db),
      settings: new SettingsRepository(db),
      submissions: new SubmissionsRepository(db),
      checkIntegrity: () => checkIntegrity(db),
      backup: (destinationPath: string) => backupDatabase(db, destinationPath),
      transaction: <T>(fn: () => T) => withTransaction(db, fn),
      close: () => closeDatabase(db),
      migrationResult
    }
  } catch (err) {
    closeDatabase(db)
    throw err
  }
}

export async function openAndVerifyWorkspaceDatabase(
  dbPath: string,
  workspacePath: string,
  options: OpenDatabaseOptions &
    Omit<RunMigrationsOptions, 'dbPath'> & { caseInsensitive?: boolean } = {}
): Promise<DatabaseContext & { migrationResult: MigrationRunResult }> {
  const normalizedTarget = normalizeWorkspacePathForDb(workspacePath, options.caseInsensitive)
  const ctx = await initializeDatabase(dbPath, options)
  try {
    const storedPath = ctx.settings.get<string>('workspacePath')
    if (typeof storedPath === 'string' && storedPath.trim().length > 0) {
      const normalizedStored = normalizeWorkspacePathForDb(storedPath, options.caseInsensitive)
      if (normalizedStored !== normalizedTarget) {
        throw new Error(
          `Database "${dbPath}" is bound to workspace "${storedPath}" and cannot be opened for "${normalizedTarget}".`
        )
      }
    } else {
      ctx.settings.set('workspacePath', normalizedTarget)
    }
    return ctx
  } catch (err) {
    ctx.close()
    throw err
  }
}

export interface WorkspaceDbCandidate {
  dbPath: string
  workspaceId: string | null
  storedWorkspacePath: string
  problemCount: number
}

export interface WorkspaceDbOpenResult {
  workspaceId: string
  canonicalKey: string
  existedBefore: boolean
  schemaVersionBefore: number
  schemaVersionAfter: number
  problemCount: number
  submissionCount: number
  fileSizeBytes: number
  journalMode: string
  importCompletedAt: string | null
  adoptedFromPath: string | null
  otherCandidatePaths: string[]
}

function readSchemaVersionSafe(dbPath: string): number {
  if (dbPath === ':memory:' || !fs.existsSync(dbPath)) {
    return 0
  }
  let ro: DatabaseSync | null = null
  try {
    ro = new DatabaseSync(dbPath, { readOnly: true })
    const exists = ro
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations';")
      .get()
    if (!exists) return 0
    const row = ro.prepare('SELECT MAX(version) AS version FROM schema_migrations;').get() as
      { version?: number | null } | undefined
    return typeof row?.version === 'number' ? row.version : 0
  } catch {
    return 0
  } finally {
    if (ro?.isOpen) {
      ro.close()
    }
  }
}

export function findExistingWorkspaceDatabaseCandidates(
  userDataDir: string,
  canonicalKey: string,
  options: { workspaceId?: string; caseInsensitive?: boolean; excludePath?: string } = {}
): WorkspaceDbCandidate[] {
  const databasesDir = path.join(userDataDir, DEFAULT_DATABASES_DIR)
  if (!fs.existsSync(databasesDir)) {
    return []
  }

  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(databasesDir, { withFileTypes: true })
  } catch {
    return []
  }

  const excludeNorm = options.excludePath
    ? normalizeWorkspacePathForDb(options.excludePath, options.caseInsensitive)
    : null
  const matches: WorkspaceDbCandidate[] = []

  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.db')) {
      continue
    }
    const candidatePath = path.join(databasesDir, entry.name)
    if (
      excludeNorm &&
      normalizeWorkspacePathForDb(candidatePath, options.caseInsensitive) === excludeNorm
    ) {
      continue
    }

    let ro: DatabaseSync | null = null
    try {
      ro = new DatabaseSync(candidatePath, { readOnly: true })
      const metaExists = ro
        .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'meta';")
        .get()
      if (!metaExists) continue

      const metaRow = ro
        .prepare('SELECT workspace_id, canonical_path FROM meta WHERE id = 1;')
        .get() as { workspace_id?: string; canonical_path?: string } | undefined
      if (!metaRow?.workspace_id || !metaRow?.canonical_path) {
        // A database with no meta row is never treated as the workspace's database.
        continue
      }

      const metaWorkspaceId = metaRow.workspace_id
      const storedPath = metaRow.canonical_path

      const idMatched = Boolean(options.workspaceId && metaWorkspaceId === options.workspaceId)
      const pathMatched = Boolean(
        storedPath &&
        normalizeWorkspacePathForDb(storedPath, options.caseInsensitive) === canonicalKey
      )
      if (!idMatched && !pathMatched) continue

      let problemCount = 0
      const problemsExists = ro
        .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'problems';")
        .get()
      if (problemsExists) {
        const countRow = ro.prepare('SELECT COUNT(*) AS count FROM problems;').get() as
          { count?: number } | undefined
        problemCount = typeof countRow?.count === 'number' ? countRow.count : 0
      }

      matches.push({
        dbPath: candidatePath,
        workspaceId: metaWorkspaceId,
        storedWorkspacePath: storedPath ?? canonicalKey,
        problemCount
      })
    } catch {
      // Never delete or fail on unrelated unreadable DB files during candidate discovery.
    } finally {
      if (ro?.isOpen) {
        ro.close()
      }
    }
  }

  matches.sort((a, b) => {
    if (b.problemCount !== a.problemCount) {
      return b.problemCount - a.problemCount
    }
    return a.dbPath.localeCompare(b.dbPath)
  })
  return matches
}

export async function initializeWorkspaceDatabase(
  userDataDir: string,
  workspacePath: string,
  options: OpenDatabaseOptions &
    Omit<RunMigrationsOptions, 'dbPath'> & {
      caseInsensitive?: boolean
      workspaceId?: string
      dbFile?: string
      appVersion?: string
    } = {}
): Promise<
  DatabaseContext & { migrationResult: MigrationRunResult; openMeta: WorkspaceDbOpenResult }
> {
  const canonicalKey = normalizeWorkspacePathForDb(workspacePath, options.caseInsensitive)
  const explicitDbPath = options.dbFile
    ? path.join(userDataDir, DEFAULT_DATABASES_DIR, path.basename(options.dbFile))
    : getWorkspaceDatabasePath(userDataDir, workspacePath, options.caseInsensitive)
  const explicitExists = fs.existsSync(explicitDbPath)

  const candidates = findExistingWorkspaceDatabaseCandidates(userDataDir, canonicalKey, {
    workspaceId: options.workspaceId,
    caseInsensitive: options.caseInsensitive,
    excludePath: explicitExists ? explicitDbPath : undefined
  })

  let targetDbPath = explicitDbPath
  let existedBefore = explicitExists
  let adoptedFromPath: string | null = null
  let otherCandidatePaths: string[] = candidates.map((c) => c.dbPath)

  if (!explicitExists && candidates.length > 0) {
    // Adopt the existing DB with the most problem records IN PLACE (never rename or move).
    const chosen = candidates[0]
    targetDbPath = chosen.dbPath
    existedBefore = true
    adoptedFromPath = chosen.dbPath
    otherCandidatePaths = candidates.slice(1).map((c) => c.dbPath)
  }

  const schemaVersionBefore = readSchemaVersionSafe(targetDbPath)
  const ctx = await openAndVerifyWorkspaceDatabase(targetDbPath, workspacePath, options)
  try {
    const existingMeta = readDatabaseMeta(ctx.db)
    const workspaceIdToUse =
      adoptedFromPath && existingMeta
        ? existingMeta.workspaceId
        : (options.workspaceId ??
          existingMeta?.workspaceId ??
          (adoptedFromPath ? path.basename(adoptedFromPath, '.db') : canonicalKey))

    const meta = ensureDatabaseMeta(ctx.db, {
      workspaceId: workspaceIdToUse,
      canonicalPath: canonicalKey,
      appVersion: options.appVersion ?? '0.1.0'
    })

    const problemCountRow = ctx.db.prepare('SELECT COUNT(*) AS count FROM problems;').get() as
      { count?: number } | undefined
    const problemCount = typeof problemCountRow?.count === 'number' ? problemCountRow.count : 0

    let submissionCount = 0
    const hasSubs = ctx.db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'submissions';")
      .get()
    if (hasSubs) {
      const subRow = ctx.db.prepare('SELECT COUNT(*) AS count FROM submissions;').get() as
        { count?: number } | undefined
      submissionCount = typeof subRow?.count === 'number' ? subRow.count : 0
    }

    let fileSizeBytes: number
    try {
      fileSizeBytes = fs.statSync(targetDbPath).size
    } catch {
      fileSizeBytes = 0
    }

    const modeRow = ctx.db.prepare('PRAGMA journal_mode;').get() as
      { journal_mode?: string } | undefined
    const journalMode = modeRow?.journal_mode?.toLowerCase() ?? 'unknown'

    return {
      ...ctx,
      openMeta: {
        workspaceId: meta.workspaceId,
        canonicalKey,
        existedBefore,
        schemaVersionBefore,
        schemaVersionAfter: ctx.migrationResult.currentVersion,
        problemCount,
        submissionCount,
        fileSizeBytes,
        journalMode,
        importCompletedAt: meta.importCompletedAt,
        adoptedFromPath,
        otherCandidatePaths
      }
    }
  } catch (err) {
    ctx.close()
    throw err
  }
}

export {
  acceptReconcileItem,
  detectWorkspaceReconciliation,
  previewRevertReconcileItem,
  revertReconcileItem,
  type AcceptReconcileResult,
  type DetectReconciliationResult,
  type ReconcileServiceDeps,
  type RevertPreviewResult,
  type RevertReconcileResult
} from './reconcile'

export {
  addTodoProblem,
  applyProblemStatusChange,
  backupDatabase,
  BUILTIN_MIGRATIONS,
  CatalogueRepository,
  checkIntegrity,
  closeDatabase,
  commitWorkspaceImport,
  computeDatabaseFingerprint,
  createDocumentsBackup,
  createManualBackup,
  createSnapshot,
  DailyNotesRepository,
  DEFAULT_DB_FILENAME,
  DOCUMENTS_BACKUP_FOLDER_NAME,
  formatDocumentsBackupFilename,
  getDatabasePath,
  getDocumentsBackupsDir,
  getManualBackupsDir,
  getSnapshotsDir,
  getWorkspaceDatabaseFilename,
  getWorkspaceDatabasePath,
  listAllUserBackups,
  listDocumentsBackups,
  listManualBackups,
  listSnapshots,
  loadMigrationsFromDir,
  MAX_LISTED_BACKUPS,
  normalizeWorkspacePathForDb,
  openDatabase,
  OperationJournalRepository,
  previewProblemStatusChange,
  ProblemsRepository,
  pruneSnapshots,
  reconcilePendingJournal,
  restoreDatabaseFromFile,
  restoreSnapshotFile,
  runMigrations,
  sanitizeBackupFolderLabel,
  selectSnapshotsToPrune,
  SessionsRepository,
  SettingsRepository,
  StatusHistoryRepository,
  SubmissionsRepository,
  toProblemListItem,
  withTransaction
}
export type { ManualBackupInfo, SnapshotInfo }
export {
  buildExportPayload,
  clearApiCache,
  EXPORT_FORMAT_VERSION,
  getApiCacheStats,
  isWorkspaceDbFresh,
  runFullIntegrityCheck,
  validateRestoreCandidateFile,
  type ApiCacheStats,
  type ClearApiCacheResult,
  type ExportDataPayload,
  type ForeignKeyIssue,
  type FullIntegrityCheckResult,
  type RestoreCandidateValidation
} from './storage'
export type {
  EditSegmentInput,
  HeartbeatUpdateResult,
  PracticeStatsResult,
  QueueUpdateOp,
  StartSessionInput,
  StartupSessionRecoveryResult
} from './repositories/sessionsRepo'
export {
  getAnalyticsSummary,
  MIN_ATTEMPTED_FOR_PERCENTAGE,
  type AnalyticsSolvedByRatingBucket,
  type AnalyticsSummaryPayload,
  type GetAnalyticsSummaryOptions
} from './analytics'
export { getAnalyticsOverview, type GetAnalyticsOverviewOptions } from './analyticsOverview'
export {
  buildDailyReportDataFromDb,
  buildReportsIndexEntriesFromDb,
  collectAllReportDates,
  getLocalDatesForSession,
  listReportDaysFromDb,
  readReportsSettingsFromDb,
  REPORTS_ENABLED_SETTING_KEY,
  REPORTS_FOLDER_NAME_SETTING_KEY,
  writeReportsSettingsToDb,
  type ReportDayListItem,
  type ReportsSettings
} from './reportData'
export type { DailyNoteRecord } from './repositories/dailyNotesRepo'
export {
  dismissAttemptedProblem,
  getDashboardSummary,
  type DashboardPickUpItem,
  type DashboardSummary,
  type DashboardTodoRatingCount,
  type DashboardUnfinishedSessionSummary,
  type GetDashboardSummaryOptions
} from './dashboard'
export { computeSyncSuggestions, getWorkspaceSyncSuggestions } from './syncSuggestions'
export type {
  RatingSummary,
  StoredRatingChange,
  SubmissionStats,
  SubmissionSyncMeta,
  SyncProgressInfo,
  SyncSubmissionsOptions,
  SyncSubmissionsResult
} from './repositories/submissionsRepo'
export type {
  CatalogueEntry,
  CatalogueMeta,
  CatalogueSyncResult
} from './repositories/catalogueRepo'
export type { ClassifyServiceDeps } from './classify'
export type { AddTodoProblemInput, CommitWorkspaceImportInput } from './importer'
export type {
  OperationJournalRecord,
  OperationJournalState
} from './repositories/operationJournalRepo'
export type {
  IntegrityCheckResult,
  MigrationDefinition,
  MigrationRunResult,
  OpenDatabaseOptions,
  RunMigrationsOptions
}
export type {
  ProblemListFilter,
  ProblemRecord,
  ProblemStatus,
  UpsertProblemInput
} from './repositories/problemsRepo'
export type {
  AppendStatusHistoryInput,
  StatusHistoryReason,
  StatusHistoryRecord
} from './repositories/statusHistoryRepo'
