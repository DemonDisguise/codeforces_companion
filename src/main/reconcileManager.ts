import type { ReconcileItem } from '../core'
import {
  acceptReconcileItem,
  detectWorkspaceReconciliation,
  previewRevertReconcileItem,
  readDatabaseMeta,
  revertReconcileItem,
  type DatabaseContext,
  type ReconcileServiceDeps
} from '../database'
import type {
  ProblemStatus,
  ReconcileAcceptBatchResponse,
  ReconcileAcceptRequest,
  ReconcileAcceptResponse,
  ReconcileRevertPreview,
  ReconcileRevertResponse,
  ReconcileRunPayload,
  ReconcileStatePayload,
  ScanChangesSummary
} from '../shared/ipc'
import { WORKSPACE_PATH_SETTING_KEY } from './settings'
import { inspectWorkspaceRepoState, validateWorkspacePath } from './workspace'

const DEFAULT_FOCUS_THROTTLE_MS = 30_000

function formatChangesSummary(counts: {
  newFilesCount: number
  missingFilesCount: number
  movedOutsideCount: number
  cameBackCount: number
  conflictCount: number
}): string {
  const parts: string[] = []
  if (counts.newFilesCount > 0) {
    parts.push(`${counts.newFilesCount} new ${counts.newFilesCount === 1 ? 'file' : 'files'}`)
  }
  if (counts.missingFilesCount > 0) {
    parts.push(
      `${counts.missingFilesCount} missing ${counts.missingFilesCount === 1 ? 'file' : 'files'}`
    )
  }
  if (counts.movedOutsideCount > 0) {
    parts.push(`${counts.movedOutsideCount} moved outside the app`)
  }
  if (counts.cameBackCount > 0) {
    parts.push(`${counts.cameBackCount} returned ${counts.cameBackCount === 1 ? 'file' : 'files'}`)
  }
  if (counts.conflictCount > 0) {
    parts.push(`${counts.conflictCount} ${counts.conflictCount === 1 ? 'conflict' : 'conflicts'}`)
  }
  return parts.length > 0 ? parts.join(', ') : 'No changes since last scan'
}

export class ReconcileManager {
  private readonly dbContext: DatabaseContext
  private readonly throttleMs: number
  private lastItems: ReconcileItem[] = []
  private lastIgnoredRatingFolders: string[] = []
  private readonly ignoredItemIds = new Set<string>()
  private lastCheckedAtMs = 0
  private lastCheckedAtIso: string | null = null
  private generation = 0
  private disposed = false
  private needsInitialImport = false
  private looksEmptyWarning = false

  constructor(dbContext: DatabaseContext, throttleMs: number = DEFAULT_FOCUS_THROTTLE_MS) {
    this.dbContext = dbContext
    this.throttleMs = throttleMs
  }

  /**
   * Stops any in-flight reconciliation results from taking effect and clears cached state.
   */
  reset(): void {
    this.disposed = true
    this.generation += 1
    this.lastItems = []
    this.lastIgnoredRatingFolders = []
    this.ignoredItemIds.clear()
    this.lastCheckedAtMs = 0
    this.lastCheckedAtIso = null
    this.needsInitialImport = false
    this.looksEmptyWarning = false
  }

  private getWorkspacePath(): string | null {
    return this.dbContext.settings.get<string>(WORKSPACE_PATH_SETTING_KEY) ?? null
  }

  private getDeps(workspacePath: string | null): ReconcileServiceDeps {
    return {
      db: this.dbContext.db,
      problemsRepo: this.dbContext.problems,
      statusHistoryRepo: this.dbContext.statusHistory,
      operationJournalRepo: this.dbContext.operationJournal,
      workspacePath
    }
  }

  getIgnoredRatingFolders(): string[] {
    return [...this.lastIgnoredRatingFolders]
  }

  getState(): ReconcileStatePayload {
    const visibleItems = this.lastItems.filter((item) => !this.ignoredItemIds.has(item.itemId))
    let movedCount = 0
    let missingCount = 0
    let newFileCount = 0
    let cameBackCount = 0
    let conflictCount = 0

    for (const item of visibleItems) {
      if (item.kind === 'moved_outside') movedCount += 1
      else if (item.kind === 'missing') missingCount += 1
      else if (item.kind === 'new_file') newFileCount += 1
      else if (item.kind === 'file_came_back') cameBackCount += 1
      else if (item.kind === 'conflict') conflictCount += 1
    }

    return {
      items: visibleItems,
      movedCount,
      missingCount,
      newFileCount,
      cameBackCount,
      conflictCount,
      totalCount: visibleItems.length,
      needsInitialImport: this.needsInitialImport,
      looksEmptyWarning: this.looksEmptyWarning,
      lastCheckedAt: this.lastCheckedAtIso
    }
  }

  async runIfDue(): Promise<ReconcileStatePayload | null> {
    const nowMs = Date.now()
    if (this.lastCheckedAtMs > 0 && nowMs - this.lastCheckedAtMs < this.throttleMs) {
      return null
    }
    const result = await this.run({ clearIgnored: false })
    return result?.state ?? null
  }

  async run(options: { clearIgnored?: boolean } = {}): Promise<ReconcileRunPayload | null> {
    if (this.disposed) {
      return null
    }
    const runGeneration = this.generation

    if (options.clearIgnored) {
      this.ignoredItemIds.clear()
    }

    const rawPath = this.getWorkspacePath()
    if (!rawPath) {
      this.lastItems = []
      this.lastCheckedAtMs = Date.now()
      this.lastCheckedAtIso = new Date(this.lastCheckedAtMs).toISOString()
      return null
    }

    const validation = await validateWorkspacePath(rawPath)
    if (this.disposed || runGeneration !== this.generation) {
      return null
    }
    if (!validation.ok) {
      this.lastItems = []
      this.lastCheckedAtMs = Date.now()
      this.lastCheckedAtIso = new Date(this.lastCheckedAtMs).toISOString()
      return null
    }

    const [{ scan, computation }, repoState] = await Promise.all([
      detectWorkspaceReconciliation(this.getDeps(validation.path)),
      inspectWorkspaceRepoState(validation.path)
    ])
    if (this.disposed || runGeneration !== this.generation) {
      return null
    }

    this.lastIgnoredRatingFolders = [...scan.ignoredRatingFolders]

    const totalProblemsInDb = this.dbContext.problems.getLibrary({}).counts.all
    const meta = readDatabaseMeta(this.dbContext.db)
    const importCompleted = meta ? meta.importCompletedAt !== null : totalProblemsInDb > 0

    if (!importCompleted) {
      this.needsInitialImport = true
      this.looksEmptyWarning = false
      this.lastItems = []
      this.lastCheckedAtMs = Date.now()
      this.lastCheckedAtIso = new Date(this.lastCheckedAtMs).toISOString()
      return {
        state: this.getState(),
        scanPayload: {
          scan,
          hasGit: repoState.hasGit,
          hasGitignore: repoState.hasGitignore
        },
        changesSinceLastScan: {
          newFilesCount: 0,
          missingFilesCount: 0,
          movedOutsideCount: 0,
          cameBackCount: 0,
          conflictCount: 0,
          summaryText: 'Initial import needed'
        }
      }
    }

    if (totalProblemsInDb === 0) {
      this.needsInitialImport = false
      this.looksEmptyWarning = true
      this.lastItems = []
      this.lastCheckedAtMs = Date.now()
      this.lastCheckedAtIso = new Date(this.lastCheckedAtMs).toISOString()
      return {
        state: this.getState(),
        scanPayload: {
          scan,
          hasGit: repoState.hasGit,
          hasGitignore: repoState.hasGitignore
        },
        changesSinceLastScan: {
          newFilesCount: 0,
          missingFilesCount: 0,
          movedOutsideCount: 0,
          cameBackCount: 0,
          conflictCount: 0,
          summaryText: 'Database looks empty'
        }
      }
    }

    this.needsInitialImport = false
    this.looksEmptyWarning = false
    this.lastItems = computation.items
    this.lastCheckedAtMs = Date.now()
    this.lastCheckedAtIso = new Date(this.lastCheckedAtMs).toISOString()

    const changesSinceLastScan: ScanChangesSummary = {
      newFilesCount: computation.newFileCount,
      missingFilesCount: computation.missingCount,
      movedOutsideCount: computation.movedCount,
      cameBackCount: computation.cameBackCount,
      conflictCount: computation.conflictCount,
      summaryText: formatChangesSummary({
        newFilesCount: computation.newFileCount,
        missingFilesCount: computation.missingCount,
        movedOutsideCount: computation.movedCount,
        cameBackCount: computation.cameBackCount,
        conflictCount: computation.conflictCount
      })
    }

    return {
      state: this.getState(),
      scanPayload: {
        scan,
        hasGit: repoState.hasGit,
        hasGitignore: repoState.hasGitignore
      },
      changesSinceLastScan
    }
  }

  async acceptItem(input: {
    itemId: string
    targetStatus?: ProblemStatus
    confirmSolved?: boolean
  }): Promise<ReconcileAcceptResponse> {
    const item = this.lastItems.find((i) => i.itemId === input.itemId)
    if (!item) {
      return {
        ok: false,
        message: null,
        error: 'Reconciliation item is no longer active. Run Rescan to refresh.',
        state: this.getState()
      }
    }

    const workspacePath = this.getWorkspacePath()
    const result = await acceptReconcileItem(this.getDeps(workspacePath), {
      item,
      targetStatus: input.targetStatus,
      confirmSolved: input.confirmSolved
    })

    if (result.ok) {
      this.ignoredItemIds.delete(input.itemId)
      await this.run({ clearIgnored: false })
    }

    return {
      ok: result.ok,
      message: result.message,
      error: result.error,
      state: this.getState()
    }
  }

  async previewRevert(itemId: string): Promise<ReconcileRevertPreview> {
    const item = this.lastItems.find((i) => i.itemId === itemId)
    if (!item || item.kind !== 'moved_outside') {
      return {
        ok: false,
        itemId,
        displayId: '',
        sourceRelPath: '',
        destinationRelPath: '',
        sourceAbsPath: null,
        destinationAbsPath: null,
        collision: false,
        collidingPath: null,
        error: 'Only files moved outside the app can be reverted.'
      }
    }

    const workspacePath = this.getWorkspacePath()
    return previewRevertReconcileItem(this.getDeps(workspacePath), item)
  }

  async revertItem(itemId: string): Promise<ReconcileRevertResponse> {
    const item = this.lastItems.find((i) => i.itemId === itemId)
    if (!item || item.kind !== 'moved_outside') {
      return {
        ok: false,
        collision: false,
        collidingPath: null,
        lockedFileError: false,
        message: null,
        error: 'Only files moved outside the app can be reverted.',
        state: this.getState()
      }
    }

    const workspacePath = this.getWorkspacePath()
    const result = await revertReconcileItem(this.getDeps(workspacePath), item)
    if (result.ok) {
      this.ignoredItemIds.delete(itemId)
      await this.run({ clearIgnored: false })
    }

    return {
      ...result,
      state: this.getState()
    }
  }

  ignoreItem(itemId: string): ReconcileStatePayload {
    this.ignoredItemIds.add(itemId)
    return this.getState()
  }

  async acceptBatch(
    entries: readonly ReconcileAcceptRequest[]
  ): Promise<ReconcileAcceptBatchResponse> {
    let acceptedCount = 0
    let failedCount = 0
    let lastError: string | null = null

    const itemMap = new Map(this.lastItems.map((item) => [item.itemId, item]))
    const workspacePath = this.getWorkspacePath()

    for (const entry of entries) {
      const item = itemMap.get(entry.itemId)
      if (!item) {
        failedCount += 1
        lastError = 'One or more reconciliation items are no longer active.'
        continue
      }
      const res = await acceptReconcileItem(this.getDeps(workspacePath), {
        item,
        targetStatus: entry.targetStatus,
        confirmSolved: entry.confirmSolved
      })
      if (res.ok) {
        this.ignoredItemIds.delete(entry.itemId)
        acceptedCount += 1
      } else {
        failedCount += 1
        lastError = res.error ?? lastError
      }
    }

    if (acceptedCount > 0) {
      await this.run({ clearIgnored: false })
    }

    return {
      ok: failedCount === 0,
      acceptedCount,
      failedCount,
      message:
        acceptedCount > 0
          ? `Accepted ${acceptedCount} ${acceptedCount === 1 ? 'file' : 'files'}.`
          : null,
      error: lastError,
      state: this.getState()
    }
  }

  ignoreBatch(itemIds: readonly string[]): ReconcileStatePayload {
    for (const id of itemIds) {
      this.ignoredItemIds.add(id)
    }
    return this.getState()
  }
}
