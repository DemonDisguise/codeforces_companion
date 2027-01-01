import { app, BrowserWindow, clipboard, dialog, ipcMain, shell } from 'electron'
import * as fsPromises from 'fs/promises'
import { isAbsolute, resolve } from 'path'
import { CfApiClient, CfApiError, formatCfApiError } from '../api'
import {
  createEmptyAnalyticsOverview,
  ensureEmptyTodoFile,
  formatSuggestedCommitMessage,
  getIgnoredFoldersSignature,
  isOneDrivePath,
  isPathInsideWorkspace,
  isValidRating,
  parseCodeforcesId,
  scanWorkspace,
  toLocalDateKey
} from '../core'
import {
  addTodoProblem,
  applyProblemStatusChange,
  buildDailyReportDataFromDb,
  commitWorkspaceImport,
  dismissAttemptedProblem,
  getAnalyticsOverview,
  getDashboardSummary,
  getWorkspaceSyncSuggestions,
  listReportDaysFromDb,
  normalizeWorkspacePathForDb,
  previewProblemStatusChange,
  toProblemListItem
} from '../database'
import {
  IPC_CHANNELS,
  type AddProblemResult,
  type ApplyGitignoreResult,
  type ApplySyncSuggestionsBatchResponse,
  type AppInfo,
  type CatalogueLookupResult,
  type CatalogueSearchItem,
  type CatalogueStatusPayload,
  type CfAccountStatusPayload,
  type CfSyncProgressEvent,
  type CfSyncSubmissionsResult,
  type ClassifyPreviewResult,
  type ClassifyProblemResult,
  type ClearApiCacheResponse,
  type ClearOldLogsResponse,
  type CommitImportResult,
  type CommitMessagePayload,
  type CopyCommitMessageResult,
  type DatabaseInfoPayload,
  type DeleteAllDataResponse,
  type EnsureTodoFileResult,
  type ExportDataResponse,
  type GitStatusPayload,
  type IntegrityCheckFullResponse,
  type ManualBackupInfoPayload,
  type OverlayPrefsResponse,
  type PickFolderResult,
  type PickRestoreFileResult,
  type PingResponse,
  type PracticePrefsPayload,
  type ProblemLibraryPayload,
  type ReconcileAcceptBatchResponse,
  type ReconcileAcceptResponse,
  type ReconcileRevertPreview,
  type ReconcileRevertResponse,
  type ReconcileRunPayload,
  type ReconcileStatePayload,
  type ReminderSettingsPayload,
  type RestoreFromBackupResponse,
  type RestoreSnapshotResponse,
  type SendTestReminderResult,
  type SnapshotInfoPayload,
  type StartupRecoveryReport,
  type StorageOverviewPayload,
  type SyncCatalogueResult,
  type SyncSuggestionItem,
  type UpdateActionResult,
  type UpdateStatePayload,
  validateAnalyticsRange,
  type ValidateRestoreTargetResponse,
  type VerifyHandleResult,
  type WorkspaceScanPayload,
  type WorkspaceStatus,
  validateAddProblemRequest,
  validateApplyGitignoreRequest,
  validateApplySyncSuggestionsBatchRequest,
  validateAttemptHistoryRequest,
  validateCatalogueLookupRequest,
  validateCatalogueSearchRequest,
  validateClassifyPreviewRequest,
  validateClassifyProblemRequest,
  validateClearApiCacheRequest,
  validateCommitImportRequest,
  validateCommitMessageRequest,
  validateCopyCommitMessageRequest,
  validateDeleteAllDataRequest,
  validateDismissAttemptedRequest,
  validateDismissIgnoredFoldersNoticeRequest,
  validateEnsureTodoFileRequest,
  validateExportDataRequest,
  validateIgnoreSyncSuggestionRequest,
  validateIgnoreSyncSuggestionsBatchRequest,
  validateOpenExternalRequest,
  validateOverlayPrefsPatch,
  validatePingRequest,
  validatePracticePrefsPayload,
  validateProblemListFilter,
  validateReconcileAcceptBatchRequest,
  validateReconcileAcceptRequest,
  validateReconcileIgnoreBatchRequest,
  validateReconcileItemRequest,
  validateReconcileRunRequest,
  validateReminderSettingsPatch,
  validateReportDateRequest,
  validateReportOpenFileRequest,
  validateReportSetReflectionRequest,
  validateReportsPrefsPatch,
  validateRestoreTargetRequest,
  validateRevealBackupRequest,
  validateSessionEditSegmentRequest,
  validateSessionIdRequest,
  validateSessionRecordOutcomeRequest,
  validateSessionRecoverDecisionRequest,
  validateSessionSetCurrentProblemRequest,
  validateSessionStartRequest,
  validateSessionUpdateQueueRequest,
  validateRestoreSnapshotRequest,
  validateRevealFileRequest,
  validateSetAutoCheckUpdatesRequest,
  validateSyncCatalogueRequest,
  validateVerifyHandleRequest,
  validateWorkspacePathRequest
} from '../shared/ipc'
import { applyWorkspaceGitignore, getWorkspaceGitStatus } from './git'
import type { OverlayManager } from './overlayManager'
import { getSystemTimeZone } from '../core'
import { decidePostDeleteAction } from './devRestart'
import { isIpcSenderAuthorized } from './overlaySender'
import { StorageService } from './storageService'
import {
  readGlobalCfHandle,
  readIgnoredFoldersDismissedSignature,
  readOneDriveNoticeDismissed,
  readOverlaySettings,
  setIgnoredFoldersDismissedSignature,
  setOneDriveNoticeDismissed,
  updateOverlaySettings,
  writeGlobalCfHandle
} from './settings'
import type { ShortcutManager } from './shortcutManager'
import type { ReminderService } from './reminderService'
import type { UpdaterService } from './updater'
import {
  ensureWorkspaceRatingFolder,
  scanWorkspaceWithRepoState,
  validateWorkspacePath
} from './workspace'
import type { WorkspaceDbManager } from './workspaceDbManager'

const EMPTY_RECONCILE_STATE: ReconcileStatePayload = {
  items: [],
  movedCount: 0,
  missingCount: 0,
  newFileCount: 0,
  cameBackCount: 0,
  conflictCount: 0,
  totalCount: 0,
  needsInitialImport: false,
  looksEmptyWarning: false,
  lastCheckedAt: null
}

function broadcastReconcileState(state: ReconcileStatePayload): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send(IPC_CHANNELS.RECONCILE_UPDATED, state)
    }
  }
}

export interface RegisterIpcDeps {
  overlayManager?: OverlayManager
  shortcutManager?: ShortcutManager
  openMainWindow?: () => void
  togglePause?: () => void
  getMainWindowWebContentsId?: () => number | null
  relaunchApp?: () => void
  quitApp?: () => void
  isPackaged?: boolean
  getDocumentsDir?: () => string
  showMessageBox?: (options: { title: string; message: string }) => Promise<void>
  updaterService?: UpdaterService
  reminderService?: ReminderService
}

export function registerIpcHandlers(
  workspaceDbManager: WorkspaceDbManager,
  deps: RegisterIpcDeps = {}
): void {
  const storageService = new StorageService(workspaceDbManager, {
    getDocumentsDir: deps.getDocumentsDir ?? (() => app.getPath('documents'))
  })

  const assertMainSender = (senderId: number): void => {
    const allowedId = deps.getMainWindowWebContentsId?.() ?? null
    if (allowedId !== null && !isIpcSenderAuthorized(senderId, allowedId)) {
      throw new Error('Unauthorized IPC sender.')
    }
  }
  ipcMain.handle(IPC_CHANNELS.APP_GET_INFO, (): AppInfo => {
    return {
      name: app.getName(),
      version: app.getVersion(),
      platform: process.platform,
      electronVersion: process.versions.electron ?? 'unknown'
    }
  })

  ipcMain.handle(IPC_CHANNELS.APP_PING, (_event, rawPayload: unknown): PingResponse => {
    const { message } = validatePingRequest(rawPayload)
    return {
      reply: `pong: ${message}`,
      timestamp: new Date().toISOString()
    }
  })

  ipcMain.handle(IPC_CHANNELS.WORKSPACE_GET_STATUS, async (): Promise<WorkspaceStatus> => {
    return workspaceDbManager.getWorkspaceStatus()
  })

  ipcMain.handle(IPC_CHANNELS.WORKSPACE_PICK_FOLDER, async (): Promise<PickFolderResult> => {
    const ownerWindow = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
    const options: Electron.OpenDialogOptions = {
      title: 'Choose Codeforces workspace folder',
      properties: ['openDirectory']
    }
    const result = ownerWindow
      ? await dialog.showOpenDialog(ownerWindow, options)
      : await dialog.showOpenDialog(options)

    if (result.canceled || result.filePaths.length === 0) {
      return { canceled: true }
    }

    const chosenPath = result.filePaths[0]
    const validation = await validateWorkspacePath(chosenPath)
    if (!validation.ok) {
      return {
        canceled: false,
        path: chosenPath,
        valid: false,
        reason: validation.reason
      }
    }

    return {
      canceled: false,
      path: validation.path,
      valid: true
    }
  })

  ipcMain.handle(
    IPC_CHANNELS.WORKSPACE_SET_PATH,
    async (_event, rawPayload: unknown): Promise<WorkspaceStatus> => {
      const { path: rawPath } = validateWorkspacePathRequest(rawPayload)
      const { reconcileManager } = await workspaceDbManager.activateWorkspace(rawPath)
      const activePath = workspaceDbManager.getWorkspacePath()
      if (!activePath) {
        throw new Error('Failed to activate workspace.')
      }
      broadcastReconcileState(reconcileManager.getState())
      return {
        state: 'ready',
        path: activePath
      }
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.WORKSPACE_SCAN,
    async (_event, rawPayload: unknown): Promise<WorkspaceScanPayload> => {
      const { path: rawPath } = validateWorkspacePathRequest(rawPayload)
      return scanWorkspaceWithRepoState(rawPath)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.IMPORT_COMMIT,
    async (_event, rawPayload: unknown): Promise<CommitImportResult> => {
      const { workspacePath, decisions } = validateCommitImportRequest(rawPayload)
      const validation = await validateWorkspacePath(workspacePath)
      if (!validation.ok) {
        throw new Error(validation.reason)
      }

      const currentPath = workspaceDbManager.getWorkspacePath()
      if (
        !workspaceDbManager.getDbContext() ||
        !currentPath ||
        normalizeWorkspacePathForDb(currentPath) !== normalizeWorkspacePathForDb(validation.path)
      ) {
        await workspaceDbManager.activateWorkspace(validation.path)
      }

      const dbContext = workspaceDbManager.requireDbContext()
      const reconcileManager = workspaceDbManager.getReconcileManager()
      await workspaceDbManager.createSafetySnapshot('pre-import').catch(() => null)
      const scan = await scanWorkspace(validation.path)
      const result = commitWorkspaceImport({
        db: dbContext.db,
        problemsRepo: dbContext.problems,
        statusHistoryRepo: dbContext.statusHistory,
        scan,
        decisions
      })
      await workspaceDbManager.createSnapshotIfNeeded('post-import').catch(() => null)
      if (reconcileManager) {
        const reconcileResult = await reconcileManager.run({ clearIgnored: true })
        if (reconcileResult) {
          broadcastReconcileState(reconcileResult.state)
        }
      }
      return result
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.PROBLEMS_LIST,
    (_event, rawPayload: unknown): ProblemLibraryPayload => {
      const filter = validateProblemListFilter(rawPayload)
      const dbContext = workspaceDbManager.getDbContext()
      if (!dbContext || !dbContext.db.isOpen) {
        return {
          problems: [],
          counts: { all: 0, unreviewed: 0, todo: 0, attempted: 0, later: 0, solved: 0 },
          availableRatings: [],
          availableTags: []
        }
      }
      return dbContext.problems.getLibrary(filter)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.PROBLEMS_ADD,
    async (_event, rawPayload: unknown): Promise<AddProblemResult> => {
      const { problemId, groupRating, confirmCreateRatingFolder } =
        validateAddProblemRequest(rawPayload)
      const dbContext = workspaceDbManager.requireDbContext()
      const workspacePath = workspaceDbManager.getWorkspacePath()
      const ratingFolderName = `r_${groupRating}`

      if (workspacePath) {
        const folderState = await ensureWorkspaceRatingFolder(
          workspacePath,
          groupRating,
          confirmCreateRatingFolder === true
        )
        if (!folderState.exists) {
          return {
            created: false,
            needsRatingFolderConfirm: true,
            ratingFolderName: folderState.ratingFolderName,
            problem: null
          }
        }
      }

      const problem = addTodoProblem({
        db: dbContext.db,
        problemsRepo: dbContext.problems,
        statusHistoryRepo: dbContext.statusHistory,
        problemId,
        groupRating
      })
      return {
        created: true,
        needsRatingFolderConfirm: false,
        ratingFolderName,
        problem
      }
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.PROBLEMS_PREVIEW_CLASSIFY,
    async (_event, rawPayload: unknown): Promise<ClassifyPreviewResult> => {
      const { problemId, toStatus } = validateClassifyPreviewRequest(rawPayload)
      const dbContext = workspaceDbManager.requireDbContext()
      const workspacePath = workspaceDbManager.getWorkspacePath()
      return previewProblemStatusChange(
        {
          db: dbContext.db,
          problemsRepo: dbContext.problems,
          statusHistoryRepo: dbContext.statusHistory,
          operationJournalRepo: dbContext.operationJournal,
          workspacePath
        },
        { problemId, toStatus }
      )
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.PROBLEMS_CLASSIFY,
    async (_event, rawPayload: unknown): Promise<ClassifyProblemResult> => {
      const { problemId, toStatus, confirmSolvedDemotion, sessionId } =
        validateClassifyProblemRequest(rawPayload)
      const dbContext = workspaceDbManager.requireDbContext()
      const workspacePath = workspaceDbManager.getWorkspacePath()
      return applyProblemStatusChange(
        {
          db: dbContext.db,
          problemsRepo: dbContext.problems,
          statusHistoryRepo: dbContext.statusHistory,
          operationJournalRepo: dbContext.operationJournal,
          workspacePath
        },
        { problemId, toStatus, confirmSolvedDemotion, sessionId }
      )
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.WORKSPACE_REVEAL_FILE,
    async (_event, rawPayload: unknown): Promise<void> => {
      const { path: rawPath } = validateRevealFileRequest(rawPayload)
      const workspacePath = workspaceDbManager.getWorkspacePath()
      if (!workspacePath) {
        throw new Error('Workspace folder is not configured.')
      }

      const workspaceRealPath = await fsPromises.realpath(workspacePath)
      const candidatePath = isAbsolute(rawPath)
        ? resolve(rawPath)
        : resolve(workspaceRealPath, rawPath)

      const stats = await fsPromises.lstat(candidatePath)
      if (stats.isSymbolicLink()) {
        throw new Error('Cannot reveal a symlink or junction.')
      }

      const realCandidate = await fsPromises.realpath(candidatePath)
      if (!isPathInsideWorkspace(workspaceRealPath, realCandidate)) {
        throw new Error('File path must be inside the configured workspace.')
      }

      shell.showItemInFolder(realCandidate)
    }
  )

  ipcMain.handle(IPC_CHANNELS.JOURNAL_GET_STARTUP_RECOVERY, (): StartupRecoveryReport => {
    return workspaceDbManager.getStartupRecovery()
  })

  ipcMain.handle(IPC_CHANNELS.DB_GET_INFO, (): DatabaseInfoPayload => {
    return workspaceDbManager.getDatabaseInfo()
  })

  ipcMain.handle(IPC_CHANNELS.DB_REVEAL_PATH, (): void => {
    const info = workspaceDbManager.getDatabaseInfo()
    if (!info.dbPath) {
      throw new Error('No database is currently open.')
    }
    shell.showItemInFolder(info.dbPath)
  })

  ipcMain.handle(IPC_CHANNELS.DB_LIST_SNAPSHOTS, (): SnapshotInfoPayload[] => {
    return workspaceDbManager.listSnapshots().map((s) => ({
      id: s.id,
      createdAt: s.createdAt,
      fileSizeBytes: s.fileSizeBytes,
      problemCount: s.problemCount,
      submissionCount: s.submissionCount,
      reason: s.reason
    }))
  })

  ipcMain.handle(
    IPC_CHANNELS.DB_RESTORE_SNAPSHOT,
    async (_event, rawPayload: unknown): Promise<RestoreSnapshotResponse> => {
      const { snapshotId } = validateRestoreSnapshotRequest(rawPayload)
      const result = await workspaceDbManager.restoreSnapshot(snapshotId)
      const reconcileState =
        workspaceDbManager.getReconcileManager()?.getState() ?? EMPTY_RECONCILE_STATE
      broadcastReconcileState(reconcileState)
      return {
        ok: true,
        restoredFromId: result.restoredFrom.id,
        safetySnapshotId: result.safetySnapshot?.id ?? null,
        dbInfo: workspaceDbManager.getDatabaseInfo(),
        reconcileState
      }
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.STORAGE_GET_OVERVIEW,
    async (event): Promise<StorageOverviewPayload> => {
      assertMainSender(event.sender.id)
      return await storageService.getOverview()
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.STORAGE_BACKUP_NOW,
    async (event): Promise<ManualBackupInfoPayload> => {
      assertMainSender(event.sender.id)
      const backup = await storageService.backupNow()
      return {
        id: backup.id,
        filePath: backup.filePath,
        createdAt: backup.createdAt,
        fileSizeBytes: backup.fileSizeBytes,
        problemCount: backup.problemCount,
        sessionCount: backup.sessionCount,
        submissionCount: backup.submissionCount,
        schemaVersion: backup.schemaVersion,
        location: backup.location,
        workspaceFolderName: backup.workspaceFolderName
      }
    }
  )

  ipcMain.handle(IPC_CHANNELS.STORAGE_LIST_BACKUPS, (event): ManualBackupInfoPayload[] => {
    assertMainSender(event.sender.id)
    return storageService.listBackups().map((b) => ({
      id: b.id,
      filePath: b.filePath,
      createdAt: b.createdAt,
      fileSizeBytes: b.fileSizeBytes,
      problemCount: b.problemCount,
      sessionCount: b.sessionCount,
      submissionCount: b.submissionCount,
      schemaVersion: b.schemaVersion,
      location: b.location,
      workspaceFolderName: b.workspaceFolderName
    }))
  })

  ipcMain.handle(IPC_CHANNELS.STORAGE_REVEAL_BACKUP, (event, rawPayload: unknown): void => {
    assertMainSender(event.sender.id)
    const { backupId } = validateRevealBackupRequest(rawPayload)
    const filePath = storageService.resolveManualBackupPath(backupId)
    shell.showItemInFolder(filePath)
  })

  ipcMain.handle(
    IPC_CHANNELS.STORAGE_PICK_RESTORE_FILE,
    async (event): Promise<PickRestoreFileResult> => {
      assertMainSender(event.sender.id)
      const ownerWindow = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
      const defaultDir = storageService.getDocumentsBackupDirPath()
      const options: Electron.OpenDialogOptions = {
        title: 'Choose SQLite backup file to restore',
        defaultPath: defaultDir || undefined,
        properties: ['openFile'],
        filters: [
          { name: 'SQLite Database', extensions: ['db', 'sqlite', 'sqlite3'] },
          { name: 'All Files', extensions: ['*'] }
        ]
      }
      const result = ownerWindow
        ? await dialog.showOpenDialog(ownerWindow, options)
        : await dialog.showOpenDialog(options)
      if (result.canceled || result.filePaths.length === 0) {
        return { canceled: true }
      }
      return { canceled: false, filePath: result.filePaths[0] }
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.STORAGE_VALIDATE_RESTORE_TARGET,
    (event, rawPayload: unknown): ValidateRestoreTargetResponse => {
      assertMainSender(event.sender.id)
      const target = validateRestoreTargetRequest(rawPayload)
      return storageService.validateRestoreTarget(target)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.STORAGE_RESTORE_FROM_BACKUP,
    async (event, rawPayload: unknown): Promise<RestoreFromBackupResponse> => {
      assertMainSender(event.sender.id)
      const target = validateRestoreTargetRequest(rawPayload)
      const result = await storageService.restore(target)
      const reconcileState =
        workspaceDbManager.getReconcileManager()?.getState() ?? EMPTY_RECONCILE_STATE
      broadcastReconcileState(reconcileState)
      return {
        ok: true,
        sourceFilePath: result.sourceFilePath,
        safetySnapshotId: result.safetySnapshotId,
        schemaVersion: result.schemaVersion,
        problemCount: result.problemCount,
        sessionCount: result.sessionCount,
        adoptedWorkspaceId: result.adoptedWorkspaceId,
        dbInfo: workspaceDbManager.getDatabaseInfo(),
        reconcileState
      }
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.STORAGE_CHECK_INTEGRITY,
    async (event): Promise<IntegrityCheckFullResponse> => {
      assertMainSender(event.sender.id)
      return await storageService.runIntegrityCheck()
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.STORAGE_CLEAR_API_CACHE,
    async (event, rawPayload: unknown): Promise<ClearApiCacheResponse> => {
      assertMainSender(event.sender.id)
      const { clearSubmissions } = validateClearApiCacheRequest(rawPayload)
      const result = await storageService.clearApiCache({ clearSubmissions })
      return { ok: true, ...result }
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.STORAGE_EXPORT_DATA,
    async (event, rawPayload: unknown): Promise<ExportDataResponse> => {
      assertMainSender(event.sender.id)
      const { includeSubmissions } = validateExportDataRequest(rawPayload)
      const ownerWindow = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
      const stamp = new Date().toISOString().slice(0, 10)
      const options: Electron.SaveDialogOptions = {
        title: 'Export Codeforces Companion data',
        defaultPath: `codeforces-companion-export-${stamp}.json`,
        filters: [{ name: 'JSON', extensions: ['json'] }]
      }
      const result = ownerWindow
        ? await dialog.showSaveDialog(ownerWindow, options)
        : await dialog.showSaveDialog(options)
      if (result.canceled || !result.filePath) {
        return { canceled: true }
      }
      const exported = await storageService.exportData({
        destinationPath: result.filePath,
        includeSubmissions
      })
      return {
        canceled: false,
        ok: true,
        filePath: exported.filePath,
        bytesWritten: exported.bytesWritten,
        problemCount: exported.problemCount,
        sessionCount: exported.sessionCount
      }
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.STORAGE_CLEAR_OLD_LOGS,
    async (event): Promise<ClearOldLogsResponse> => {
      assertMainSender(event.sender.id)
      return await storageService.clearOldLogs()
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.STORAGE_DELETE_ALL_DATA,
    async (event, rawPayload: unknown): Promise<DeleteAllDataResponse> => {
      assertMainSender(event.sender.id)
      const { saveBackupFirst } = validateDeleteAllDataRequest(rawPayload)
      const result = await storageService.deleteAllAppData({ saveBackupFirst })
      if (result.backupError) {
        return {
          ok: false,
          removedCount: 0,
          skippedLinksCount: 0,
          errors: [result.backupError],
          restarting: false,
          backupPath: null,
          backupError: result.backupError,
          action: 'none',
          message: result.backupError
        }
      }

      const ok = result.errors.length === 0
      if (!ok) {
        return {
          ok: false,
          removedCount: result.removedPaths.length,
          skippedLinksCount: result.skippedLinks.length,
          errors: result.errors,
          restarting: false,
          backupPath: result.backupPath,
          backupError: null,
          action: 'none',
          message: null
        }
      }

      const decision = decidePostDeleteAction({
        isPackaged: deps.isPackaged ?? app.isPackaged,
        backupPath: result.backupPath
      })

      if (decision.action === 'relaunch') {
        setTimeout(() => {
          deps.relaunchApp?.()
        }, 150)
      } else {
        setTimeout(() => {
          void (async () => {
            if (deps.showMessageBox) {
              await deps.showMessageBox({ title: decision.title, message: decision.message })
            } else {
              await dialog.showMessageBox({
                type: 'info',
                title: decision.title,
                message: decision.message
              })
            }
            deps.quitApp?.()
          })()
        }, 150)
      }

      return {
        ok: true,
        removedCount: result.removedPaths.length,
        skippedLinksCount: result.skippedLinks.length,
        errors: [],
        restarting: decision.action === 'relaunch',
        backupPath: result.backupPath,
        backupError: null,
        action: decision.action,
        message: decision.message
      }
    }
  )

  ipcMain.handle(IPC_CHANNELS.RECONCILE_GET_STATE, (): ReconcileStatePayload => {
    return workspaceDbManager.getReconcileManager()?.getState() ?? EMPTY_RECONCILE_STATE
  })

  ipcMain.handle(
    IPC_CHANNELS.RECONCILE_RUN,
    async (_event, rawPayload: unknown): Promise<ReconcileRunPayload> => {
      const { clearIgnored } = validateReconcileRunRequest(rawPayload)
      const reconcileManager = workspaceDbManager.getReconcileManager()
      if (!reconcileManager) {
        throw new Error('Workspace folder is not configured or accessible.')
      }
      const result = await reconcileManager.run({ clearIgnored })
      if (!result) {
        throw new Error('Workspace folder is not configured or accessible.')
      }
      broadcastReconcileState(result.state)
      return result
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.RECONCILE_ACCEPT,
    async (_event, rawPayload: unknown): Promise<ReconcileAcceptResponse> => {
      const payload = validateReconcileAcceptRequest(rawPayload)
      const reconcileManager = workspaceDbManager.getReconcileManager()
      if (!reconcileManager) {
        throw new Error('Workspace folder is not configured or accessible.')
      }
      const response = await reconcileManager.acceptItem(payload)
      broadcastReconcileState(response.state)
      return response
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.RECONCILE_PREVIEW_REVERT,
    async (_event, rawPayload: unknown): Promise<ReconcileRevertPreview> => {
      const { itemId } = validateReconcileItemRequest(rawPayload)
      const reconcileManager = workspaceDbManager.getReconcileManager()
      if (!reconcileManager) {
        throw new Error('Workspace folder is not configured or accessible.')
      }
      return reconcileManager.previewRevert(itemId)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.RECONCILE_REVERT,
    async (_event, rawPayload: unknown): Promise<ReconcileRevertResponse> => {
      const { itemId } = validateReconcileItemRequest(rawPayload)
      const reconcileManager = workspaceDbManager.getReconcileManager()
      if (!reconcileManager) {
        throw new Error('Workspace folder is not configured or accessible.')
      }
      const response = await reconcileManager.revertItem(itemId)
      broadcastReconcileState(response.state)
      return response
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.RECONCILE_IGNORE,
    (_event, rawPayload: unknown): ReconcileStatePayload => {
      const { itemId } = validateReconcileItemRequest(rawPayload)
      const reconcileManager = workspaceDbManager.getReconcileManager()
      if (!reconcileManager) {
        return EMPTY_RECONCILE_STATE
      }
      const state = reconcileManager.ignoreItem(itemId)
      broadcastReconcileState(state)
      return state
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.RECONCILE_ACCEPT_BATCH,
    async (_event, rawPayload: unknown): Promise<ReconcileAcceptBatchResponse> => {
      const { items } = validateReconcileAcceptBatchRequest(rawPayload)
      const reconcileManager = workspaceDbManager.getReconcileManager()
      if (!reconcileManager) {
        throw new Error('Workspace folder is not configured or accessible.')
      }
      await workspaceDbManager.createSafetySnapshot('pre-bulk-reconcile').catch(() => null)
      const response = await reconcileManager.acceptBatch(items)
      broadcastReconcileState(response.state)
      return response
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.RECONCILE_IGNORE_BATCH,
    (_event, rawPayload: unknown): ReconcileStatePayload => {
      const { itemIds } = validateReconcileIgnoreBatchRequest(rawPayload)
      const reconcileManager = workspaceDbManager.getReconcileManager()
      if (!reconcileManager) {
        return EMPTY_RECONCILE_STATE
      }
      const state = reconcileManager.ignoreBatch(itemIds)
      broadcastReconcileState(state)
      return state
    }
  )

  ipcMain.handle(IPC_CHANNELS.GIT_GET_STATUS, async (): Promise<GitStatusPayload> => {
    const workspacePath = workspaceDbManager.getWorkspacePath()
    if (!workspacePath) {
      throw new Error('Workspace folder is not configured.')
    }
    const reportsFolderName = workspaceDbManager.getDbContext()?.db.isOpen
      ? workspaceDbManager.getReportService().getPrefs().folderName
      : 'reports'
    return getWorkspaceGitStatus(workspacePath, reportsFolderName)
  })

  ipcMain.handle(
    IPC_CHANNELS.GIT_APPLY_GITIGNORE,
    async (_event, rawPayload: unknown): Promise<ApplyGitignoreResult> => {
      const { entries } = validateApplyGitignoreRequest(rawPayload)
      const workspacePath = workspaceDbManager.getWorkspacePath()
      if (!workspacePath) {
        throw new Error('Workspace folder is not configured.')
      }
      const reportsFolderName = workspaceDbManager.getDbContext()?.db.isOpen
        ? workspaceDbManager.getReportService().getPrefs().folderName
        : 'reports'
      return applyWorkspaceGitignore(workspacePath, entries, reportsFolderName)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.GIT_GET_COMMIT_MESSAGE,
    (event, rawPayload: unknown): CommitMessagePayload => {
      assertMainSender(event.sender.id)
      const { localDate: requestedDate } = validateCommitMessageRequest(rawPayload)
      const timeZone = getSystemTimeZone()
      const todayDate = toLocalDateKey(Date.now(), timeZone)
      const targetDate = requestedDate ?? todayDate
      const dbContext = workspaceDbManager.getDbContext()
      if (!dbContext || !dbContext.db.isOpen) {
        return {
          localDate: targetDate,
          todayDate,
          message: null,
          activityDates: [],
          mostRecentActivityDate: null,
          hasWorkspace: false
        }
      }
      const days = listReportDaysFromDb(dbContext.db, timeZone)
      const activityDates = days
        .filter((day) => day.solved > 0 || day.attempted > 0)
        .map((day) => day.localDate)
      const report = buildDailyReportDataFromDb(dbContext.db, targetDate, timeZone)
      const message = formatSuggestedCommitMessage(targetDate, report)
      return {
        localDate: targetDate,
        todayDate,
        message,
        activityDates,
        mostRecentActivityDate: activityDates[0] ?? null,
        hasWorkspace: true
      }
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.GIT_COPY_COMMIT_MESSAGE,
    (event, rawPayload: unknown): CopyCommitMessageResult => {
      assertMainSender(event.sender.id)
      const { text } = validateCopyCommitMessageRequest(rawPayload)
      clipboard.writeText(text)
      return { ok: true }
    }
  )

  const cfClient = new CfApiClient()
  let syncInProgress = false
  let syncCancelRequested = false

  const broadcastSyncProgress = (event: CfSyncProgressEvent): void => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send(IPC_CHANNELS.CF_SYNC_PROGRESS, event)
      }
    }
  }

  const readCatalogueStatus = (): CatalogueStatusPayload => {
    const dbContext = workspaceDbManager.getDbContext()
    if (!dbContext) {
      return { fetchedAt: null, count: 0, isFresh: false }
    }
    const meta = dbContext.catalogue.getMeta()
    return {
      fetchedAt: meta?.fetchedAt ?? null,
      count: meta?.count ?? 0,
      isFresh: dbContext.catalogue.isCacheFresh()
    }
  }

  const readCfAccountStatus = async (): Promise<CfAccountStatusPayload> => {
    const userDataDir = app.getPath('userData')
    const handle = await readGlobalCfHandle(userDataDir)
    const dbContext = workspaceDbManager.getDbContext()
    if (!dbContext) {
      return {
        handle,
        submissionCount: 0,
        lastSyncedAt: null,
        newestSubmissionId: null,
        currentRating: null,
        lastRatingChange: null,
        totalContests: 0
      }
    }
    const meta = dbContext.submissions.getMeta()
    const ratingSummary = dbContext.submissions.getRatingSummary()
    return {
      handle,
      submissionCount: dbContext.submissions.count(),
      lastSyncedAt: meta?.lastSyncedAt ?? null,
      newestSubmissionId: meta?.newestSubmissionId ?? null,
      currentRating: ratingSummary.currentRating,
      lastRatingChange: ratingSummary.lastChange,
      totalContests: ratingSummary.totalContests
    }
  }

  const readSyncSuggestions = (): SyncSuggestionItem[] => {
    const dbContext = workspaceDbManager.getDbContext()
    if (!dbContext) {
      return []
    }
    return getWorkspaceSyncSuggestions(dbContext.problems, dbContext.submissions)
  }

  ipcMain.handle(IPC_CHANNELS.CF_GET_CATALOGUE_STATUS, (): CatalogueStatusPayload => {
    return readCatalogueStatus()
  })

  ipcMain.handle(
    IPC_CHANNELS.CF_SYNC_CATALOGUE,
    async (_event, rawPayload: unknown): Promise<SyncCatalogueResult> => {
      const { force } = validateSyncCatalogueRequest(rawPayload)
      const dbContext = workspaceDbManager.requireDbContext()
      try {
        const result = await dbContext.catalogue.syncFromClient(cfClient, { force })
        return {
          ok: true,
          synced: result.synced,
          skippedFresh: result.skippedFresh,
          status: readCatalogueStatus(),
          error: null
        }
      } catch (err) {
        const message = formatCfApiError(err)
        console.warn(
          `[cf-api] Catalogue sync failed (${err instanceof CfApiError ? err.code : 'unknown'}): ${message}`
        )
        return {
          ok: false,
          synced: false,
          skippedFresh: false,
          status: readCatalogueStatus(),
          error: message
        }
      }
    }
  )

  ipcMain.handle(IPC_CHANNELS.CF_GET_ACCOUNT_STATUS, async (): Promise<CfAccountStatusPayload> => {
    return readCfAccountStatus()
  })

  ipcMain.handle(
    IPC_CHANNELS.CF_VERIFY_AND_SAVE_HANDLE,
    async (_event, rawPayload: unknown): Promise<VerifyHandleResult> => {
      const { handle, confirmReplace } = validateVerifyHandleRequest(rawPayload)
      const userDataDir = app.getPath('userData')
      const currentHandle = await readGlobalCfHandle(userDataDir)

      let userInfo
      try {
        userInfo = await cfClient.getUserInfo(handle)
      } catch (err) {
        return {
          ok: false,
          needsConfirmReplace: false,
          verifiedHandle: null,
          rating: null,
          rank: null,
          status: await readCfAccountStatus(),
          error: formatCfApiError(err, { handle })
        }
      }

      const canonicalHandle = userInfo.handle
      const isChangingHandle =
        currentHandle !== null && currentHandle.toLowerCase() !== canonicalHandle.toLowerCase()

      if (isChangingHandle && !confirmReplace) {
        return {
          ok: false,
          needsConfirmReplace: true,
          verifiedHandle: canonicalHandle,
          rating: userInfo.rating,
          rank: userInfo.rank,
          status: await readCfAccountStatus(),
          error: null
        }
      }

      await writeGlobalCfHandle(userDataDir, canonicalHandle)
      const dbContext = workspaceDbManager.getDbContext()
      if (dbContext) {
        const existingMeta = dbContext.submissions.getMeta()
        if (
          isChangingHandle ||
          (existingMeta && existingMeta.handle.toLowerCase() !== canonicalHandle.toLowerCase())
        ) {
          await workspaceDbManager.createSafetySnapshot('pre-handle-replace').catch(() => null)
          dbContext.submissions.clearAllForHandleChange(canonicalHandle)
        }
      }

      return {
        ok: true,
        needsConfirmReplace: false,
        verifiedHandle: canonicalHandle,
        rating: userInfo.rating,
        rank: userInfo.rank,
        status: await readCfAccountStatus(),
        error: null
      }
    }
  )

  ipcMain.handle(IPC_CHANNELS.CF_REMOVE_HANDLE, async (): Promise<CfAccountStatusPayload> => {
    const userDataDir = app.getPath('userData')
    await writeGlobalCfHandle(userDataDir, null)
    const dbContext = workspaceDbManager.getDbContext()
    if (dbContext) {
      await workspaceDbManager.createSafetySnapshot('pre-handle-remove').catch(() => null)
      dbContext.submissions.clearAllForHandleChange(null)
    }
    return readCfAccountStatus()
  })

  ipcMain.handle(IPC_CHANNELS.CF_CANCEL_SYNC, (): { canceling: boolean } => {
    if (syncInProgress) {
      syncCancelRequested = true
      return { canceling: true }
    }
    return { canceling: false }
  })

  ipcMain.handle(IPC_CHANNELS.CF_SYNC_SUBMISSIONS, async (): Promise<CfSyncSubmissionsResult> => {
    const userDataDir = app.getPath('userData')
    const handle = await readGlobalCfHandle(userDataDir)
    if (!handle) {
      return {
        ok: false,
        completed: false,
        canceled: false,
        pagesFetched: 0,
        fetchedCount: 0,
        insertedCount: 0,
        ignoredCount: 0,
        status: await readCfAccountStatus(),
        error: 'Link a Codeforces handle before syncing submissions.'
      }
    }

    if (syncInProgress) {
      return {
        ok: false,
        completed: false,
        canceled: false,
        pagesFetched: 0,
        fetchedCount: 0,
        insertedCount: 0,
        ignoredCount: 0,
        status: await readCfAccountStatus(),
        error: 'A submission sync is already running.'
      }
    }

    const dbContext = workspaceDbManager.requireDbContext()
    syncInProgress = true
    syncCancelRequested = false

    try {
      const result = await dbContext.submissions.syncFromClient(cfClient, {
        handle,
        shouldCancel: () => syncCancelRequested,
        onProgress: (progress) => {
          broadcastSyncProgress(progress)
        }
      })

      let ratingError: string | null = null
      if (result.completed && !syncCancelRequested) {
        try {
          const ratingHistory = await cfClient.getUserRating(handle)
          dbContext.submissions.replaceRatingHistory(ratingHistory)
        } catch (err) {
          ratingError = formatCfApiError(err, { handle })
          console.warn(`[cf-api] user.rating fetch failed: ${ratingError}`)
        }
      }

      return {
        ok: true,
        completed: result.completed,
        canceled: result.canceled,
        pagesFetched: result.pagesFetched,
        fetchedCount: result.fetchedCount,
        insertedCount: result.insertedCount,
        ignoredCount: result.ignoredCount,
        status: await readCfAccountStatus(),
        error: ratingError
          ? `Submissions synced, but rating history could not be updated: ${ratingError}`
          : null
      }
    } catch (err) {
      const message = formatCfApiError(err, { handle })
      console.warn(
        `[cf-api] Submissions sync failed (${err instanceof CfApiError ? err.code : 'unknown'}): ${message}`
      )
      return {
        ok: false,
        completed: false,
        canceled: false,
        pagesFetched: 0,
        fetchedCount: 0,
        insertedCount: 0,
        ignoredCount: 0,
        status: await readCfAccountStatus(),
        error: message
      }
    } finally {
      syncInProgress = false
      syncCancelRequested = false
    }
  })

  ipcMain.handle(IPC_CHANNELS.CF_GET_SYNC_SUGGESTIONS, (): SyncSuggestionItem[] => {
    return readSyncSuggestions()
  })

  ipcMain.handle(
    IPC_CHANNELS.CF_IGNORE_SYNC_SUGGESTION,
    (_event, rawPayload: unknown): SyncSuggestionItem[] => {
      const { problemKey, latestSubmissionId } = validateIgnoreSyncSuggestionRequest(rawPayload)
      const dbContext = workspaceDbManager.requireDbContext()
      dbContext.submissions.ignoreSuggestion(problemKey, latestSubmissionId)
      return readSyncSuggestions()
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.CF_IGNORE_SYNC_SUGGESTIONS_BATCH,
    (_event, rawPayload: unknown): SyncSuggestionItem[] => {
      const { items } = validateIgnoreSyncSuggestionsBatchRequest(rawPayload)
      const dbContext = workspaceDbManager.requireDbContext()
      const now = new Date().toISOString()
      for (const item of items) {
        dbContext.submissions.ignoreSuggestion(item.problemKey, item.latestSubmissionId, now)
      }
      return readSyncSuggestions()
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.CF_APPLY_SYNC_SUGGESTIONS_BATCH,
    async (_event, rawPayload: unknown): Promise<ApplySyncSuggestionsBatchResponse> => {
      const { items } = validateApplySyncSuggestionsBatchRequest(rawPayload)
      const dbContext = workspaceDbManager.requireDbContext()
      const workspacePath = workspaceDbManager.getWorkspacePath()
      await workspaceDbManager.createSafetySnapshot('pre-bulk-sync-suggestions').catch(() => null)
      let appliedCount = 0
      let failedCount = 0
      let firstError: string | null = null

      for (const entry of items) {
        const result = await applyProblemStatusChange(
          {
            db: dbContext.db,
            problemsRepo: dbContext.problems,
            statusHistoryRepo: dbContext.statusHistory,
            operationJournalRepo: dbContext.operationJournal,
            workspacePath
          },
          {
            problemId: entry.problemId,
            toStatus: entry.toStatus
          }
        )
        if (result.ok) {
          appliedCount += 1
        } else {
          failedCount += 1
          if (!firstError && result.error) {
            firstError = result.error
          }
        }
      }

      const suggestions = readSyncSuggestions()
      return {
        ok: failedCount === 0,
        appliedCount,
        failedCount,
        message:
          appliedCount > 0
            ? `Applied ${appliedCount} sync ${appliedCount === 1 ? 'suggestion' : 'suggestions'}.`
            : null,
        error: firstError,
        suggestions
      }
    }
  )

  ipcMain.handle(IPC_CHANNELS.SESSION_GET_CURRENT, () => {
    const dbContext = workspaceDbManager.getDbContext()
    if (!dbContext || !dbContext.db.isOpen) {
      return null
    }
    return workspaceDbManager.getSessionManager().getCurrent()
  })

  ipcMain.handle(IPC_CHANNELS.SESSION_START, (_event, rawPayload: unknown) => {
    workspaceDbManager.requireDbContext()
    const payload = validateSessionStartRequest(rawPayload)
    return workspaceDbManager.getSessionManager().start(payload)
  })

  ipcMain.handle(IPC_CHANNELS.SESSION_PAUSE, (_event, rawPayload: unknown) => {
    workspaceDbManager.requireDbContext()
    const { sessionId } = validateSessionIdRequest(rawPayload)
    return workspaceDbManager.getSessionManager().pause(sessionId)
  })

  ipcMain.handle(IPC_CHANNELS.SESSION_RESUME, (_event, rawPayload: unknown) => {
    workspaceDbManager.requireDbContext()
    const { sessionId } = validateSessionIdRequest(rawPayload)
    return workspaceDbManager.getSessionManager().resume(sessionId)
  })

  ipcMain.handle(IPC_CHANNELS.SESSION_FINISH, (_event, rawPayload: unknown) => {
    workspaceDbManager.requireDbContext()
    const { sessionId } = validateSessionIdRequest(rawPayload)
    return workspaceDbManager.getSessionManager().finish(sessionId)
  })

  ipcMain.handle(IPC_CHANNELS.SESSION_SET_CURRENT_PROBLEM, (_event, rawPayload: unknown) => {
    workspaceDbManager.requireDbContext()
    const { sessionId, problemId } = validateSessionSetCurrentProblemRequest(rawPayload)
    return workspaceDbManager.getSessionManager().setCurrentProblem(sessionId, problemId)
  })

  ipcMain.handle(IPC_CHANNELS.SESSION_RECORD_OUTCOME, (_event, rawPayload: unknown) => {
    workspaceDbManager.requireDbContext()
    const { sessionId, outcome } = validateSessionRecordOutcomeRequest(rawPayload)
    return workspaceDbManager.getSessionManager().recordOutcome(sessionId, outcome)
  })

  ipcMain.handle(IPC_CHANNELS.SESSION_UPDATE_QUEUE, (_event, rawPayload: unknown) => {
    workspaceDbManager.requireDbContext()
    const payload = validateSessionUpdateQueueRequest(rawPayload)
    if (payload.type === 'add') {
      return workspaceDbManager.getSessionManager().updateQueue(payload.sessionId, {
        type: 'add',
        problemIds: payload.problemIds
      })
    }
    if (payload.type === 'remove') {
      return workspaceDbManager.getSessionManager().updateQueue(payload.sessionId, {
        type: 'remove',
        problemId: payload.problemId
      })
    }
    return workspaceDbManager.getSessionManager().updateQueue(payload.sessionId, {
      type: 'reorder',
      orderedProblemIds: payload.orderedProblemIds
    })
  })

  ipcMain.handle(IPC_CHANNELS.SESSION_RECOVER_DECISION, (_event, rawPayload: unknown) => {
    workspaceDbManager.requireDbContext()
    const { sessionId, decision } = validateSessionRecoverDecisionRequest(rawPayload)
    return workspaceDbManager.getSessionManager().recoverDecision(sessionId, decision)
  })

  ipcMain.handle(IPC_CHANNELS.SESSION_EDIT_SEGMENT, (_event, rawPayload: unknown) => {
    workspaceDbManager.requireDbContext()
    const payload = validateSessionEditSegmentRequest(rawPayload)
    return workspaceDbManager.getSessionManager().editSegment(payload)
  })

  ipcMain.handle(IPC_CHANNELS.SESSION_GET_ATTEMPT_HISTORY, (_event, rawPayload: unknown) => {
    const { problemId } = validateAttemptHistoryRequest(rawPayload)
    const dbContext = workspaceDbManager.getDbContext()
    if (!dbContext || !dbContext.db.isOpen) {
      return null
    }
    return dbContext.sessions.getProblemAttemptHistory(problemId)
  })

  ipcMain.handle(IPC_CHANNELS.DASHBOARD_GET_SUMMARY, () => {
    const dbContext = workspaceDbManager.getDbContext()
    if (!dbContext || !dbContext.db.isOpen) {
      const tz = getSystemTimeZone()
      return {
        localDate: new Date().toISOString().slice(0, 10),
        timeZone: tz,
        solvedToday: 0,
        activeTimeTodayMs: 0,
        currentStreak: 0,
        longestStreak: 0,
        isPracticedToday: false,
        unfinishedSession: null,
        pickUpItems: [],
        todoRatingCounts: [],
        availableTodoTotal: 0,
        hasAnyProblems: false,
        hasAnySessions: false
      }
    }
    return getDashboardSummary(dbContext)
  })

  ipcMain.handle(IPC_CHANNELS.DASHBOARD_DISMISS_ATTEMPTED, (_event, rawPayload: unknown) => {
    const { problemId } = validateDismissAttemptedRequest(rawPayload)
    const dbContext = workspaceDbManager.requireDbContext()
    return dismissAttemptedProblem(dbContext.db, problemId)
  })

  ipcMain.handle(IPC_CHANNELS.REPORTS_GET_REFLECTION, (_event, rawPayload: unknown) => {
    const { localDate } = validateReportDateRequest(rawPayload)
    return workspaceDbManager.getReportService().getReflection(localDate)
  })

  ipcMain.handle(IPC_CHANNELS.REPORTS_SET_REFLECTION, async (_event, rawPayload: unknown) => {
    const { localDate, text } = validateReportSetReflectionRequest(rawPayload)
    return workspaceDbManager.getReportService().setReflection(localDate, text)
  })

  ipcMain.handle(IPC_CHANNELS.REPORTS_LIST_DAYS, () => {
    return workspaceDbManager.getReportService().listDays()
  })

  ipcMain.handle(IPC_CHANNELS.REPORTS_GET_DAY, async (_event, rawPayload: unknown) => {
    const { localDate } = validateReportDateRequest(rawPayload)
    return workspaceDbManager.getReportService().getDay(localDate)
  })

  ipcMain.handle(IPC_CHANNELS.REPORTS_OPEN_FILE, async (_event, rawPayload: unknown) => {
    const { localDate, mode } = validateReportOpenFileRequest(rawPayload)
    const resolved = await workspaceDbManager.getReportService().resolveReportFilePath(localDate)
    if (!resolved.ok) {
      return { ok: false, error: resolved.error }
    }
    if (mode === 'reveal') {
      shell.showItemInFolder(resolved.absPath)
      return { ok: true, error: null }
    }
    const openError = await shell.openPath(resolved.absPath)
    if (openError) {
      return { ok: false, error: openError }
    }
    return { ok: true, error: null }
  })

  ipcMain.handle(IPC_CHANNELS.ANALYTICS_GET_OVERVIEW, async (event, rawRange: unknown) => {
    assertMainSender(event.sender.id)
    const range = validateAnalyticsRange(rawRange)
    const dbContext = workspaceDbManager.getDbContext()
    const userDataDir = app.getPath('userData')
    const cfHandle = await readGlobalCfHandle(userDataDir)
    if (!dbContext || !dbContext.db.isOpen) {
      return createEmptyAnalyticsOverview(range, cfHandle)
    }
    return getAnalyticsOverview(dbContext, { range, cfHandle })
  })

  ipcMain.handle(IPC_CHANNELS.REPORTS_REBUILD_ALL, async () => {
    return workspaceDbManager.getReportService().rebuildAll()
  })

  ipcMain.handle(IPC_CHANNELS.REPORTS_GET_STATUS, () => {
    return workspaceDbManager.getReportService().getStatus()
  })

  ipcMain.handle(IPC_CHANNELS.SETTINGS_GET_REPORTS_PREFS, () => {
    return workspaceDbManager.getReportService().getPrefs()
  })

  ipcMain.handle(IPC_CHANNELS.SETTINGS_SET_REPORTS_PREFS, (_event, rawPayload: unknown) => {
    const patch = validateReportsPrefsPatch(rawPayload)
    return workspaceDbManager.getReportService().setPrefs(patch)
  })

  ipcMain.handle(
    IPC_CHANNELS.SESSION_ENSURE_TODO_FILE,
    async (_event, rawPayload: unknown): Promise<EnsureTodoFileResult> => {
      const { problemId, sessionId } = validateEnsureTodoFileRequest(rawPayload)
      const dbContext = workspaceDbManager.requireDbContext()
      const workspacePath = workspaceDbManager.getWorkspacePath()
      const sessionSnapshot = dbContext.sessions.getSessionById(sessionId)
      if (!sessionSnapshot || sessionSnapshot.session.status !== 'active') {
        return {
          ok: true,
          relPath: null,
          absPath: null,
          created: false,
          reusedExisting: false,
          skippedReason: 'session_not_active',
          problem: null,
          error: null
        }
      }
      if (sessionSnapshot.session.currentProblemId !== problemId) {
        return {
          ok: true,
          relPath: null,
          absPath: null,
          created: false,
          reusedExisting: false,
          skippedReason: 'not_current_problem',
          problem: null,
          error: null
        }
      }

      const problem = dbContext.problems.findById(problemId)
      if (!problem) {
        return {
          ok: false,
          relPath: null,
          absPath: null,
          created: false,
          reusedExisting: false,
          skippedReason: null,
          problem: null,
          error: 'Problem not found in database.'
        }
      }
      if (problem.status !== 'todo') {
        return {
          ok: true,
          relPath: problem.relPath,
          absPath: null,
          created: false,
          reusedExisting: false,
          skippedReason: 'not_todo',
          problem: toProblemListItem(problem, dbContext.problems.getTags(problem.id)),
          error: null
        }
      }
      if (problem.relPath !== null) {
        return {
          ok: true,
          relPath: problem.relPath,
          absPath: null,
          created: false,
          reusedExisting: true,
          skippedReason: 'already_linked',
          problem: toProblemListItem(problem, dbContext.problems.getTags(problem.id)),
          error: null
        }
      }
      if (!workspacePath) {
        return {
          ok: false,
          relPath: null,
          absPath: null,
          created: false,
          reusedExisting: false,
          skippedReason: null,
          problem: null,
          error: 'Workspace folder is not configured.'
        }
      }
      if (
        problem.contestId === null ||
        problem.idx === null ||
        problem.groupRating === null ||
        !isValidRating(problem.groupRating)
      ) {
        return {
          ok: false,
          relPath: null,
          absPath: null,
          created: false,
          reusedExisting: false,
          skippedReason: null,
          problem: null,
          error:
            'Cannot create a file because this problem is missing a valid rating folder (r_800 to r_3500 in steps of 100).'
        }
      }

      const fileRes = await ensureEmptyTodoFile({
        workspacePath,
        contestId: problem.contestId,
        idx: problem.idx,
        groupRating: problem.groupRating
      })
      if (!fileRes.ok || !fileRes.relPath) {
        return {
          ok: false,
          relPath: null,
          absPath: null,
          created: false,
          reusedExisting: false,
          skippedReason: null,
          problem: null,
          error: fileRes.error ?? 'Could not create empty problem file.'
        }
      }

      const updated = dbContext.problems.updateStatusAndPath({
        id: problem.id,
        status: problem.status,
        relPath: fileRes.relPath
      })
      return {
        ok: true,
        relPath: fileRes.relPath,
        absPath: fileRes.absPath,
        created: fileRes.created,
        reusedExisting: fileRes.reusedExisting,
        skippedReason: null,
        problem: toProblemListItem(updated, dbContext.problems.getTags(updated.id)),
        error: null
      }
    }
  )

  ipcMain.handle(IPC_CHANNELS.WORKSPACE_OPEN_EXTERNAL, async (_event, rawPayload: unknown) => {
    const { url } = validateOpenExternalRequest(rawPayload)
    await shell.openExternal(url)
  })

  ipcMain.handle(
    IPC_CHANNELS.CATALOGUE_SEARCH,
    (_event, rawPayload: unknown): CatalogueSearchItem[] => {
      const filter = validateCatalogueSearchRequest(rawPayload)
      const dbContext = workspaceDbManager.getDbContext()
      if (!dbContext || !dbContext.db.isOpen) {
        return []
      }
      return dbContext.catalogue.search(filter).map((entry) => ({
        contestId: entry.contestId,
        problemIndex: entry.problemIndex,
        displayId: `${entry.contestId}${entry.problemIndex}`,
        name: entry.name,
        rating: entry.rating,
        tags: entry.tags
      }))
    }
  )

  ipcMain.handle(IPC_CHANNELS.SETTINGS_GET_PRACTICE_PREFS, (): PracticePrefsPayload => {
    const dbContext = workspaceDbManager.getDbContext()
    if (!dbContext || !dbContext.db.isOpen) {
      return { showTagsDuringPractice: false }
    }
    const raw = dbContext.settings.get('practice.showTagsDuringPractice')
    return { showTagsDuringPractice: raw === 'true' }
  })

  ipcMain.handle(
    IPC_CHANNELS.SETTINGS_SET_PRACTICE_PREFS,
    (_event, rawPayload: unknown): PracticePrefsPayload => {
      const prefs = validatePracticePrefsPayload(rawPayload)
      const dbContext = workspaceDbManager.requireDbContext()
      dbContext.settings.set(
        'practice.showTagsDuringPractice',
        prefs.showTagsDuringPractice ? 'true' : 'false'
      )
      return prefs
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.SETTINGS_GET_OVERLAY_PREFS,
    async (): Promise<OverlayPrefsResponse> => {
      const userDataDir = app.getPath('userData')
      const settings = await readOverlaySettings(userDataDir)
      const status = deps.shortcutManager?.getStatus()
      return {
        settings,
        shortcutRegistered: status?.registered ?? false,
        shortcutError: status?.error ?? null
      }
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.SETTINGS_SET_OVERLAY_PREFS,
    async (_event, rawPayload: unknown): Promise<OverlayPrefsResponse> => {
      const patch = validateOverlayPrefsPatch(rawPayload)
      const userDataDir = app.getPath('userData')

      let shortcutRegistered = deps.shortcutManager?.getStatus().registered ?? false
      let shortcutError: string | null = deps.shortcutManager?.getStatus().error ?? null
      let validatedShortcut: string | undefined

      if (patch.pauseShortcut !== undefined && deps.shortcutManager) {
        const result = deps.shortcutManager.apply(patch.pauseShortcut)
        shortcutRegistered = result.registered
        shortcutError = result.error
        if (result.ok) {
          validatedShortcut = result.displayAccelerator
        }
      }

      const persisted = await updateOverlaySettings(userDataDir, {
        ...(patch.opacity !== undefined ? { opacity: patch.opacity } : {}),
        ...(patch.pinOverlay !== undefined ? { pinOverlay: patch.pinOverlay } : {}),
        ...(validatedShortcut !== undefined ? { pauseShortcut: validatedShortcut } : {})
      })

      deps.overlayManager?.applySettings(persisted, {
        pinChanged: patch.pinOverlay !== undefined
      })

      return {
        settings: persisted,
        shortcutRegistered,
        shortcutError
      }
    }
  )

  ipcMain.handle(IPC_CHANNELS.OVERLAY_OPEN_MAIN, (event): void => {
    const allowedId = deps.overlayManager?.getWebContentsId() ?? null
    if (!isIpcSenderAuthorized(event.sender.id, allowedId)) {
      throw new Error('Unauthorized overlay IPC sender.')
    }
    deps.openMainWindow?.()
  })

  ipcMain.handle(IPC_CHANNELS.OVERLAY_TOGGLE_PAUSE, (event): void => {
    const allowedId = deps.overlayManager?.getWebContentsId() ?? null
    if (!isIpcSenderAuthorized(event.sender.id, allowedId)) {
      throw new Error('Unauthorized overlay IPC sender.')
    }
    deps.togglePause?.()
  })

  ipcMain.handle(IPC_CHANNELS.SETTINGS_GET_ONEDRIVE_NOTICE, async (event) => {
    assertMainSender(event.sender.id)
    const workspacePath = workspaceDbManager.getWorkspacePath()
    const dismissed = await readOneDriveNoticeDismissed(app.getPath('userData'))
    return {
      isOneDrivePath: isOneDrivePath(workspacePath),
      dismissed
    }
  })

  ipcMain.handle(IPC_CHANNELS.SETTINGS_DISMISS_ONEDRIVE_NOTICE, async (event) => {
    assertMainSender(event.sender.id)
    const workspacePath = workspaceDbManager.getWorkspacePath()
    const dismissed = await setOneDriveNoticeDismissed(app.getPath('userData'), true)
    return {
      isOneDrivePath: isOneDrivePath(workspacePath),
      dismissed
    }
  })

  ipcMain.handle(IPC_CHANNELS.SETTINGS_GET_IGNORED_FOLDERS_NOTICE, async (event) => {
    assertMainSender(event.sender.id)
    const ignoredFolders = workspaceDbManager.getReconcileManager()?.getIgnoredRatingFolders() ?? []
    const signature = getIgnoredFoldersSignature(ignoredFolders)
    const dismissedSig = await readIgnoredFoldersDismissedSignature(app.getPath('userData'))
    return {
      ignoredFolders,
      signature,
      dismissed: ignoredFolders.length > 0 && dismissedSig === signature
    }
  })

  ipcMain.handle(
    IPC_CHANNELS.SETTINGS_DISMISS_IGNORED_FOLDERS_NOTICE,
    async (event, rawPayload: unknown) => {
      assertMainSender(event.sender.id)
      const { signature } = validateDismissIgnoredFoldersNoticeRequest(rawPayload)
      const ignoredFolders =
        workspaceDbManager.getReconcileManager()?.getIgnoredRatingFolders() ?? []
      const currentSig = getIgnoredFoldersSignature(ignoredFolders)
      const savedSig = await setIgnoredFoldersDismissedSignature(app.getPath('userData'), signature)
      return {
        ignoredFolders,
        signature: currentSig,
        dismissed: ignoredFolders.length > 0 && savedSig === currentSig
      }
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.CATALOGUE_LOOKUP,
    async (event, rawPayload: unknown): Promise<CatalogueLookupResult> => {
      assertMainSender(event.sender.id)
      const { problemId } = validateCatalogueLookupRequest(rawPayload)
      const parsed = parseCodeforcesId(problemId)
      if (!parsed) {
        return {
          status: 'invalid_id',
          message: `Invalid Codeforces problem ID "${problemId}". Use a format like 1367B or 1367A1.`
        }
      }

      const dbContext = workspaceDbManager.getDbContext()
      if (!dbContext) {
        return {
          status: 'catalogue_empty',
          displayId: parsed.displayId,
          message:
            "Couldn't verify yet because the problem list hasn't been downloaded. Sync updates the list."
        }
      }

      const meta = dbContext.catalogue.getMeta()
      const totalCount = dbContext.catalogue.count()
      if (!meta || totalCount === 0) {
        return {
          status: 'catalogue_empty',
          displayId: parsed.displayId,
          message:
            "Couldn't verify yet because the problem list hasn't been downloaded. Sync updates the list."
        }
      }

      const entry = dbContext.catalogue.findByContestAndIndex(parsed.contestId, parsed.problemIndex)
      if (entry) {
        return {
          status: 'found',
          displayId: parsed.displayId,
          entry: {
            contestId: entry.contestId,
            problemIndex: entry.problemIndex,
            name: entry.name,
            rating: entry.rating,
            tags: entry.tags
          }
        }
      }

      const lastUpdated = meta.fetchedAt ? meta.fetchedAt.slice(0, 10) : 'unknown date'
      return {
        status: 'not_found',
        displayId: parsed.displayId,
        lastUpdated: meta.fetchedAt,
        message: `Problem ${parsed.displayId} was not found in the cached Codeforces problem list (last updated ${lastUpdated}).`
      }
    }
  )

  ipcMain.handle(IPC_CHANNELS.UPDATES_GET_STATE, async (event): Promise<UpdateStatePayload> => {
    assertMainSender(event.sender.id)
    if (!deps.updaterService) {
      return {
        status: 'idle',
        currentVersion: app.getVersion(),
        availableVersion: null,
        releaseNotes: null,
        progressPercent: null,
        lastCheckedAt: null,
        autoCheck: true,
        isPackaged: deps.isPackaged ?? app.isPackaged,
        message: 'Updates work only in the installed app'
      }
    }
    return deps.updaterService.loadState()
  })

  ipcMain.handle(IPC_CHANNELS.UPDATES_CHECK, async (event): Promise<UpdateStatePayload> => {
    assertMainSender(event.sender.id)
    if (!deps.updaterService) {
      throw new Error('Updater service is not available.')
    }
    return deps.updaterService.checkForUpdates({ silent: false })
  })

  ipcMain.handle(IPC_CHANNELS.UPDATES_DOWNLOAD, async (event): Promise<UpdateActionResult> => {
    assertMainSender(event.sender.id)
    if (!deps.updaterService) {
      throw new Error('Updater service is not available.')
    }
    return deps.updaterService.downloadUpdate()
  })

  ipcMain.handle(IPC_CHANNELS.UPDATES_INSTALL, async (event): Promise<UpdateActionResult> => {
    assertMainSender(event.sender.id)
    if (!deps.updaterService) {
      throw new Error('Updater service is not available.')
    }
    return deps.updaterService.installUpdate()
  })

  ipcMain.handle(
    IPC_CHANNELS.UPDATES_SET_AUTO_CHECK,
    async (event, rawPayload: unknown): Promise<UpdateStatePayload> => {
      assertMainSender(event.sender.id)
      const { autoCheck } = validateSetAutoCheckUpdatesRequest(rawPayload)
      if (!deps.updaterService) {
        throw new Error('Updater service is not available.')
      }
      return deps.updaterService.setAutoCheck(autoCheck)
    }
  )

  ipcMain.handle(IPC_CHANNELS.REMINDERS_GET, async (event): Promise<ReminderSettingsPayload> => {
    assertMainSender(event.sender.id)
    if (!deps.reminderService) {
      throw new Error('Reminder service is not available.')
    }
    const settings = await deps.reminderService.getSettings()
    return {
      ...settings,
      supported: deps.reminderService.isSupported()
    }
  })

  ipcMain.handle(
    IPC_CHANNELS.REMINDERS_SET,
    async (event, rawPayload: unknown): Promise<ReminderSettingsPayload> => {
      assertMainSender(event.sender.id)
      const patch = validateReminderSettingsPatch(rawPayload)
      if (!deps.reminderService) {
        throw new Error('Reminder service is not available.')
      }
      const settings = await deps.reminderService.setSettings(patch)
      return {
        ...settings,
        supported: deps.reminderService.isSupported()
      }
    }
  )

  ipcMain.handle(IPC_CHANNELS.REMINDERS_SEND_TEST, (event): SendTestReminderResult => {
    assertMainSender(event.sender.id)
    if (!deps.reminderService) {
      throw new Error('Reminder service is not available.')
    }
    return deps.reminderService.sendTestNotification()
  })
}
