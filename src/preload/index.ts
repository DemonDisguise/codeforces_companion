import { contextBridge, ipcRenderer } from 'electron'
import {
  IPC_CHANNELS,
  type AddProblemRequest,
  type AnalyticsRange,
  type ApplyGitignoreRequest,
  type ApplySyncSuggestionsBatchRequest,
  type AttemptHistoryRequest,
  type CatalogueLookupRequest,
  type CatalogueSearchRequest,
  type CfSyncProgressEvent,
  type ClassifyPreviewRequest,
  type ClassifyProblemRequest,
  type ClearApiCacheRequest,
  type CommitImportRequest,
  type CommitMessageRequest,
  type CompanionApi,
  type CopyCommitMessageRequest,
  type DeleteAllDataRequest,
  type DismissAttemptedRequest,
  type DismissIgnoredFoldersNoticeRequest,
  type EnsureTodoFileRequest,
  type ExportDataRequest,
  type IgnoreSyncSuggestionRequest,
  type IgnoreSyncSuggestionsBatchRequest,
  type IgnoredFoldersNoticePayload,
  type OpenExternalRequest,
  type OverlayPrefsPatch,
  type OneDriveNoticePayload,
  type PingRequest,
  type PracticePrefsPayload,
  type PracticeSessionSnapshot,
  type ProblemListFilter,
  type ReconcileAcceptBatchRequest,
  type ReconcileAcceptRequest,
  type ReconcileIgnoreBatchRequest,
  type ReconcileItemRequest,
  type ReconcileRunRequest,
  type ReconcileStatePayload,
  type ReminderSettingsPatch,
  type ReportDateRequest,
  type ReportOpenFileRequest,
  type ReportSetReflectionRequest,
  type ReportsPrefsPatch,
  type RestoreFromBackupRequest,
  type RestoreSnapshotRequest,
  type RevealBackupRequest,
  type RevealFileRequest,
  type SetAutoCheckUpdatesRequest,
  type SessionEditSegmentRequest,
  type SessionIdRequest,
  type SessionRecordOutcomeRequest,
  type SessionRecoverDecisionRequest,
  type SessionSetCurrentProblemRequest,
  type SessionStartRequest,
  type SessionUpdateQueueRequest,
  type SyncCatalogueRequest,
  type UpdateStatePayload,
  type ValidateRestoreTargetRequest,
  type VerifyHandleRequest,
  type WorkspacePathRequest
} from '../shared/ipc'

const companionApi: CompanionApi = {
  getAppInfo: () => ipcRenderer.invoke(IPC_CHANNELS.APP_GET_INFO),
  ping: (payload: PingRequest) => ipcRenderer.invoke(IPC_CHANNELS.APP_PING, payload),
  getWorkspaceStatus: () => ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_GET_STATUS),
  pickWorkspaceFolder: () => ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_PICK_FOLDER),
  setWorkspacePath: (payload: WorkspacePathRequest) =>
    ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_SET_PATH, payload),
  scanWorkspace: (payload: WorkspacePathRequest) =>
    ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_SCAN, payload),
  revealFile: (payload: RevealFileRequest) =>
    ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_REVEAL_FILE, payload),
  commitImport: (payload: CommitImportRequest) =>
    ipcRenderer.invoke(IPC_CHANNELS.IMPORT_COMMIT, payload),
  listProblems: (filter?: ProblemListFilter) =>
    ipcRenderer.invoke(IPC_CHANNELS.PROBLEMS_LIST, filter),
  addProblem: (payload: AddProblemRequest) =>
    ipcRenderer.invoke(IPC_CHANNELS.PROBLEMS_ADD, payload),
  previewClassify: (payload: ClassifyPreviewRequest) =>
    ipcRenderer.invoke(IPC_CHANNELS.PROBLEMS_PREVIEW_CLASSIFY, payload),
  classifyProblem: (payload: ClassifyProblemRequest) =>
    ipcRenderer.invoke(IPC_CHANNELS.PROBLEMS_CLASSIFY, payload),
  getStartupRecovery: () => ipcRenderer.invoke(IPC_CHANNELS.JOURNAL_GET_STARTUP_RECOVERY),
  getReconcileState: () => ipcRenderer.invoke(IPC_CHANNELS.RECONCILE_GET_STATE),
  runReconcile: (payload?: ReconcileRunRequest) =>
    ipcRenderer.invoke(IPC_CHANNELS.RECONCILE_RUN, payload),
  acceptReconcileItem: (payload: ReconcileAcceptRequest) =>
    ipcRenderer.invoke(IPC_CHANNELS.RECONCILE_ACCEPT, payload),
  previewRevertReconcileItem: (payload: ReconcileItemRequest) =>
    ipcRenderer.invoke(IPC_CHANNELS.RECONCILE_PREVIEW_REVERT, payload),
  revertReconcileItem: (payload: ReconcileItemRequest) =>
    ipcRenderer.invoke(IPC_CHANNELS.RECONCILE_REVERT, payload),
  ignoreReconcileItem: (payload: ReconcileItemRequest) =>
    ipcRenderer.invoke(IPC_CHANNELS.RECONCILE_IGNORE, payload),
  acceptReconcileBatch: (payload: ReconcileAcceptBatchRequest) =>
    ipcRenderer.invoke(IPC_CHANNELS.RECONCILE_ACCEPT_BATCH, payload),
  ignoreReconcileBatch: (payload: ReconcileIgnoreBatchRequest) =>
    ipcRenderer.invoke(IPC_CHANNELS.RECONCILE_IGNORE_BATCH, payload),
  onReconcileUpdated: (listener: (state: ReconcileStatePayload) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, state: ReconcileStatePayload): void => {
      listener(state)
    }
    ipcRenderer.on(IPC_CHANNELS.RECONCILE_UPDATED, handler)
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.RECONCILE_UPDATED, handler)
    }
  },
  getGitStatus: () => ipcRenderer.invoke(IPC_CHANNELS.GIT_GET_STATUS),
  applyGitignore: (payload?: ApplyGitignoreRequest) =>
    ipcRenderer.invoke(IPC_CHANNELS.GIT_APPLY_GITIGNORE, payload),
  getSuggestedCommitMessage: (payload?: CommitMessageRequest) =>
    ipcRenderer.invoke(IPC_CHANNELS.GIT_GET_COMMIT_MESSAGE, payload),
  copyCommitMessage: (payload: CopyCommitMessageRequest) =>
    ipcRenderer.invoke(IPC_CHANNELS.GIT_COPY_COMMIT_MESSAGE, payload),
  getCatalogueStatus: () => ipcRenderer.invoke(IPC_CHANNELS.CF_GET_CATALOGUE_STATUS),
  syncCatalogue: (payload?: SyncCatalogueRequest) =>
    ipcRenderer.invoke(IPC_CHANNELS.CF_SYNC_CATALOGUE, payload),
  getCfAccountStatus: () => ipcRenderer.invoke(IPC_CHANNELS.CF_GET_ACCOUNT_STATUS),
  verifyAndSaveHandle: (payload: VerifyHandleRequest) =>
    ipcRenderer.invoke(IPC_CHANNELS.CF_VERIFY_AND_SAVE_HANDLE, payload),
  removeCfHandle: () => ipcRenderer.invoke(IPC_CHANNELS.CF_REMOVE_HANDLE),
  syncSubmissions: () => ipcRenderer.invoke(IPC_CHANNELS.CF_SYNC_SUBMISSIONS),
  cancelCfSync: () => ipcRenderer.invoke(IPC_CHANNELS.CF_CANCEL_SYNC),
  onCfSyncProgress: (listener: (event: CfSyncProgressEvent) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, progress: CfSyncProgressEvent): void => {
      listener(progress)
    }
    ipcRenderer.on(IPC_CHANNELS.CF_SYNC_PROGRESS, handler)
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.CF_SYNC_PROGRESS, handler)
    }
  },
  getSyncSuggestions: () => ipcRenderer.invoke(IPC_CHANNELS.CF_GET_SYNC_SUGGESTIONS),
  ignoreSyncSuggestion: (payload: IgnoreSyncSuggestionRequest) =>
    ipcRenderer.invoke(IPC_CHANNELS.CF_IGNORE_SYNC_SUGGESTION, payload),
  ignoreSyncSuggestionsBatch: (payload: IgnoreSyncSuggestionsBatchRequest) =>
    ipcRenderer.invoke(IPC_CHANNELS.CF_IGNORE_SYNC_SUGGESTIONS_BATCH, payload),
  applySyncSuggestionsBatch: (payload: ApplySyncSuggestionsBatchRequest) =>
    ipcRenderer.invoke(IPC_CHANNELS.CF_APPLY_SYNC_SUGGESTIONS_BATCH, payload),
  getDatabaseInfo: () => ipcRenderer.invoke(IPC_CHANNELS.DB_GET_INFO),
  revealDatabasePath: () => ipcRenderer.invoke(IPC_CHANNELS.DB_REVEAL_PATH),
  listSnapshots: () => ipcRenderer.invoke(IPC_CHANNELS.DB_LIST_SNAPSHOTS),
  restoreSnapshot: (payload: RestoreSnapshotRequest) =>
    ipcRenderer.invoke(IPC_CHANNELS.DB_RESTORE_SNAPSHOT, payload),
  getStorageOverview: () => ipcRenderer.invoke(IPC_CHANNELS.STORAGE_GET_OVERVIEW),
  backupNow: () => ipcRenderer.invoke(IPC_CHANNELS.STORAGE_BACKUP_NOW),
  listManualBackups: () => ipcRenderer.invoke(IPC_CHANNELS.STORAGE_LIST_BACKUPS),
  revealManualBackup: (payload: RevealBackupRequest) =>
    ipcRenderer.invoke(IPC_CHANNELS.STORAGE_REVEAL_BACKUP, payload),
  pickRestoreFile: () => ipcRenderer.invoke(IPC_CHANNELS.STORAGE_PICK_RESTORE_FILE),
  validateRestoreTarget: (payload: ValidateRestoreTargetRequest) =>
    ipcRenderer.invoke(IPC_CHANNELS.STORAGE_VALIDATE_RESTORE_TARGET, payload),
  restoreFromBackup: (payload: RestoreFromBackupRequest) =>
    ipcRenderer.invoke(IPC_CHANNELS.STORAGE_RESTORE_FROM_BACKUP, payload),
  checkIntegrityFull: () => ipcRenderer.invoke(IPC_CHANNELS.STORAGE_CHECK_INTEGRITY),
  clearApiCache: (payload?: ClearApiCacheRequest) =>
    ipcRenderer.invoke(IPC_CHANNELS.STORAGE_CLEAR_API_CACHE, payload),
  exportData: (payload?: ExportDataRequest) =>
    ipcRenderer.invoke(IPC_CHANNELS.STORAGE_EXPORT_DATA, payload),
  clearOldLogs: () => ipcRenderer.invoke(IPC_CHANNELS.STORAGE_CLEAR_OLD_LOGS),
  deleteAllAppData: (payload: DeleteAllDataRequest) =>
    ipcRenderer.invoke(IPC_CHANNELS.STORAGE_DELETE_ALL_DATA, payload),
  getCurrentSession: () => ipcRenderer.invoke(IPC_CHANNELS.SESSION_GET_CURRENT),
  startSession: (payload: SessionStartRequest) =>
    ipcRenderer.invoke(IPC_CHANNELS.SESSION_START, payload),
  pauseSession: (payload: SessionIdRequest) =>
    ipcRenderer.invoke(IPC_CHANNELS.SESSION_PAUSE, payload),
  resumeSession: (payload: SessionIdRequest) =>
    ipcRenderer.invoke(IPC_CHANNELS.SESSION_RESUME, payload),
  finishSession: (payload: SessionIdRequest) =>
    ipcRenderer.invoke(IPC_CHANNELS.SESSION_FINISH, payload),
  setSessionCurrentProblem: (payload: SessionSetCurrentProblemRequest) =>
    ipcRenderer.invoke(IPC_CHANNELS.SESSION_SET_CURRENT_PROBLEM, payload),
  recordSessionOutcome: (payload: SessionRecordOutcomeRequest) =>
    ipcRenderer.invoke(IPC_CHANNELS.SESSION_RECORD_OUTCOME, payload),
  updateSessionQueue: (payload: SessionUpdateQueueRequest) =>
    ipcRenderer.invoke(IPC_CHANNELS.SESSION_UPDATE_QUEUE, payload),
  recoverSessionDecision: (payload: SessionRecoverDecisionRequest) =>
    ipcRenderer.invoke(IPC_CHANNELS.SESSION_RECOVER_DECISION, payload),
  editSessionSegment: (payload: SessionEditSegmentRequest) =>
    ipcRenderer.invoke(IPC_CHANNELS.SESSION_EDIT_SEGMENT, payload),
  getAttemptHistory: (payload: AttemptHistoryRequest) =>
    ipcRenderer.invoke(IPC_CHANNELS.SESSION_GET_ATTEMPT_HISTORY, payload),
  ensureTodoFile: (payload: EnsureTodoFileRequest) =>
    ipcRenderer.invoke(IPC_CHANNELS.SESSION_ENSURE_TODO_FILE, payload),
  openExternal: (payload: OpenExternalRequest) =>
    ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_OPEN_EXTERNAL, payload),
  searchCatalogue: (payload?: CatalogueSearchRequest) =>
    ipcRenderer.invoke(IPC_CHANNELS.CATALOGUE_SEARCH, payload),
  getPracticePrefs: () => ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_GET_PRACTICE_PREFS),
  setPracticePrefs: (payload: PracticePrefsPayload) =>
    ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_SET_PRACTICE_PREFS, payload),
  getOverlayPrefs: () => ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_GET_OVERLAY_PREFS),
  setOverlayPrefs: (payload: OverlayPrefsPatch) =>
    ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_SET_OVERLAY_PREFS, payload),
  onSessionUpdated: (listener: (snapshot: PracticeSessionSnapshot | null) => void) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      snapshot: PracticeSessionSnapshot | null
    ): void => {
      listener(snapshot)
    }
    ipcRenderer.on(IPC_CHANNELS.SESSION_UPDATED, handler)
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.SESSION_UPDATED, handler)
    }
  },
  getDashboardSummary: () => ipcRenderer.invoke(IPC_CHANNELS.DASHBOARD_GET_SUMMARY),
  dismissAttempted: (payload: DismissAttemptedRequest) =>
    ipcRenderer.invoke(IPC_CHANNELS.DASHBOARD_DISMISS_ATTEMPTED, payload),
  getReportReflection: (payload: ReportDateRequest) =>
    ipcRenderer.invoke(IPC_CHANNELS.REPORTS_GET_REFLECTION, payload),
  setReportReflection: (payload: ReportSetReflectionRequest) =>
    ipcRenderer.invoke(IPC_CHANNELS.REPORTS_SET_REFLECTION, payload),
  listReportDays: () => ipcRenderer.invoke(IPC_CHANNELS.REPORTS_LIST_DAYS),
  getReportDay: (payload: ReportDateRequest) =>
    ipcRenderer.invoke(IPC_CHANNELS.REPORTS_GET_DAY, payload),
  openReportFile: (payload: ReportOpenFileRequest) =>
    ipcRenderer.invoke(IPC_CHANNELS.REPORTS_OPEN_FILE, payload),
  rebuildAllReports: () => ipcRenderer.invoke(IPC_CHANNELS.REPORTS_REBUILD_ALL),
  getReportsStatus: () => ipcRenderer.invoke(IPC_CHANNELS.REPORTS_GET_STATUS),
  getAnalyticsOverview: (range: AnalyticsRange) =>
    ipcRenderer.invoke(IPC_CHANNELS.ANALYTICS_GET_OVERVIEW, range),
  getReportsPrefs: () => ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_GET_REPORTS_PREFS),
  setReportsPrefs: (payload: ReportsPrefsPatch) =>
    ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_SET_REPORTS_PREFS, payload),
  getOneDriveNotice: (): Promise<OneDriveNoticePayload> =>
    ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_GET_ONEDRIVE_NOTICE),
  dismissOneDriveNotice: (): Promise<OneDriveNoticePayload> =>
    ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_DISMISS_ONEDRIVE_NOTICE),
  getIgnoredFoldersNotice: (): Promise<IgnoredFoldersNoticePayload> =>
    ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_GET_IGNORED_FOLDERS_NOTICE),
  dismissIgnoredFoldersNotice: (
    payload: DismissIgnoredFoldersNoticeRequest
  ): Promise<IgnoredFoldersNoticePayload> =>
    ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_DISMISS_IGNORED_FOLDERS_NOTICE, payload),
  lookupCatalogueProblem: (payload: CatalogueLookupRequest) =>
    ipcRenderer.invoke(IPC_CHANNELS.CATALOGUE_LOOKUP, payload),
  getUpdateState: () => ipcRenderer.invoke(IPC_CHANNELS.UPDATES_GET_STATE),
  checkForUpdates: () => ipcRenderer.invoke(IPC_CHANNELS.UPDATES_CHECK),
  downloadUpdate: () => ipcRenderer.invoke(IPC_CHANNELS.UPDATES_DOWNLOAD),
  installUpdate: () => ipcRenderer.invoke(IPC_CHANNELS.UPDATES_INSTALL),
  setAutoCheckUpdates: (payload: SetAutoCheckUpdatesRequest) =>
    ipcRenderer.invoke(IPC_CHANNELS.UPDATES_SET_AUTO_CHECK, payload),
  onUpdateStateChanged: (listener: (state: UpdateStatePayload) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, state: UpdateStatePayload): void => {
      listener(state)
    }
    ipcRenderer.on(IPC_CHANNELS.UPDATES_STATE_CHANGED, handler)
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.UPDATES_STATE_CHANGED, handler)
    }
  },
  getRemindersSettings: () => ipcRenderer.invoke(IPC_CHANNELS.REMINDERS_GET),
  setRemindersSettings: (payload: ReminderSettingsPatch) =>
    ipcRenderer.invoke(IPC_CHANNELS.REMINDERS_SET, payload),
  sendTestReminder: () => ipcRenderer.invoke(IPC_CHANNELS.REMINDERS_SEND_TEST),
  onNavigateDashboard: (listener: () => void) => {
    const handler = (): void => {
      listener()
    }
    ipcRenderer.on(IPC_CHANNELS.REMINDERS_NAVIGATE_DASHBOARD, handler)
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.REMINDERS_NAVIGATE_DASHBOARD, handler)
    }
  }
}

if (process.contextIsolated) {
  contextBridge.exposeInMainWorld('companion', companionApi)
}
