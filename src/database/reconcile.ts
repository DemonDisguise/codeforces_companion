import type { DatabaseSync } from 'node:sqlite'
import {
  computeReconciliation,
  executeMove,
  isTrackedProblemRow,
  planMove,
  scanWorkspace,
  type MoveFileSystem,
  type ReconcileComputation,
  type ReconcileItem,
  type ReconcileMovedItem,
  type ReconcileStatus,
  type WorkspaceScanResult
} from '../core'
import { findKeyDuplicateConflict } from './classify'
import { withTransaction } from './connection'
import { OperationJournalRepository } from './repositories/operationJournalRepo'
import { ProblemsRepository } from './repositories/problemsRepo'
import { StatusHistoryRepository } from './repositories/statusHistoryRepo'

export interface ReconcileServiceDeps {
  db: DatabaseSync
  problemsRepo: ProblemsRepository
  statusHistoryRepo: StatusHistoryRepository
  operationJournalRepo: OperationJournalRepository
  workspacePath: string | null
  fs?: MoveFileSystem
  caseInsensitive?: boolean
  backoffMs?: readonly number[]
}

export interface DetectReconciliationResult {
  scan: WorkspaceScanResult
  computation: ReconcileComputation
}

export interface AcceptReconcileResult {
  ok: boolean
  message: string | null
  error: string | null
}

export interface RevertPreviewResult {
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

export interface RevertReconcileResult {
  ok: boolean
  collision: boolean
  collidingPath: string | null
  lockedFileError: boolean
  message: string | null
  error: string | null
}

/**
 * Strictly read-only comparison between the workspace filesystem and SQLite.
 */
export async function detectWorkspaceReconciliation(
  deps: ReconcileServiceDeps
): Promise<DetectReconciliationResult> {
  if (!deps.workspacePath) {
    throw new Error('Workspace folder is not configured.')
  }

  const scan = await scanWorkspace(deps.workspacePath)
  // Exclude DB rows belonging to invalid/ignored rating folders so reconciliation
  // never reports them as missing, moved, or changed.
  const dbProblems = deps.problemsRepo
    .list()
    .filter((p) => isTrackedProblemRow(p.groupRating, p.relPath))
    .map((p) => ({
      id: p.id,
      key: p.key,
      contestId: p.contestId,
      idx: p.idx,
      groupRating: p.groupRating,
      status: p.status,
      relPath: p.relPath,
      solvedAt: p.solvedAt
    }))

  const computation = computeReconciliation({
    scan,
    dbProblems,
    caseInsensitive: deps.caseInsensitive
  })

  return { scan, computation }
}

export async function acceptReconcileItem(
  deps: ReconcileServiceDeps,
  input: {
    item: ReconcileItem
    targetStatus?: ReconcileStatus
    confirmSolved?: boolean
    now?: () => string
  }
): Promise<AcceptReconcileResult> {
  const { item } = input
  const now = (input.now ?? (() => new Date().toISOString()))()

  if (item.kind === 'conflict') {
    return {
      ok: false,
      message: null,
      error: item.message
    }
  }

  if (item.kind === 'moved_outside') {
    const problem = deps.problemsRepo.findById(item.problemId)
    if (!problem) {
      return { ok: false, message: null, error: `Problem #${item.problemId} was not found.` }
    }

    if (deps.workspacePath) {
      const conflict = await findKeyDuplicateConflict({
        workspacePath: deps.workspacePath,
        problemKey: problem.key,
        displayId: item.displayId,
        currentRelPath: item.toRelPath,
        problemsRepo: deps.problemsRepo,
        excludeProblemId: problem.id,
        caseInsensitive: deps.caseInsensitive,
        hasCustomFs: deps.fs !== undefined
      })
      if (conflict) {
        return { ok: false, message: null, error: conflict.error }
      }
    }

    const nextStatus = input.targetStatus ?? item.suggestedStatus
    if (item.requiresSolvedConfirmation && nextStatus === 'solved' && !input.confirmSolved) {
      return {
        ok: false,
        message: null,
        error: 'Explicit confirmation is required to mark a file at the rating root as Solved.'
      }
    }

    const solvedAt = nextStatus === 'solved' ? (problem.solvedAt ?? now) : null
    withTransaction(deps.db, () => {
      deps.problemsRepo.updateStatusAndPath({
        id: problem.id,
        status: nextStatus,
        relPath: item.toRelPath,
        solvedAt
      })
      deps.statusHistoryRepo.append({
        problemId: problem.id,
        fromStatus: problem.status,
        toStatus: nextStatus,
        at: now,
        reason: 'reconcile'
      })
    })

    return {
      ok: true,
      message: `Updated ${item.displayId} to ${nextStatus} (${item.toRelPath}).`,
      error: null
    }
  }

  if (item.kind === 'missing') {
    const problem = deps.problemsRepo.findById(item.problemId)
    if (!problem) {
      return { ok: false, message: null, error: `Problem #${item.problemId} was not found.` }
    }

    withTransaction(deps.db, () => {
      deps.problemsRepo.updateStatusAndPath({
        id: problem.id,
        status: problem.status,
        relPath: null
      })
      deps.statusHistoryRepo.append({
        problemId: problem.id,
        fromStatus: problem.status,
        toStatus: problem.status,
        at: now,
        reason: 'reconcile'
      })
    })

    return {
      ok: true,
      message: `Cleared missing file link for ${item.displayId} (kept status ${problem.status}).`,
      error: null
    }
  }

  if (item.kind === 'file_came_back') {
    const problem = deps.problemsRepo.findById(item.problemId)
    if (!problem) {
      return { ok: false, message: null, error: `Problem #${item.problemId} was not found.` }
    }
    if (problem.relPath !== null) {
      return {
        ok: false,
        message: null,
        error: `Conflict: ${item.displayId} already points to ${problem.relPath}.`
      }
    }

    if (deps.workspacePath) {
      const conflict = await findKeyDuplicateConflict({
        workspacePath: deps.workspacePath,
        problemKey: problem.key,
        displayId: item.displayId,
        currentRelPath: item.relPath,
        problemsRepo: deps.problemsRepo,
        excludeProblemId: problem.id,
        caseInsensitive: deps.caseInsensitive,
        hasCustomFs: deps.fs !== undefined
      })
      if (conflict) {
        return { ok: false, message: null, error: conflict.error }
      }
    }

    withTransaction(deps.db, () => {
      deps.problemsRepo.updateStatusAndPath({
        id: problem.id,
        status: problem.status,
        relPath: item.relPath
      })
      deps.statusHistoryRepo.append({
        problemId: problem.id,
        fromStatus: problem.status,
        toStatus: problem.status,
        at: now,
        reason: 'reconcile'
      })
    })

    return {
      ok: true,
      message: `Linked ${item.relPath} to existing ${item.displayId} record (kept status ${problem.status}).`,
      error: null
    }
  }

  // item.kind === 'new_file'
  const existingByKey = deps.problemsRepo.findByKey(item.key)
  if (existingByKey) {
    // If the existing row is currently ignored (invalid folder), relink it on explicit Accept:
    // keep id, status, history, sessions, and timestamps untouched, updating only rel_path and group_rating.
    if (!isTrackedProblemRow(existingByKey.groupRating, existingByKey.relPath)) {
      const oldLoc = existingByKey.relPath ?? `r_${String(existingByKey.groupRating ?? '?')}`
      withTransaction(deps.db, () => {
        deps.db
          .prepare('UPDATE problems SET rel_path = ?, group_rating = ? WHERE id = ?;')
          .run(item.relPath, item.diskRating, existingByKey.id)
        deps.statusHistoryRepo.append({
          problemId: existingByKey.id,
          fromStatus: existingByKey.status,
          toStatus: existingByKey.status,
          at: now,
          reason: 'reconcile'
        })
      })
      return {
        ok: true,
        message: `Relinked ${item.displayId} from ${oldLoc} to ${item.relPath}.`,
        error: null
      }
    }

    const existingLoc = existingByKey.relPath ?? `status ${existingByKey.status}`
    return {
      ok: false,
      message: null,
      error: `Conflict: ${item.displayId} already exists in the database (${existingLoc}).`
    }
  }

  const nextStatus = input.targetStatus ?? item.suggestedStatus
  if (!item.allowedStatuses.includes(nextStatus)) {
    return {
      ok: false,
      message: null,
      error: `Status "${nextStatus}" is not valid for ${item.relPath}.`
    }
  }

  if (item.diskLocation === 'root' && nextStatus === 'solved' && !input.confirmSolved) {
    return {
      ok: false,
      message: null,
      error: 'Explicit confirmation is required to import a rating-root file as Solved.'
    }
  }

  withTransaction(deps.db, () => {
    const created = deps.problemsRepo.upsertByKey({
      key: item.key,
      contestId: item.contestId,
      idx: item.idx,
      groupRating: item.diskRating,
      status: nextStatus,
      relPath: item.relPath,
      solvedAt: nextStatus === 'solved' ? now : null,
      createdAt: now
    })
    deps.statusHistoryRepo.append({
      problemId: created.id,
      fromStatus: null,
      toStatus: nextStatus,
      at: now,
      reason: 'reconcile'
    })
  })

  return {
    ok: true,
    message: `Imported ${item.displayId} as ${nextStatus}.`,
    error: null
  }
}

export async function previewRevertReconcileItem(
  deps: ReconcileServiceDeps,
  item: ReconcileMovedItem
): Promise<RevertPreviewResult> {
  if (!deps.workspacePath) {
    return {
      ok: false,
      itemId: item.itemId,
      displayId: item.displayId,
      sourceRelPath: item.toRelPath,
      destinationRelPath: item.fromRelPath,
      sourceAbsPath: null,
      destinationAbsPath: null,
      collision: false,
      collidingPath: null,
      error: 'Workspace folder is not configured.'
    }
  }

  const conflict = await findKeyDuplicateConflict({
    workspacePath: deps.workspacePath,
    problemKey: item.key,
    displayId: item.displayId,
    currentRelPath: item.toRelPath,
    problemsRepo: deps.problemsRepo,
    excludeProblemId: item.problemId,
    caseInsensitive: deps.caseInsensitive,
    hasCustomFs: deps.fs !== undefined
  })
  if (conflict) {
    return {
      ok: false,
      itemId: item.itemId,
      displayId: item.displayId,
      sourceRelPath: item.toRelPath,
      destinationRelPath: item.fromRelPath,
      sourceAbsPath: null,
      destinationAbsPath: null,
      collision: true,
      collidingPath: conflict.collidingPath,
      error: conflict.error
    }
  }

  const plan = await planMove({
    workspacePath: deps.workspacePath,
    sourceRelPath: item.toRelPath,
    destinationRelPath: item.fromRelPath,
    fs: deps.fs,
    caseInsensitive: deps.caseInsensitive
  })

  return {
    ok: plan.ok,
    itemId: item.itemId,
    displayId: item.displayId,
    sourceRelPath: plan.sourceRelPath,
    destinationRelPath: plan.destinationRelPath,
    sourceAbsPath: plan.sourceAbsPath,
    destinationAbsPath: plan.destinationAbsPath,
    collision: plan.collision,
    collidingPath: plan.collidingPath,
    error: plan.error
  }
}

export async function revertReconcileItem(
  deps: ReconcileServiceDeps,
  item: ReconcileMovedItem,
  nowFn: () => string = () => new Date().toISOString()
): Promise<RevertReconcileResult> {
  if (!deps.workspacePath) {
    return {
      ok: false,
      collision: false,
      collidingPath: null,
      lockedFileError: false,
      message: null,
      error: 'Workspace folder is not configured.'
    }
  }

  const conflict = await findKeyDuplicateConflict({
    workspacePath: deps.workspacePath,
    problemKey: item.key,
    displayId: item.displayId,
    currentRelPath: item.toRelPath,
    problemsRepo: deps.problemsRepo,
    excludeProblemId: item.problemId,
    caseInsensitive: deps.caseInsensitive,
    hasCustomFs: deps.fs !== undefined
  })
  if (conflict) {
    return {
      ok: false,
      collision: true,
      collidingPath: conflict.collidingPath,
      lockedFileError: false,
      message: null,
      error: conflict.error
    }
  }

  const now = nowFn()
  let journalId: number | null = null

  const moveResult = await executeMove({
    workspacePath: deps.workspacePath,
    sourceRelPath: item.toRelPath,
    destinationRelPath: item.fromRelPath,
    fs: deps.fs,
    caseInsensitive: deps.caseInsensitive,
    backoffMs: deps.backoffMs,
    onBeforeFsTouch: ({ sourceRelPath, destinationRelPath }) => {
      const entry = deps.operationJournalRepo.createPending({
        kind: 'move',
        source: sourceRelPath,
        destination: destinationRelPath,
        createdAt: now
      })
      journalId = entry.id
    }
  })

  if (!moveResult.ok) {
    if (journalId !== null) {
      deps.operationJournalRepo.markFailed(journalId, moveResult.error ?? 'Revert move failed.')
    }
    return {
      ok: false,
      collision: moveResult.collision,
      collidingPath: moveResult.collidingPath,
      lockedFileError: moveResult.lockedFileError,
      message: null,
      error: moveResult.error ?? 'Unable to revert file move.'
    }
  }

  withTransaction(deps.db, () => {
    deps.problemsRepo.updateStatusAndPath({
      id: item.problemId,
      status: item.fromStatus,
      relPath: moveResult.destinationRelPath
    })
    if (journalId !== null) {
      deps.operationJournalRepo.markDone(journalId)
    }
  })

  return {
    ok: true,
    collision: false,
    collidingPath: null,
    lockedFileError: false,
    message: `Reverted ${item.displayId} back to ${moveResult.destinationRelPath}.`,
    error: null
  }
}
