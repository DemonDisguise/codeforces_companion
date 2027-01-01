import { isValidRating } from './ratingFolder'
import { GITIGNORE_MANAGED_ENTRIES } from '../core/gitignore'
import { isValidReminderTime } from '../core/reminder'
import {
  isValidLocalDateKey,
  MAX_REFLECTION_LENGTH,
  validateReportsFolderName
} from '../core/reports'
import type { AnalyticsOverview, AnalyticsRange } from './analytics'
import type {
  DailyReportData,
  FolderLocation,
  GitignoreProposal,
  MoveTargetStatus,
  OverlaySettings,
  OverlayTimerPayload,
  PracticeSessionSnapshot,
  ProblemAttemptHistorySummary,
  ReconcileItem,
  SessionOutcome,
  SessionRecoveryDecision,
  WorkspaceScanResult
} from '../core'

export type { OverlayTimerPayload, PracticeSessionSnapshot }

export const IPC_CHANNELS = {
  APP_GET_INFO: 'app:getInfo',
  APP_PING: 'app:ping',
  WORKSPACE_GET_STATUS: 'workspace:getStatus',
  WORKSPACE_PICK_FOLDER: 'workspace:pickFolder',
  WORKSPACE_SET_PATH: 'workspace:setPath',
  WORKSPACE_SCAN: 'workspace:scan',
  WORKSPACE_REVEAL_FILE: 'workspace:revealFile',
  IMPORT_COMMIT: 'import:commit',
  PROBLEMS_LIST: 'problems:list',
  PROBLEMS_ADD: 'problems:add',
  PROBLEMS_PREVIEW_CLASSIFY: 'problems:previewClassify',
  PROBLEMS_CLASSIFY: 'problems:classify',
  JOURNAL_GET_STARTUP_RECOVERY: 'journal:getStartupRecovery',
  RECONCILE_GET_STATE: 'reconcile:getState',
  RECONCILE_RUN: 'reconcile:run',
  RECONCILE_ACCEPT: 'reconcile:accept',
  RECONCILE_PREVIEW_REVERT: 'reconcile:previewRevert',
  RECONCILE_REVERT: 'reconcile:revert',
  RECONCILE_IGNORE: 'reconcile:ignore',
  RECONCILE_ACCEPT_BATCH: 'reconcile:acceptBatch',
  RECONCILE_IGNORE_BATCH: 'reconcile:ignoreBatch',
  RECONCILE_UPDATED: 'reconcile:updated',
  GIT_GET_STATUS: 'git:getStatus',
  GIT_APPLY_GITIGNORE: 'git:applyGitignore',
  GIT_GET_COMMIT_MESSAGE: 'git:getCommitMessage',
  GIT_COPY_COMMIT_MESSAGE: 'git:copyCommitMessage',
  CF_GET_CATALOGUE_STATUS: 'cf:getCatalogueStatus',
  CF_SYNC_CATALOGUE: 'cf:syncCatalogue',
  CF_GET_ACCOUNT_STATUS: 'cf:getAccountStatus',
  CF_VERIFY_AND_SAVE_HANDLE: 'cf:verifyAndSaveHandle',
  CF_REMOVE_HANDLE: 'cf:removeHandle',
  CF_SYNC_SUBMISSIONS: 'cf:syncSubmissions',
  CF_CANCEL_SYNC: 'cf:cancelSync',
  CF_SYNC_PROGRESS: 'cf:syncProgress',
  CF_GET_SYNC_SUGGESTIONS: 'cf:getSyncSuggestions',
  CF_IGNORE_SYNC_SUGGESTION: 'cf:ignoreSyncSuggestion',
  CF_IGNORE_SYNC_SUGGESTIONS_BATCH: 'cf:ignoreSyncSuggestionsBatch',
  CF_APPLY_SYNC_SUGGESTIONS_BATCH: 'cf:applySyncSuggestionsBatch',
  DB_GET_INFO: 'db:getInfo',
  DB_REVEAL_PATH: 'db:revealPath',
  DB_LIST_SNAPSHOTS: 'db:listSnapshots',
  DB_RESTORE_SNAPSHOT: 'db:restoreSnapshot',
  STORAGE_GET_OVERVIEW: 'storage:getOverview',
  STORAGE_BACKUP_NOW: 'storage:backupNow',
  STORAGE_LIST_BACKUPS: 'storage:listBackups',
  STORAGE_REVEAL_BACKUP: 'storage:revealBackup',
  STORAGE_PICK_RESTORE_FILE: 'storage:pickRestoreFile',
  STORAGE_VALIDATE_RESTORE_TARGET: 'storage:validateRestoreTarget',
  STORAGE_RESTORE_FROM_BACKUP: 'storage:restoreFromBackup',
  STORAGE_CHECK_INTEGRITY: 'storage:checkIntegrity',
  STORAGE_CLEAR_API_CACHE: 'storage:clearApiCache',
  STORAGE_EXPORT_DATA: 'storage:exportData',
  STORAGE_CLEAR_OLD_LOGS: 'storage:clearOldLogs',
  STORAGE_DELETE_ALL_DATA: 'storage:deleteAllData',
  SESSION_GET_CURRENT: 'session:getCurrent',
  SESSION_START: 'session:start',
  SESSION_PAUSE: 'session:pause',
  SESSION_RESUME: 'session:resume',
  SESSION_FINISH: 'session:finish',
  SESSION_SET_CURRENT_PROBLEM: 'session:setCurrentProblem',
  SESSION_RECORD_OUTCOME: 'session:recordOutcome',
  SESSION_UPDATE_QUEUE: 'session:updateQueue',
  SESSION_RECOVER_DECISION: 'session:recoverDecision',
  SESSION_EDIT_SEGMENT: 'session:editSegment',
  SESSION_GET_ATTEMPT_HISTORY: 'session:getAttemptHistory',
  SESSION_ENSURE_TODO_FILE: 'session:ensureTodoFile',
  WORKSPACE_OPEN_EXTERNAL: 'workspace:openExternal',
  CATALOGUE_SEARCH: 'catalogue:search',
  CATALOGUE_LOOKUP: 'catalogue:lookup',
  SETTINGS_GET_PRACTICE_PREFS: 'settings:getPracticePrefs',
  SETTINGS_SET_PRACTICE_PREFS: 'settings:setPracticePrefs',
  SETTINGS_GET_OVERLAY_PREFS: 'settings:getOverlayPrefs',
  SETTINGS_SET_OVERLAY_PREFS: 'settings:setOverlayPrefs',
  SESSION_UPDATED: 'session:updated',
  DASHBOARD_GET_SUMMARY: 'dashboard:getSummary',
  DASHBOARD_DISMISS_ATTEMPTED: 'dashboard:dismissAttempted',
  REPORTS_GET_REFLECTION: 'reports:getReflection',
  REPORTS_SET_REFLECTION: 'reports:setReflection',
  REPORTS_LIST_DAYS: 'reports:listDays',
  REPORTS_GET_DAY: 'reports:getDay',
  REPORTS_OPEN_FILE: 'reports:openFile',
  REPORTS_REBUILD_ALL: 'reports:rebuildAll',
  REPORTS_GET_STATUS: 'reports:getStatus',
  ANALYTICS_GET_OVERVIEW: 'analytics:getOverview',
  SETTINGS_GET_REPORTS_PREFS: 'settings:getReportsPrefs',
  SETTINGS_SET_REPORTS_PREFS: 'settings:setReportsPrefs',
  SETTINGS_GET_ONEDRIVE_NOTICE: 'settings:getOneDriveNotice',
  SETTINGS_DISMISS_ONEDRIVE_NOTICE: 'settings:dismissOneDriveNotice',
  SETTINGS_GET_IGNORED_FOLDERS_NOTICE: 'settings:getIgnoredFoldersNotice',
  SETTINGS_DISMISS_IGNORED_FOLDERS_NOTICE: 'settings:dismissIgnoredFoldersNotice',
  OVERLAY_STATE: 'overlay:state',
  OVERLAY_OPEN_MAIN: 'overlay:openMain',
  OVERLAY_TOGGLE_PAUSE: 'overlay:togglePause',
  UPDATES_GET_STATE: 'updates:getState',
  UPDATES_CHECK: 'updates:check',
  UPDATES_DOWNLOAD: 'updates:download',
  UPDATES_INSTALL: 'updates:install',
  UPDATES_SET_AUTO_CHECK: 'updates:setAutoCheck',
  UPDATES_STATE_CHANGED: 'updates:stateChanged',
  REMINDERS_GET: 'reminders:get',
  REMINDERS_SET: 'reminders:set',
  REMINDERS_SEND_TEST: 'reminders:sendTest',
  REMINDERS_NAVIGATE_DASHBOARD: 'reminders:navigateDashboard'
} as const

export type ProblemStatus = 'unreviewed' | 'todo' | 'attempted' | 'later' | 'solved'

export const VALID_PROBLEM_STATUSES: readonly ProblemStatus[] = [
  'unreviewed',
  'todo',
  'attempted',
  'later',
  'solved'
]

export interface AppInfo {
  name: string
  version: string
  platform: string
  electronVersion: string
}

export interface PingRequest {
  message: string
}

export interface PingResponse {
  reply: string
  timestamp: string
}

export type WorkspaceStatus =
  | { state: 'unconfigured' }
  | { state: 'ready'; path: string }
  | { state: 'missing'; path: string; reason: string }

export type PickFolderResult =
  { canceled: true } | { canceled: false; path: string; valid: boolean; reason?: string }

export interface WorkspacePathRequest {
  path: string
}

export interface WorkspaceScanPayload {
  scan: WorkspaceScanResult
  hasGit: boolean
  hasGitignore: boolean
}

export interface CommitImportRequest {
  workspacePath: string
  decisions: Record<string, ProblemStatus>
}

export interface CommitImportResult {
  importedCount: number
  skippedExistingCount: number
  skippedConflictCount: number
  unrecognisedCount: number
}

export interface ProblemListFilter {
  status?: ProblemStatus
  rating?: number
  tag?: string
  search?: string
}

export interface ProblemListItem {
  id: number
  key: string
  displayId: string
  contestId: number | null
  idx: string | null
  name: string | null
  groupRating: number | null
  catalogueRating: number | null
  status: ProblemStatus
  relPath: string | null
  folder: string | null
  tags: string[]
  createdAt: string
  cfAttempts: number
  cfSolvedOnCf: boolean
  cfFirstAcceptedAt: string | null
  cfLastVerdict: string | null
}

export type ProblemStatusCounts = Record<ProblemStatus | 'all', number>

export interface ProblemLibraryPayload {
  problems: ProblemListItem[]
  counts: ProblemStatusCounts
  availableRatings: number[]
  availableTags: string[]
}

export interface AddProblemRequest {
  problemId: string
  groupRating: number
  confirmCreateRatingFolder?: boolean
}

export interface AddProblemResult {
  created: boolean
  needsRatingFolderConfirm: boolean
  ratingFolderName: string
  problem: ProblemListItem | null
}

export interface ClassifyPreviewRequest {
  problemId: number
  toStatus: MoveTargetStatus
}

export interface ClassifyPreviewResult {
  ok: boolean
  problemId: number
  displayId: string
  fromStatus: ProblemStatus
  toStatus: MoveTargetStatus
  needsFileMove: boolean
  sourceRelPath: string | null
  destinationRelPath: string | null
  sourceAbsPath: string | null
  destinationAbsPath: string | null
  collision: boolean
  collidingPath: string | null
  requiresSolvedDemotionWarning: boolean
  warningMessage: string | null
  error: string | null
}

export interface ClassifyProblemRequest {
  problemId: number
  toStatus: MoveTargetStatus
  confirmSolvedDemotion?: boolean
  sessionId?: number | null
}

export interface ClassifyProblemResult {
  ok: boolean
  problem: ProblemListItem | null
  collision: boolean
  sourceAbsPath: string | null
  destinationAbsPath: string | null
  collidingPath: string | null
  lockedFileError: boolean
  error: string | null
}

export interface RevealFileRequest {
  path: string
}

export interface StartupRecoveryItem {
  journalId: number
  sourceRelPath: string
  destinationRelPath: string
  outcome:
    | 'completed_on_disk'
    | 'reverted_to_source'
    | 'both_exist'
    | 'missing_both'
    | 'workspace_unavailable'
  message: string
}

export interface StartupRecoveryReport {
  reconciledCount: number
  items: StartupRecoveryItem[]
}

export interface ReconcileStatePayload {
  items: ReconcileItem[]
  movedCount: number
  missingCount: number
  newFileCount: number
  cameBackCount: number
  conflictCount: number
  totalCount: number
  needsInitialImport: boolean
  looksEmptyWarning: boolean
  lastCheckedAt: string | null
}

export interface ScanChangesSummary {
  newFilesCount: number
  missingFilesCount: number
  movedOutsideCount: number
  cameBackCount: number
  conflictCount: number
  summaryText: string
}

export interface ReconcileRunRequest {
  clearIgnored?: boolean
}

export interface ReconcileRunPayload {
  state: ReconcileStatePayload
  scanPayload: WorkspaceScanPayload
  changesSinceLastScan: ScanChangesSummary
}

export interface ReconcileAcceptRequest {
  itemId: string
  targetStatus?: ProblemStatus
  confirmSolved?: boolean
}

export interface ReconcileAcceptResponse {
  ok: boolean
  message: string | null
  error: string | null
  state: ReconcileStatePayload
}

export interface ReconcileAcceptBatchRequest {
  items: ReconcileAcceptRequest[]
}

export interface ReconcileAcceptBatchResponse {
  ok: boolean
  acceptedCount: number
  failedCount: number
  message: string | null
  error: string | null
  state: ReconcileStatePayload
}

export interface ReconcileIgnoreBatchRequest {
  itemIds: string[]
}

export interface GitFileEntry {
  path: string
  status: string
}

export interface GitStatusPayload {
  gitInstalled: boolean
  gitVersion: string | null
  isRepo: boolean
  repoRoot: string | null
  isWorkspaceRepoRoot: boolean
  branch: string | null
  changedFiles: GitFileEntry[]
  untrackedFiles: GitFileEntry[]
  todoIgnored: boolean
  attemptedIgnored: boolean
  laterIgnored: boolean
  reportsIgnored: boolean
  gitignoreProposal: GitignoreProposal
  error: string | null
}

export interface ApplyGitignoreRequest {
  entries?: string[]
}

export interface ApplyGitignoreResult {
  applied: boolean
  addedEntries: string[]
  gitStatus: GitStatusPayload
}

export interface CommitMessageRequest {
  localDate?: string
}

export interface CommitMessagePayload {
  localDate: string
  todayDate: string
  message: string | null
  activityDates: string[]
  mostRecentActivityDate: string | null
  hasWorkspace: boolean
}

export interface CopyCommitMessageRequest {
  text: string
}

export interface CopyCommitMessageResult {
  ok: true
}

export interface CatalogueStatusPayload {
  fetchedAt: string | null
  count: number
  isFresh: boolean
}

export interface SyncCatalogueRequest {
  force?: boolean
}

export interface SyncCatalogueResult {
  ok: boolean
  synced: boolean
  skippedFresh: boolean
  status: CatalogueStatusPayload
  error: string | null
}

export interface ReconcileItemRequest {
  itemId: string
}

export interface ReconcileRevertPreview {
  ok: boolean
  itemId: string
  displayId: string
  sourceRelPath: string
  destinationRelPath: string
  sourceAbsPath: string | null
  destinationAbsPath: string | null
  collision: boolean
  collidingPath: string | null
  error: string | null
}

export interface ReconcileRevertResponse {
  ok: boolean
  collision: boolean
  collidingPath: string | null
  lockedFileError: boolean
  message: string | null
  error: string | null
  state: ReconcileStatePayload
}

export interface GitFileEntry {
  path: string
  status: string
}

export interface GitStatusPayload {
  gitInstalled: boolean
  gitVersion: string | null
  isRepo: boolean
  repoRoot: string | null
  isWorkspaceRepoRoot: boolean
  branch: string | null
  changedFiles: GitFileEntry[]
  untrackedFiles: GitFileEntry[]
  todoIgnored: boolean
  attemptedIgnored: boolean
  laterIgnored: boolean
  reportsIgnored: boolean
  gitignoreProposal: GitignoreProposal
  error: string | null
}

export interface ApplyGitignoreRequest {
  entries?: string[]
}

export interface ApplyGitignoreResult {
  applied: boolean
  addedEntries: string[]
  gitStatus: GitStatusPayload
}

export interface CommitMessageRequest {
  localDate?: string
}

export interface CommitMessagePayload {
  localDate: string
  todayDate: string
  message: string | null
  activityDates: string[]
  mostRecentActivityDate: string | null
  hasWorkspace: boolean
}

export interface CopyCommitMessageRequest {
  text: string
}

export interface CopyCommitMessageResult {
  ok: true
}

export interface CatalogueStatusPayload {
  fetchedAt: string | null
  count: number
  isFresh: boolean
}

export interface SyncCatalogueRequest {
  force?: boolean
}

export interface SyncCatalogueResult {
  ok: boolean
  synced: boolean
  skippedFresh: boolean
  status: CatalogueStatusPayload
  error: string | null
}

export interface CfRatingChangeSummary {
  contestId: number
  contestName: string
  rank: number
  oldRating: number
  newRating: number
  ratingUpdateTime: number
}

export interface CfAccountStatusPayload {
  handle: string | null
  submissionCount: number
  lastSyncedAt: string | null
  newestSubmissionId: number | null
  currentRating: number | null
  lastRatingChange: CfRatingChangeSummary | null
  totalContests: number
}

export interface VerifyHandleRequest {
  handle: string
  confirmReplace?: boolean
}

export interface VerifyHandleResult {
  ok: boolean
  needsConfirmReplace: boolean
  verifiedHandle: string | null
  rating: number | null
  rank: string | null
  status: CfAccountStatusPayload
  error: string | null
}

export interface CfSyncProgressEvent {
  handle: string
  page: number
  fetched: number
  inserted: number
}

export interface CfSyncSubmissionsResult {
  ok: boolean
  completed: boolean
  canceled: boolean
  pagesFetched: number
  fetchedCount: number
  insertedCount: number
  ignoredCount: number
  status: CfAccountStatusPayload
  error: string | null
}

export type SyncSuggestionKind = 'suggest_solved' | 'suggest_attempted' | 'solved_no_ok_note'

export interface SyncSuggestionItem {
  suggestionId: string
  problemId: number
  problemKey: string
  displayId: string
  problemName: string | null
  kind: SyncSuggestionKind
  currentStatus: ProblemStatus
  suggestedStatus: MoveTargetStatus | null
  relPath: string | null
  attempts: number
  lastVerdict: string | null
  firstAcceptedAt: string | null
  latestSubmissionId: number
  message: string
}

export interface IgnoreSyncSuggestionRequest {
  problemKey: string
  latestSubmissionId: number
}

export interface IgnoreSyncSuggestionsBatchRequest {
  items: IgnoreSyncSuggestionRequest[]
}

export interface ApplySyncSuggestionsBatchItem {
  problemId: number
  toStatus: MoveTargetStatus
}

export interface ApplySyncSuggestionsBatchRequest {
  items: ApplySyncSuggestionsBatchItem[]
}

export interface ApplySyncSuggestionsBatchResponse {
  ok: boolean
  appliedCount: number
  failedCount: number
  message: string | null
  error: string | null
  suggestions: SyncSuggestionItem[]
}

export interface SnapshotInfoPayload {
  id: string
  createdAt: string
  fileSizeBytes: number
  problemCount: number
  submissionCount: number
  reason: string | null
}

export interface RestoreSnapshotRequest {
  snapshotId: string
}

export interface RestoreSnapshotResponse {
  ok: boolean
  restoredFromId: string
  safetySnapshotId: string | null
  dbInfo: DatabaseInfoPayload
  reconcileState: ReconcileStatePayload
}

export interface DatabaseInfoPayload {
  dbPath: string | null
  workspaceId: string | null
  canonicalKey: string | null
  existedBefore: boolean
  schemaVersion: number | null
  problemCount: number
  submissionCount: number
  fileSizeBytes: number
  journalMode: string | null
  importCompletedAt: string | null
  lastSnapshotAt: string | null
  adoptedFromPath: string | null
  duplicateDbPaths: string[]
  duplicateDbWarning: string | null
}

export interface StorageOverviewPayload {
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

export interface ManualBackupInfoPayload {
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

export interface RevealBackupRequest {
  backupId: string
}

export type PickRestoreFileResult = { canceled: true } | { canceled: false; filePath: string }

export interface ValidateRestoreTargetRequest {
  backupId?: string
  filePath?: string
}

export interface ValidateRestoreTargetResponse {
  ok: boolean
  filePath: string
  workspaceId: string | null
  canonicalPath: string | null
  schemaVersion: number
  problemCount: number
  sessionCount: number
  submissionCount: number
  integrityMessages: string[]
  willAdoptWorkspaceId: boolean
  adoptReason: string | null
  error: string | null
}

export interface RestoreFromBackupRequest {
  backupId?: string
  filePath?: string
}

export interface RestoreFromBackupResponse {
  ok: boolean
  sourceFilePath: string
  safetySnapshotId: string | null
  schemaVersion: number
  problemCount: number
  sessionCount: number
  adoptedWorkspaceId: string | null
  dbInfo: DatabaseInfoPayload
  reconcileState: ReconcileStatePayload
}

export interface IntegrityCheckForeignKeyIssue {
  table: string
  rowid: number
  parent: string
  fkid: number
}

export interface IntegrityCheckFullResponse {
  ok: boolean
  integrityOk: boolean
  integrityMessages: string[]
  foreignKeyIssues: IntegrityCheckForeignKeyIssue[]
  summary: string
}

export interface ClearApiCacheRequest {
  clearSubmissions?: boolean
}

export interface ClearApiCacheResponse {
  ok: boolean
  catalogueRowsRemoved: number
  submissionsRemoved: number
  ratingHistoryRemoved: number
}

export interface ExportDataRequest {
  includeSubmissions?: boolean
}

export type ExportDataResponse =
  | { canceled: true }
  | {
      canceled: false
      ok: boolean
      filePath: string
      bytesWritten: number
      problemCount: number
      sessionCount: number
    }

export interface ClearOldLogsResponse {
  removedCount: number
  removedBytes: number
  skippedCount: number
  errors: string[]
}

export interface DeleteAllDataRequest {
  confirmation: string
  saveBackupFirst?: boolean
}

export interface DeleteAllDataResponse {
  ok: boolean
  removedCount: number
  skippedLinksCount: number
  errors: string[]
  restarting: boolean
  backupPath: string | null
  backupError: string | null
  action: 'relaunch' | 'quit-with-message' | 'none'
  message: string | null
}

export interface SessionStartRequest {
  problemIds: number[]
  currentProblemId?: number | null
  targetCount?: number | null
  targetMinutes?: number | null
}

export interface SessionIdRequest {
  sessionId: number
}

export interface SessionSetCurrentProblemRequest {
  sessionId: number
  problemId: number | null
}

export interface SessionRecordOutcomeRequest {
  sessionId: number
  outcome: Exclude<SessionOutcome, 'pending'>
}

export type SessionUpdateQueueRequest =
  | { sessionId: number; type: 'add'; problemIds: number[] }
  | { sessionId: number; type: 'remove'; problemId: number }
  | { sessionId: number; type: 'reorder'; orderedProblemIds: number[] }

export interface SessionRecoverDecisionRequest {
  sessionId: number
  decision: SessionRecoveryDecision
}

export type SessionEditSegmentRequest =
  | { segmentId: number; action: 'delete' }
  | {
      segmentId: number
      action: 'update'
      durationMs?: number
      startedAt?: string
      endedAt?: string
    }

export interface OpenExternalRequest {
  url: string
}

export interface CatalogueSearchRequest {
  query?: string
  rating?: number | null
  limit?: number
}

export interface CatalogueSearchItem {
  contestId: number
  problemIndex: string
  displayId: string
  name: string
  rating: number | null
  tags: string[]
}

export interface EnsureTodoFileRequest {
  problemId: number
  sessionId: number
}

export interface EnsureTodoFileResult {
  ok: boolean
  relPath: string | null
  absPath: string | null
  created: boolean
  reusedExisting: boolean
  skippedReason: string | null
  problem: ProblemListItem | null
  error: string | null
}

export interface PracticePrefsPayload {
  showTagsDuringPractice: boolean
}

export interface OverlayPrefsPatch {
  opacity?: number
  pinOverlay?: boolean
  pauseShortcut?: string
}

export interface OverlayPrefsResponse {
  settings: OverlaySettings
  shortcutRegistered: boolean
  shortcutError: string | null
}

export interface OverlayApi {
  onState: (listener: (state: OverlayTimerPayload) => void) => () => void
  openMain: () => Promise<void>
  togglePause: () => Promise<void>
}

export interface AttemptHistoryRequest {
  problemId: number
}

export interface CompanionApi {
  getAppInfo: () => Promise<AppInfo>
  ping: (payload: PingRequest) => Promise<PingResponse>
  getWorkspaceStatus: () => Promise<WorkspaceStatus>
  pickWorkspaceFolder: () => Promise<PickFolderResult>
  setWorkspacePath: (payload: WorkspacePathRequest) => Promise<WorkspaceStatus>
  scanWorkspace: (payload: WorkspacePathRequest) => Promise<WorkspaceScanPayload>
  revealFile: (payload: RevealFileRequest) => Promise<void>
  commitImport: (payload: CommitImportRequest) => Promise<CommitImportResult>
  listProblems: (filter?: ProblemListFilter) => Promise<ProblemLibraryPayload>
  addProblem: (payload: AddProblemRequest) => Promise<AddProblemResult>
  previewClassify: (payload: ClassifyPreviewRequest) => Promise<ClassifyPreviewResult>
  classifyProblem: (payload: ClassifyProblemRequest) => Promise<ClassifyProblemResult>
  getStartupRecovery: () => Promise<StartupRecoveryReport>
  getReconcileState: () => Promise<ReconcileStatePayload>
  runReconcile: (payload?: ReconcileRunRequest) => Promise<ReconcileRunPayload>
  acceptReconcileItem: (payload: ReconcileAcceptRequest) => Promise<ReconcileAcceptResponse>
  previewRevertReconcileItem: (payload: ReconcileItemRequest) => Promise<ReconcileRevertPreview>
  revertReconcileItem: (payload: ReconcileItemRequest) => Promise<ReconcileRevertResponse>
  ignoreReconcileItem: (payload: ReconcileItemRequest) => Promise<ReconcileStatePayload>
  acceptReconcileBatch: (
    payload: ReconcileAcceptBatchRequest
  ) => Promise<ReconcileAcceptBatchResponse>
  ignoreReconcileBatch: (payload: ReconcileIgnoreBatchRequest) => Promise<ReconcileStatePayload>
  onReconcileUpdated: (listener: (state: ReconcileStatePayload) => void) => () => void
  getGitStatus: () => Promise<GitStatusPayload>
  applyGitignore: (payload?: ApplyGitignoreRequest) => Promise<ApplyGitignoreResult>
  getSuggestedCommitMessage: (payload?: CommitMessageRequest) => Promise<CommitMessagePayload>
  copyCommitMessage: (payload: CopyCommitMessageRequest) => Promise<CopyCommitMessageResult>
  getCatalogueStatus: () => Promise<CatalogueStatusPayload>
  syncCatalogue: (payload?: SyncCatalogueRequest) => Promise<SyncCatalogueResult>
  getCfAccountStatus: () => Promise<CfAccountStatusPayload>
  verifyAndSaveHandle: (payload: VerifyHandleRequest) => Promise<VerifyHandleResult>
  removeCfHandle: () => Promise<CfAccountStatusPayload>
  syncSubmissions: () => Promise<CfSyncSubmissionsResult>
  cancelCfSync: () => Promise<{ canceling: boolean }>
  onCfSyncProgress: (listener: (event: CfSyncProgressEvent) => void) => () => void
  getSyncSuggestions: () => Promise<SyncSuggestionItem[]>
  ignoreSyncSuggestion: (payload: IgnoreSyncSuggestionRequest) => Promise<SyncSuggestionItem[]>
  ignoreSyncSuggestionsBatch: (
    payload: IgnoreSyncSuggestionsBatchRequest
  ) => Promise<SyncSuggestionItem[]>
  applySyncSuggestionsBatch: (
    payload: ApplySyncSuggestionsBatchRequest
  ) => Promise<ApplySyncSuggestionsBatchResponse>
  getDatabaseInfo: () => Promise<DatabaseInfoPayload>
  revealDatabasePath: () => Promise<void>
  listSnapshots: () => Promise<SnapshotInfoPayload[]>
  restoreSnapshot: (payload: RestoreSnapshotRequest) => Promise<RestoreSnapshotResponse>
  getStorageOverview: () => Promise<StorageOverviewPayload>
  backupNow: () => Promise<ManualBackupInfoPayload>
  listManualBackups: () => Promise<ManualBackupInfoPayload[]>
  revealManualBackup: (payload: RevealBackupRequest) => Promise<void>
  pickRestoreFile: () => Promise<PickRestoreFileResult>
  validateRestoreTarget: (
    payload: ValidateRestoreTargetRequest
  ) => Promise<ValidateRestoreTargetResponse>
  restoreFromBackup: (payload: RestoreFromBackupRequest) => Promise<RestoreFromBackupResponse>
  checkIntegrityFull: () => Promise<IntegrityCheckFullResponse>
  clearApiCache: (payload?: ClearApiCacheRequest) => Promise<ClearApiCacheResponse>
  exportData: (payload?: ExportDataRequest) => Promise<ExportDataResponse>
  clearOldLogs: () => Promise<ClearOldLogsResponse>
  deleteAllAppData: (payload: DeleteAllDataRequest) => Promise<DeleteAllDataResponse>
  getCurrentSession: () => Promise<PracticeSessionSnapshot | null>
  startSession: (payload: SessionStartRequest) => Promise<PracticeSessionSnapshot>
  pauseSession: (payload: SessionIdRequest) => Promise<PracticeSessionSnapshot>
  resumeSession: (payload: SessionIdRequest) => Promise<PracticeSessionSnapshot>
  finishSession: (payload: SessionIdRequest) => Promise<PracticeSessionSnapshot>
  setSessionCurrentProblem: (
    payload: SessionSetCurrentProblemRequest
  ) => Promise<PracticeSessionSnapshot>
  recordSessionOutcome: (payload: SessionRecordOutcomeRequest) => Promise<PracticeSessionSnapshot>
  updateSessionQueue: (payload: SessionUpdateQueueRequest) => Promise<PracticeSessionSnapshot>
  recoverSessionDecision: (
    payload: SessionRecoverDecisionRequest
  ) => Promise<PracticeSessionSnapshot>
  editSessionSegment: (payload: SessionEditSegmentRequest) => Promise<PracticeSessionSnapshot>
  getAttemptHistory: (
    payload: AttemptHistoryRequest
  ) => Promise<ProblemAttemptHistorySummary | null>
  ensureTodoFile: (payload: EnsureTodoFileRequest) => Promise<EnsureTodoFileResult>
  openExternal: (payload: OpenExternalRequest) => Promise<void>
  searchCatalogue: (payload?: CatalogueSearchRequest) => Promise<CatalogueSearchItem[]>
  getPracticePrefs: () => Promise<PracticePrefsPayload>
  setPracticePrefs: (payload: PracticePrefsPayload) => Promise<PracticePrefsPayload>
  getOverlayPrefs: () => Promise<OverlayPrefsResponse>
  setOverlayPrefs: (payload: OverlayPrefsPatch) => Promise<OverlayPrefsResponse>
  onSessionUpdated: (listener: (snapshot: PracticeSessionSnapshot | null) => void) => () => void
  getDashboardSummary: () => Promise<DashboardSummary>
  dismissAttempted: (payload: DismissAttemptedRequest) => Promise<DismissAttemptedResult>
  getReportReflection: (payload: ReportDateRequest) => Promise<ReportReflectionPayload | null>
  setReportReflection: (payload: ReportSetReflectionRequest) => Promise<ReportSetReflectionResult>
  listReportDays: () => Promise<ReportDayListItemPayload[]>
  getReportDay: (payload: ReportDateRequest) => Promise<ReportDayPayload>
  openReportFile: (payload: ReportOpenFileRequest) => Promise<ReportOpenFileResult>
  rebuildAllReports: () => Promise<ReportWriteResultPayload>
  getReportsStatus: () => Promise<ReportsStatusPayload>
  getAnalyticsOverview: (range: AnalyticsRange) => Promise<AnalyticsOverview>
  getReportsPrefs: () => Promise<ReportsPrefsPayload>
  setReportsPrefs: (payload: ReportsPrefsPatch) => Promise<ReportsPrefsPayload>
  getOneDriveNotice: () => Promise<OneDriveNoticePayload>
  dismissOneDriveNotice: () => Promise<OneDriveNoticePayload>
  getIgnoredFoldersNotice: () => Promise<IgnoredFoldersNoticePayload>
  dismissIgnoredFoldersNotice: (
    payload: DismissIgnoredFoldersNoticeRequest
  ) => Promise<IgnoredFoldersNoticePayload>
  lookupCatalogueProblem: (payload: CatalogueLookupRequest) => Promise<CatalogueLookupResult>
  getUpdateState: () => Promise<UpdateStatePayload>
  checkForUpdates: () => Promise<UpdateStatePayload>
  downloadUpdate: () => Promise<UpdateActionResult>
  installUpdate: () => Promise<UpdateActionResult>
  setAutoCheckUpdates: (payload: SetAutoCheckUpdatesRequest) => Promise<UpdateStatePayload>
  onUpdateStateChanged: (listener: (state: UpdateStatePayload) => void) => () => void
  getRemindersSettings: () => Promise<ReminderSettingsPayload>
  setRemindersSettings: (payload: ReminderSettingsPatch) => Promise<ReminderSettingsPayload>
  sendTestReminder: () => Promise<SendTestReminderResult>
  onNavigateDashboard: (listener: () => void) => () => void
}

export interface ReminderSettingsPayload {
  enabled: boolean
  time: string
  skipIfPractised: boolean
  lastFiredLocalDate: string | null
  supported: boolean
}

export interface ReminderSettingsPatch {
  enabled?: boolean
  time?: string
  skipIfPractised?: boolean
}

export interface SendTestReminderResult {
  ok: boolean
  supported: boolean
  error: string | null
}

export function validateReminderSettingsPatch(payload: unknown): ReminderSettingsPatch {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new Error('Reminder settings payload must be an object.')
  }
  const record = payload as Record<string, unknown>
  const patch: ReminderSettingsPatch = {}
  if (record.enabled !== undefined) {
    if (typeof record.enabled !== 'boolean') {
      throw new Error('enabled must be a boolean.')
    }
    patch.enabled = record.enabled
  }
  if (record.time !== undefined) {
    if (!isValidReminderTime(record.time)) {
      throw new Error('time must be in 24-hour HH:MM format.')
    }
    patch.time = record.time
  }
  if (record.skipIfPractised !== undefined) {
    if (typeof record.skipIfPractised !== 'boolean') {
      throw new Error('skipIfPractised must be a boolean.')
    }
    patch.skipIfPractised = record.skipIfPractised
  }
  return patch
}

export interface OneDriveNoticePayload {
  isOneDrivePath: boolean
  dismissed: boolean
}

export interface IgnoredFoldersNoticePayload {
  ignoredFolders: string[]
  signature: string
  dismissed: boolean
}

export interface DismissIgnoredFoldersNoticeRequest {
  signature: string
}

export interface CatalogueLookupRequest {
  problemId: string
}

export type CatalogueLookupResult =
  | { status: 'invalid_id'; message: string }
  | { status: 'catalogue_empty'; displayId: string; message: string }
  | {
      status: 'found'
      displayId: string
      entry: {
        contestId: number
        problemIndex: string
        name: string
        rating: number | null
        tags: string[]
      }
    }
  | { status: 'not_found'; displayId: string; lastUpdated: string | null; message: string }

export function validateCatalogueLookupRequest(payload: unknown): CatalogueLookupRequest {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new Error('Catalogue lookup payload must be an object.')
  }
  const record = payload as Record<string, unknown>
  if (typeof record.problemId !== 'string' || record.problemId.includes('\0')) {
    throw new Error('Problem ID must be a string.')
  }
  const problemId = record.problemId.trim()
  if (problemId.length > 32) {
    throw new Error('Enter a valid Codeforces problem ID such as 1367B or 1367A1.')
  }
  return { problemId }
}

export function validateDismissIgnoredFoldersNoticeRequest(
  payload: unknown
): DismissIgnoredFoldersNoticeRequest {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new Error('Dismiss ignored folders payload must be an object.')
  }
  const record = payload as Record<string, unknown>
  if (typeof record.signature !== 'string' || record.signature.length > 4096) {
    throw new Error('signature must be a string.')
  }
  return { signature: record.signature }
}

export type UpdateStatus =
  'idle' | 'checking' | 'up-to-date' | 'available' | 'downloading' | 'ready' | 'error'

export interface UpdateStatePayload {
  status: UpdateStatus
  currentVersion: string
  availableVersion: string | null
  releaseNotes: string | null
  progressPercent: number | null
  lastCheckedAt: string | null
  autoCheck: boolean
  isPackaged: boolean
  message: string | null
}

export interface UpdateActionResult {
  ok: boolean
  state: UpdateStatePayload
  error: string | null
}

export interface SetAutoCheckUpdatesRequest {
  autoCheck: boolean
}

export interface ReportDateRequest {
  localDate: string
}

export interface ReportSetReflectionRequest {
  localDate: string
  text: string
}

export interface ReportReflectionPayload {
  localDate: string
  reflection: string
  updatedAt: string
}

export interface ReportWriteResultPayload {
  ok: boolean
  skipped: boolean
  writtenDates: string[]
  error: string | null
}

export interface ReportSetReflectionResult {
  note: ReportReflectionPayload
  report: ReportWriteResultPayload
}

export interface ReportDayListItemPayload {
  localDate: string
  sessionCount: number
  solved: number
  attempted: number
  totalActiveTimeMs: number
  hasTrackedTime: boolean
  hasReflection: boolean
  hasActivity: boolean
}

export interface ReportDayPayload {
  report: DailyReportData
  fileExists: boolean
  reportsEnabled: boolean
  folderName: string
}

export interface ReportOpenFileRequest {
  localDate: string
  mode?: 'open' | 'reveal'
}

export interface ReportOpenFileResult {
  ok: boolean
  error: string | null
}

export type { AnalyticsOverview, AnalyticsRange } from './analytics'

export function validateAnalyticsRange(value: unknown): AnalyticsRange {
  if (value === 7 || value === 30 || value === 90 || value === 'all') {
    return value
  }
  throw new Error('Invalid analytics range. Expected 7, 30, 90, or "all".')
}

export interface ReportsStatusPayload {
  enabled: boolean
  folderName: string
  lastWrittenAt: string | null
  lastError: string | null
  pending: boolean
}

export interface ReportsPrefsPayload {
  enabled: boolean
  folderName: string
}

export interface ReportsPrefsPatch {
  enabled?: boolean
  folderName?: string
}

export interface DashboardUnfinishedSessionSummary {
  sessionId: number
  status: 'active' | 'paused' | 'ended'
  needsRecoveryDecision: boolean
  startedAt: string
  lastSeenAt: string
  doneCount: number
  totalCount: number
  activeTimeMs: number
  ratings: number[]
  currentProblemId: number | null
}

export interface DashboardPickUpItem {
  problemId: number
  displayId: string
  contestId: number | null
  idx: string | null
  name: string | null
  rating: number | null
  groupRating: number | null
  status: ProblemStatus
  relPath: string | null
  attempts: number
  lastAttemptAt: string | null
  firstAttemptedAt: string | null
  totalActiveTimeMs: number
  lastAttemptSource: 'session' | 'cf' | 'file' | null
}

export interface DashboardTodoRatingCount {
  rating: number
  count: number
}

export interface DashboardSummary {
  timeZone: string
  todayLocalDate: string
  solvedToday: number
  activeTimeTodayMs: number
  currentStreak: number
  longestStreak: number
  isPracticedToday: boolean
  unfinishedSession: DashboardUnfinishedSessionSummary | null
  pickUpList: DashboardPickUpItem[]
  todoCountsByRating: DashboardTodoRatingCount[]
  totalProblemCount: number
  totalTodoCount: number
}

export interface DismissAttemptedRequest {
  problemId: number
}

export interface DismissAttemptedResult {
  problemId: number
  dismissedAt: string
}

export function validateDismissAttemptedRequest(payload: unknown): DismissAttemptedRequest {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new Error('Dismiss attempted payload must be an object.')
  }
  const record = payload as Record<string, unknown>
  if (
    typeof record.problemId !== 'number' ||
    !Number.isInteger(record.problemId) ||
    record.problemId <= 0
  ) {
    throw new Error('problemId must be a positive integer.')
  }
  return { problemId: record.problemId }
}

export function validateRestoreSnapshotRequest(payload: unknown): RestoreSnapshotRequest {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new Error('Restore snapshot payload must be an object.')
  }
  const record = payload as Record<string, unknown>
  if (typeof record.snapshotId !== 'string' || record.snapshotId.trim().length === 0) {
    throw new Error('snapshotId must be a non-empty string.')
  }
  const trimmed = record.snapshotId.trim()
  if (
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    trimmed.includes('..') ||
    trimmed.includes('\0')
  ) {
    throw new Error('snapshotId contains invalid path characters.')
  }
  return { snapshotId: trimmed }
}

const MAX_PING_LENGTH = 200
const MAX_PATH_LENGTH = 4096

export function validateWorkspacePathRequest(payload: unknown): WorkspacePathRequest {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new Error('Workspace path payload must be an object.')
  }

  const record = payload as Record<string, unknown>
  if (typeof record.path !== 'string') {
    throw new Error('Workspace path must be a string.')
  }

  if (record.path.includes('\0')) {
    throw new Error('Workspace path contains invalid characters.')
  }

  const trimmed = record.path.trim()
  if (trimmed.length === 0) {
    throw new Error('Workspace path cannot be empty.')
  }

  if (trimmed.length > MAX_PATH_LENGTH) {
    throw new Error(`Workspace path must be at most ${MAX_PATH_LENGTH} characters.`)
  }

  return { path: trimmed }
}

export function validatePingRequest(payload: unknown): PingRequest {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new Error('Ping payload must be an object.')
  }

  const record = payload as Record<string, unknown>
  if (typeof record.message !== 'string') {
    throw new Error('Ping message must be a string.')
  }

  const trimmed = record.message.trim()
  if (trimmed.length === 0) {
    throw new Error('Ping message cannot be empty.')
  }

  if (trimmed.length > MAX_PING_LENGTH) {
    throw new Error(`Ping message must be at most ${MAX_PING_LENGTH} characters.`)
  }

  return { message: trimmed }
}

const PROBLEM_STATUS_SET = new Set<string>(VALID_PROBLEM_STATUSES)

export function isProblemStatus(value: unknown): value is ProblemStatus {
  return typeof value === 'string' && PROBLEM_STATUS_SET.has(value)
}

/**
 * Returns the import statuses allowed for a scanned file based on its current
 * folder location, parseability, and conflict state. Moving files is a separate
 * confirmed action, so import decisions must stay consistent with disk.
 */
export function getAllowedImportStatuses(
  folderLocation: FolderLocation,
  isParsed: boolean,
  isConflict: boolean
): readonly ProblemStatus[] {
  if (isConflict || !isParsed) {
    return ['unreviewed']
  }
  switch (folderLocation) {
    case 'root':
      return ['solved', 'unreviewed']
    case 'todo':
      return ['todo', 'unreviewed']
    case 'attempted':
      return ['attempted', 'unreviewed']
    case 'later':
      return ['later', 'unreviewed']
  }
}

export function validateCommitImportRequest(payload: unknown): CommitImportRequest {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new Error('Import payload must be an object.')
  }

  const record = payload as Record<string, unknown>
  const { path: workspacePath } = validateWorkspacePathRequest({ path: record.workspacePath })

  if (
    typeof record.decisions !== 'object' ||
    record.decisions === null ||
    Array.isArray(record.decisions)
  ) {
    throw new Error('Import decisions must be a map of file paths to statuses.')
  }

  const decisions: Record<string, ProblemStatus> = {}
  for (const [relPath, status] of Object.entries(record.decisions as Record<string, unknown>)) {
    if (typeof relPath !== 'string' || relPath.trim().length === 0 || relPath.includes('\0')) {
      throw new Error('Import decision contains an invalid file path.')
    }
    if (!isProblemStatus(status)) {
      throw new Error(`Invalid import status for "${relPath}".`)
    }
    decisions[relPath] = status
  }

  return { workspacePath, decisions }
}

export function validateProblemListFilter(payload: unknown): ProblemListFilter {
  if (payload === undefined || payload === null) {
    return {}
  }
  if (typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Problem filter must be an object.')
  }

  const record = payload as Record<string, unknown>
  const filter: ProblemListFilter = {}

  if (record.status !== undefined) {
    if (!isProblemStatus(record.status)) {
      throw new Error('Invalid problem status filter.')
    }
    filter.status = record.status
  }

  if (record.rating !== undefined) {
    if (
      typeof record.rating !== 'number' ||
      !Number.isInteger(record.rating) ||
      record.rating < 0 ||
      record.rating > 5000
    ) {
      throw new Error('Invalid problem rating filter.')
    }
    filter.rating = record.rating
  }

  if (record.tag !== undefined) {
    if (typeof record.tag !== 'string' || record.tag.includes('\0')) {
      throw new Error('Invalid problem tag filter.')
    }
    const trimmedTag = record.tag.trim()
    if (trimmedTag.length > 0) {
      filter.tag = trimmedTag
    }
  }

  if (record.search !== undefined) {
    if (typeof record.search !== 'string' || record.search.includes('\0')) {
      throw new Error('Invalid problem search query.')
    }
    const trimmedSearch = record.search.trim()
    if (trimmedSearch.length > 0) {
      filter.search = trimmedSearch.slice(0, 200)
    }
  }

  return filter
}

export function validateAddProblemRequest(payload: unknown): AddProblemRequest {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new Error('Add problem payload must be an object.')
  }

  const record = payload as Record<string, unknown>
  if (typeof record.problemId !== 'string' || record.problemId.includes('\0')) {
    throw new Error('Problem ID must be a string.')
  }

  const problemId = record.problemId.trim()
  if (problemId.length === 0 || problemId.length > 32) {
    throw new Error('Enter a valid Codeforces problem ID (for example 1367B).')
  }

  if (typeof record.groupRating !== 'number' || !isValidRating(record.groupRating)) {
    throw new Error('Choose a valid rating folder between r_800 and r_3500 in steps of 100.')
  }

  if (
    record.confirmCreateRatingFolder !== undefined &&
    typeof record.confirmCreateRatingFolder !== 'boolean'
  ) {
    throw new Error('confirmCreateRatingFolder must be a boolean.')
  }

  return {
    problemId,
    groupRating: record.groupRating,
    ...(record.confirmCreateRatingFolder === true ? { confirmCreateRatingFolder: true } : {})
  }
}

const MANAGED_GITIGNORE_ENTRY_SET = new Set<string>(GITIGNORE_MANAGED_ENTRIES)

export function validateApplyGitignoreRequest(payload: unknown): ApplyGitignoreRequest {
  if (payload === undefined || payload === null) {
    return {}
  }
  if (typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Gitignore apply payload must be an object.')
  }
  const record = payload as Record<string, unknown>
  if (record.entries === undefined) {
    return {}
  }
  if (!Array.isArray(record.entries)) {
    throw new Error('Gitignore entries must be an array.')
  }
  const entries: string[] = []
  for (const entry of record.entries) {
    if (typeof entry !== 'string' || entry.trim().length === 0) {
      throw new Error('Invalid .gitignore entry selection.')
    }
    const trimmed = entry.trim()
    if (!MANAGED_GITIGNORE_ENTRY_SET.has(trimmed) && !/^[^/\\:*?"<>|\r\n]+\/$/.test(trimmed)) {
      throw new Error('Invalid .gitignore entry selection.')
    }
    if (!entries.includes(trimmed)) {
      entries.push(trimmed)
    }
  }
  return { entries }
}

const MOVE_TARGET_STATUS_SET = new Set<string>(['todo', 'attempted', 'later', 'solved'])

export function isMoveTargetStatus(value: unknown): value is MoveTargetStatus {
  return typeof value === 'string' && MOVE_TARGET_STATUS_SET.has(value)
}

export function validateClassifyPreviewRequest(payload: unknown): ClassifyPreviewRequest {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new Error('Classify preview payload must be an object.')
  }

  const record = payload as Record<string, unknown>
  if (
    typeof record.problemId !== 'number' ||
    !Number.isInteger(record.problemId) ||
    record.problemId <= 0
  ) {
    throw new Error('Invalid problem ID.')
  }

  if (!isMoveTargetStatus(record.toStatus)) {
    throw new Error('Target status must be todo, attempted, later, or solved.')
  }

  return {
    problemId: record.problemId,
    toStatus: record.toStatus
  }
}

export function validateClassifyProblemRequest(payload: unknown): ClassifyProblemRequest {
  const base = validateClassifyPreviewRequest(payload)
  const record = payload as Record<string, unknown>
  if (
    record.confirmSolvedDemotion !== undefined &&
    typeof record.confirmSolvedDemotion !== 'boolean'
  ) {
    throw new Error('confirmSolvedDemotion must be a boolean.')
  }
  let sessionId: number | null | undefined
  if (record.sessionId !== undefined && record.sessionId !== null) {
    if (
      typeof record.sessionId !== 'number' ||
      !Number.isInteger(record.sessionId) ||
      record.sessionId <= 0
    ) {
      throw new Error('sessionId must be a positive integer or null.')
    }
    sessionId = record.sessionId
  } else if (record.sessionId === null) {
    sessionId = null
  }

  return {
    ...base,
    confirmSolvedDemotion: record.confirmSolvedDemotion === true,
    sessionId
  }
}

export function validateRevealFileRequest(payload: unknown): RevealFileRequest {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new Error('Reveal file payload must be an object.')
  }
  const record = payload as Record<string, unknown>
  if (typeof record.path !== 'string' || record.path.includes('\0')) {
    throw new Error('File path must be a valid string.')
  }
  const trimmed = record.path.trim()
  if (trimmed.length === 0 || trimmed.length > MAX_PATH_LENGTH) {
    throw new Error('File path is empty or too long.')
  }
  return { path: trimmed }
}

export function validateReconcileRunRequest(payload: unknown): ReconcileRunRequest {
  if (payload === undefined || payload === null) {
    return {}
  }
  if (typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Reconcile run payload must be an object.')
  }
  const record = payload as Record<string, unknown>
  if (record.clearIgnored !== undefined && typeof record.clearIgnored !== 'boolean') {
    throw new Error('clearIgnored must be a boolean.')
  }
  return { clearIgnored: record.clearIgnored === true }
}

export function validateReconcileItemRequest(payload: unknown): ReconcileItemRequest {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new Error('Reconcile item payload must be an object.')
  }
  const record = payload as Record<string, unknown>
  if (typeof record.itemId !== 'string' || record.itemId.trim().length === 0) {
    throw new Error('Reconcile itemId must be a non-empty string.')
  }
  if (record.itemId.length > MAX_PATH_LENGTH) {
    throw new Error('Reconcile itemId is too long.')
  }
  return { itemId: record.itemId }
}

export function validateReconcileAcceptRequest(payload: unknown): ReconcileAcceptRequest {
  const base = validateReconcileItemRequest(payload)
  const record = payload as Record<string, unknown>
  if (record.targetStatus !== undefined && !isProblemStatus(record.targetStatus)) {
    throw new Error('Invalid target status.')
  }
  if (record.confirmSolved !== undefined && typeof record.confirmSolved !== 'boolean') {
    throw new Error('confirmSolved must be a boolean.')
  }
  return {
    itemId: base.itemId,
    targetStatus: record.targetStatus as ProblemStatus | undefined,
    confirmSolved: record.confirmSolved === true
  }
}

export function validateReconcileAcceptBatchRequest(payload: unknown): ReconcileAcceptBatchRequest {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new Error('Batch accept payload must be an object.')
  }
  const record = payload as Record<string, unknown>
  if (!Array.isArray(record.items)) {
    throw new Error('Batch accept items must be an array.')
  }
  return {
    items: record.items.map((entry) => validateReconcileAcceptRequest(entry))
  }
}

export function validateReconcileIgnoreBatchRequest(payload: unknown): ReconcileIgnoreBatchRequest {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new Error('Batch ignore payload must be an object.')
  }
  const record = payload as Record<string, unknown>
  if (!Array.isArray(record.itemIds)) {
    throw new Error('Batch ignore itemIds must be an array.')
  }
  const itemIds: string[] = []
  for (const id of record.itemIds) {
    if (typeof id !== 'string' || id.trim().length === 0 || id.length > MAX_PATH_LENGTH) {
      throw new Error('Batch ignore itemId must be a valid non-empty string.')
    }
    itemIds.push(id)
  }
  return { itemIds }
}

export function validateSyncCatalogueRequest(payload: unknown): SyncCatalogueRequest {
  if (payload === undefined || payload === null) {
    return {}
  }
  if (typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Sync catalogue payload must be an object.')
  }
  const record = payload as Record<string, unknown>
  if (record.force !== undefined && typeof record.force !== 'boolean') {
    throw new Error('force must be a boolean.')
  }
  return {
    force: record.force === true
  }
}

export function validateVerifyHandleRequest(payload: unknown): VerifyHandleRequest {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new Error('Handle payload must be an object.')
  }
  const record = payload as Record<string, unknown>
  if (typeof record.handle !== 'string' || record.handle.includes('\0')) {
    throw new Error('Handle must be a string.')
  }
  const handle = record.handle.trim()
  if (handle.length === 0 || handle.length > 64) {
    throw new Error('Enter a valid Codeforces handle.')
  }
  if (record.confirmReplace !== undefined && typeof record.confirmReplace !== 'boolean') {
    throw new Error('confirmReplace must be a boolean.')
  }
  return {
    handle,
    confirmReplace: record.confirmReplace === true
  }
}

export function validateIgnoreSyncSuggestionRequest(payload: unknown): IgnoreSyncSuggestionRequest {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new Error('Ignore suggestion payload must be an object.')
  }
  const record = payload as Record<string, unknown>
  if (typeof record.problemKey !== 'string' || record.problemKey.trim().length === 0) {
    throw new Error('problemKey must be a non-empty string.')
  }
  if (
    typeof record.latestSubmissionId !== 'number' ||
    !Number.isInteger(record.latestSubmissionId) ||
    record.latestSubmissionId < 0
  ) {
    throw new Error('latestSubmissionId must be a non-negative integer.')
  }
  return {
    problemKey: record.problemKey.trim(),
    latestSubmissionId: record.latestSubmissionId
  }
}

export function validateIgnoreSyncSuggestionsBatchRequest(
  payload: unknown
): IgnoreSyncSuggestionsBatchRequest {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new Error('Batch ignore suggestions payload must be an object.')
  }
  const record = payload as Record<string, unknown>
  if (!Array.isArray(record.items)) {
    throw new Error('items must be an array.')
  }
  return {
    items: record.items.map((item) => validateIgnoreSyncSuggestionRequest(item))
  }
}

export function validateApplySyncSuggestionsBatchRequest(
  payload: unknown
): ApplySyncSuggestionsBatchRequest {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new Error('Batch apply suggestions payload must be an object.')
  }
  const record = payload as Record<string, unknown>
  if (!Array.isArray(record.items)) {
    throw new Error('items must be an array.')
  }
  const items: ApplySyncSuggestionsBatchItem[] = []
  for (const entry of record.items) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      throw new Error('Each suggestion item must be an object.')
    }
    const itemRecord = entry as Record<string, unknown>
    if (
      typeof itemRecord.problemId !== 'number' ||
      !Number.isInteger(itemRecord.problemId) ||
      itemRecord.problemId <= 0
    ) {
      throw new Error('Invalid problemId in suggestion batch.')
    }
    if (!isMoveTargetStatus(itemRecord.toStatus)) {
      throw new Error('Invalid toStatus in suggestion batch.')
    }
    items.push({ problemId: itemRecord.problemId, toStatus: itemRecord.toStatus })
  }
  return { items }
}

function requirePositiveInt(value: unknown, fieldName: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    throw new Error(`${fieldName} must be a positive integer.`)
  }
  return value
}

function requirePositiveIntArray(value: unknown, fieldName: string): number[] {
  if (!Array.isArray(value)) {
    throw new Error(`${fieldName} must be an array.`)
  }
  return value.map((item, idx) => requirePositiveInt(item, `${fieldName}[${idx}]`))
}

export function validateSessionStartRequest(payload: unknown): SessionStartRequest {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new Error('Session start payload must be an object.')
  }
  const record = payload as Record<string, unknown>
  const problemIds = requirePositiveIntArray(record.problemIds, 'problemIds')
  let currentProblemId: number | null | undefined
  if (record.currentProblemId !== undefined) {
    currentProblemId =
      record.currentProblemId === null
        ? null
        : requirePositiveInt(record.currentProblemId, 'currentProblemId')
  }
  let targetCount: number | null | undefined
  if (record.targetCount !== undefined) {
    targetCount =
      record.targetCount === null ? null : requirePositiveInt(record.targetCount, 'targetCount')
  }
  let targetMinutes: number | null | undefined
  if (record.targetMinutes !== undefined) {
    targetMinutes =
      record.targetMinutes === null
        ? null
        : requirePositiveInt(record.targetMinutes, 'targetMinutes')
  }
  return { problemIds, currentProblemId, targetCount, targetMinutes }
}

export function validateSessionIdRequest(payload: unknown): SessionIdRequest {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new Error('Session ID payload must be an object.')
  }
  const record = payload as Record<string, unknown>
  return { sessionId: requirePositiveInt(record.sessionId, 'sessionId') }
}

export function validateSessionSetCurrentProblemRequest(
  payload: unknown
): SessionSetCurrentProblemRequest {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new Error('Set current problem payload must be an object.')
  }
  const record = payload as Record<string, unknown>
  const sessionId = requirePositiveInt(record.sessionId, 'sessionId')
  const problemId =
    record.problemId === null ? null : requirePositiveInt(record.problemId, 'problemId')
  return { sessionId, problemId }
}

export function validateSessionRecordOutcomeRequest(payload: unknown): SessionRecordOutcomeRequest {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new Error('Record outcome payload must be an object.')
  }
  const record = payload as Record<string, unknown>
  const sessionId = requirePositiveInt(record.sessionId, 'sessionId')
  if (
    record.outcome !== 'solved' &&
    record.outcome !== 'attempted' &&
    record.outcome !== 'later' &&
    record.outcome !== 'skipped'
  ) {
    throw new Error('outcome must be solved, attempted, later, or skipped.')
  }
  return { sessionId, outcome: record.outcome }
}

export function validateSessionUpdateQueueRequest(payload: unknown): SessionUpdateQueueRequest {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new Error('Update queue payload must be an object.')
  }
  const record = payload as Record<string, unknown>
  const sessionId = requirePositiveInt(record.sessionId, 'sessionId')
  if (record.type === 'add') {
    return {
      sessionId,
      type: 'add',
      problemIds: requirePositiveIntArray(record.problemIds, 'problemIds')
    }
  }
  if (record.type === 'remove') {
    return {
      sessionId,
      type: 'remove',
      problemId: requirePositiveInt(record.problemId, 'problemId')
    }
  }
  if (record.type === 'reorder') {
    return {
      sessionId,
      type: 'reorder',
      orderedProblemIds: requirePositiveIntArray(record.orderedProblemIds, 'orderedProblemIds')
    }
  }
  throw new Error('type must be add, remove, or reorder.')
}

export function validateSessionRecoverDecisionRequest(
  payload: unknown
): SessionRecoverDecisionRequest {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new Error('Recover decision payload must be an object.')
  }
  const record = payload as Record<string, unknown>
  const sessionId = requirePositiveInt(record.sessionId, 'sessionId')
  if (record.decision !== 'resume' && record.decision !== 'review' && record.decision !== 'end') {
    throw new Error('decision must be resume, review, or end.')
  }
  return { sessionId, decision: record.decision }
}

export function validateSessionEditSegmentRequest(payload: unknown): SessionEditSegmentRequest {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new Error('Edit segment payload must be an object.')
  }
  const record = payload as Record<string, unknown>
  const segmentId = requirePositiveInt(record.segmentId, 'segmentId')
  if (record.action === 'delete') {
    return { segmentId, action: 'delete' }
  }
  if (record.action === 'update') {
    const out: SessionEditSegmentRequest = { segmentId, action: 'update' }
    if (record.durationMs !== undefined) {
      if (
        typeof record.durationMs !== 'number' ||
        !Number.isFinite(record.durationMs) ||
        record.durationMs < 0
      ) {
        throw new Error('durationMs must be a non-negative number.')
      }
      out.durationMs = record.durationMs
    }
    if (record.startedAt !== undefined) {
      if (typeof record.startedAt !== 'string' || !Number.isFinite(Date.parse(record.startedAt))) {
        throw new Error('startedAt must be a valid ISO timestamp.')
      }
      out.startedAt = record.startedAt
    }
    if (record.endedAt !== undefined) {
      if (typeof record.endedAt !== 'string' || !Number.isFinite(Date.parse(record.endedAt))) {
        throw new Error('endedAt must be a valid ISO timestamp.')
      }
      out.endedAt = record.endedAt
    }
    return out
  }
  throw new Error('action must be update or delete.')
}

export function validateOpenExternalRequest(payload: unknown): OpenExternalRequest {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new Error('External URL payload must be an object.')
  }
  const record = payload as Record<string, unknown>
  if (typeof record.url !== 'string' || record.url.trim().length === 0) {
    throw new Error('URL must be a non-empty string.')
  }
  const trimmed = record.url.trim()
  if (!isAllowedExternalUrl(trimmed)) {
    throw new Error('Only HTTPS codeforces.com links can be opened.')
  }
  return { url: trimmed }
}

export function validateCatalogueSearchRequest(payload: unknown): CatalogueSearchRequest {
  if (payload === undefined || payload === null) {
    return {}
  }
  if (typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Catalogue search payload must be an object.')
  }
  const record = payload as Record<string, unknown>
  const out: CatalogueSearchRequest = {}
  if (record.query !== undefined) {
    if (typeof record.query !== 'string') {
      throw new Error('query must be a string.')
    }
    out.query = record.query.trim().slice(0, 120)
  }
  if (record.rating !== undefined && record.rating !== null) {
    if (
      typeof record.rating !== 'number' ||
      !Number.isInteger(record.rating) ||
      record.rating <= 0
    ) {
      throw new Error('rating must be a positive integer or null.')
    }
    out.rating = record.rating
  } else if (record.rating === null) {
    out.rating = null
  }
  if (record.limit !== undefined) {
    if (typeof record.limit !== 'number' || !Number.isInteger(record.limit) || record.limit <= 0) {
      throw new Error('limit must be a positive integer.')
    }
    out.limit = Math.min(record.limit, 100)
  }
  return out
}

export function validateEnsureTodoFileRequest(payload: unknown): EnsureTodoFileRequest {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new Error('Ensure todo file payload must be an object.')
  }
  const record = payload as Record<string, unknown>
  return {
    problemId: requirePositiveInt(record.problemId, 'problemId'),
    sessionId: requirePositiveInt(record.sessionId, 'sessionId')
  }
}

export function validateAttemptHistoryRequest(payload: unknown): AttemptHistoryRequest {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new Error('Attempt history payload must be an object.')
  }
  const record = payload as Record<string, unknown>
  return {
    problemId: requirePositiveInt(record.problemId, 'problemId')
  }
}

export function validatePracticePrefsPayload(payload: unknown): PracticePrefsPayload {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new Error('Practice preferences payload must be an object.')
  }
  const record = payload as Record<string, unknown>
  if (typeof record.showTagsDuringPractice !== 'boolean') {
    throw new Error('showTagsDuringPractice must be a boolean.')
  }
  return { showTagsDuringPractice: record.showTagsDuringPractice }
}

export function validateOverlayPrefsPatch(payload: unknown): OverlayPrefsPatch {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new Error('Overlay preferences payload must be an object.')
  }
  const record = payload as Record<string, unknown>
  const patch: OverlayPrefsPatch = {}
  if (record.opacity !== undefined) {
    if (typeof record.opacity !== 'number' || !Number.isFinite(record.opacity)) {
      throw new Error('opacity must be a finite number.')
    }
    patch.opacity = record.opacity
  }
  if (record.pinOverlay !== undefined) {
    if (typeof record.pinOverlay !== 'boolean') {
      throw new Error('pinOverlay must be a boolean.')
    }
    patch.pinOverlay = record.pinOverlay
  }
  if (record.pauseShortcut !== undefined) {
    if (typeof record.pauseShortcut !== 'string') {
      throw new Error('pauseShortcut must be a string.')
    }
    patch.pauseShortcut = record.pauseShortcut
  }
  return patch
}

export function validateReportDateRequest(payload: unknown): ReportDateRequest {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new Error('Report date payload must be an object.')
  }
  const record = payload as Record<string, unknown>
  if (typeof record.localDate !== 'string' || !isValidLocalDateKey(record.localDate)) {
    throw new Error('localDate must be a valid YYYY-MM-DD date string.')
  }
  return { localDate: record.localDate }
}

export function validateReportOpenFileRequest(payload: unknown): ReportOpenFileRequest {
  const base = validateReportDateRequest(payload)
  const record = payload as Record<string, unknown>
  let mode: 'open' | 'reveal' | undefined
  if (record.mode !== undefined) {
    if (record.mode !== 'open' && record.mode !== 'reveal') {
      throw new Error('mode must be "open" or "reveal".')
    }
    mode = record.mode
  }
  return { ...base, mode }
}

export function validateReportSetReflectionRequest(payload: unknown): ReportSetReflectionRequest {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new Error('Set reflection payload must be an object.')
  }
  const record = payload as Record<string, unknown>
  if (typeof record.localDate !== 'string' || !isValidLocalDateKey(record.localDate)) {
    throw new Error('localDate must be a valid YYYY-MM-DD date string.')
  }
  if (typeof record.text !== 'string') {
    throw new Error('Reflection text must be a string.')
  }
  if (record.text.length > MAX_REFLECTION_LENGTH) {
    throw new Error(`Reflection exceeds maximum length of ${MAX_REFLECTION_LENGTH} characters.`)
  }
  return { localDate: record.localDate, text: record.text }
}

export function validateReportsPrefsPatch(payload: unknown): ReportsPrefsPatch {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new Error('Reports preferences payload must be an object.')
  }
  const record = payload as Record<string, unknown>
  const patch: ReportsPrefsPatch = {}
  if (record.enabled !== undefined) {
    if (typeof record.enabled !== 'boolean') {
      throw new Error('enabled must be a boolean.')
    }
    patch.enabled = record.enabled
  }
  if (record.folderName !== undefined) {
    const validated = validateReportsFolderName(record.folderName)
    if (!validated.ok) {
      throw new Error(validated.error)
    }
    patch.folderName = validated.folderName
  }
  return patch
}

export function validateRevealBackupRequest(payload: unknown): RevealBackupRequest {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new Error('Reveal backup payload must be an object.')
  }
  const record = payload as Record<string, unknown>
  if (typeof record.backupId !== 'string' || record.backupId.trim().length === 0) {
    throw new Error('backupId must be a non-empty string.')
  }
  const clean = record.backupId.trim()
  if (clean.includes('/') || clean.includes('\\') || clean.includes('..')) {
    throw new Error('Invalid backupId.')
  }
  return { backupId: clean }
}

export function validateRestoreTargetRequest(payload: unknown): ValidateRestoreTargetRequest {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new Error('Restore target payload must be an object.')
  }
  const record = payload as Record<string, unknown>
  const hasBackupId = typeof record.backupId === 'string' && record.backupId.trim().length > 0
  const hasFilePath = typeof record.filePath === 'string' && record.filePath.trim().length > 0
  if (hasBackupId === hasFilePath) {
    throw new Error('Specify either backupId or filePath (not both).')
  }
  if (hasBackupId) {
    const clean = (record.backupId as string).trim()
    if (clean.includes('/') || clean.includes('\\') || clean.includes('..')) {
      throw new Error('Invalid backupId.')
    }
    return { backupId: clean }
  }
  return { filePath: (record.filePath as string).trim() }
}

export function validateClearApiCacheRequest(payload: unknown): ClearApiCacheRequest {
  if (payload === undefined || payload === null) {
    return {}
  }
  if (typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Clear API cache payload must be an object.')
  }
  const record = payload as Record<string, unknown>
  if (record.clearSubmissions !== undefined && typeof record.clearSubmissions !== 'boolean') {
    throw new Error('clearSubmissions must be a boolean.')
  }
  return { clearSubmissions: record.clearSubmissions === true }
}

export function validateExportDataRequest(payload: unknown): ExportDataRequest {
  if (payload === undefined || payload === null) {
    return {}
  }
  if (typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Export data payload must be an object.')
  }
  const record = payload as Record<string, unknown>
  if (record.includeSubmissions !== undefined && typeof record.includeSubmissions !== 'boolean') {
    throw new Error('includeSubmissions must be a boolean.')
  }
  return { includeSubmissions: record.includeSubmissions === true }
}

export function validateDeleteAllDataRequest(payload: unknown): DeleteAllDataRequest {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new Error('Delete all data payload must be an object.')
  }
  const record = payload as Record<string, unknown>
  if (record.confirmation !== 'DELETE') {
    throw new Error('Confirmation must be exactly "DELETE".')
  }
  if (record.saveBackupFirst !== undefined && typeof record.saveBackupFirst !== 'boolean') {
    throw new Error('saveBackupFirst must be a boolean.')
  }
  return {
    confirmation: 'DELETE',
    saveBackupFirst: record.saveBackupFirst !== false
  }
}

export function validateCommitMessageRequest(payload: unknown): CommitMessageRequest {
  if (payload === undefined || payload === null) {
    return {}
  }
  if (typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Commit message payload must be an object.')
  }
  const record = payload as Record<string, unknown>
  if (record.localDate === undefined || record.localDate === null) {
    return {}
  }
  if (typeof record.localDate !== 'string' || !isValidLocalDateKey(record.localDate.trim())) {
    throw new Error('localDate must be a valid YYYY-MM-DD date.')
  }
  return { localDate: record.localDate.trim() }
}

export const MAX_COPY_COMMIT_MESSAGE_LENGTH = 2000

export function validateCopyCommitMessageRequest(payload: unknown): CopyCommitMessageRequest {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new Error('Copy commit message payload must be an object.')
  }
  const record = payload as Record<string, unknown>
  if (typeof record.text !== 'string') {
    throw new Error('Commit message text must be a string.')
  }
  const trimmed = record.text.trim()
  if (trimmed.length === 0) {
    throw new Error('Commit message text cannot be empty.')
  }
  if (trimmed.length > MAX_COPY_COMMIT_MESSAGE_LENGTH) {
    throw new Error(
      `Commit message text must be at most ${MAX_COPY_COMMIT_MESSAGE_LENGTH} characters.`
    )
  }
  return { text: trimmed }
}

export function validateSetAutoCheckUpdatesRequest(payload: unknown): SetAutoCheckUpdatesRequest {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new Error('Auto-check updates payload must be an object.')
  }
  const record = payload as Record<string, unknown>
  if (typeof record.autoCheck !== 'boolean') {
    throw new Error('autoCheck must be a boolean.')
  }
  return { autoCheck: record.autoCheck }
}

export function isAllowedExternalUrl(rawUrl: string): boolean {
  if (typeof rawUrl !== 'string' || rawUrl.length === 0) {
    return false
  }

  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'https:') {
      return false
    }
    const host = parsed.hostname.toLowerCase()
    return host === 'codeforces.com' || host.endsWith('.codeforces.com')
  } catch {
    return false
  }
}
