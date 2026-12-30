import type { DatabaseSync } from 'node:sqlite'
import { join, posix } from 'path'
import {
  computeTargetRelPath,
  executeMove,
  isPathInsideWorkspace,
  nodeMoveFileSystem,
  parseRatingFolderName,
  planMove,
  scanWorkspace,
  validateRelativeWorkspacePath,
  type MoveFileSystem,
  type MoveTargetStatus
} from '../core'
import { withTransaction } from './connection'
import { OperationJournalRepository } from './repositories/operationJournalRepo'
import {
  ProblemsRepository,
  toProblemListItem,
  type ProblemRecord
} from './repositories/problemsRepo'
import { StatusHistoryRepository, type StatusHistoryReason } from './repositories/statusHistoryRepo'
import type {
  ClassifyProblemResult,
  ClassifyPreviewResult,
  ProblemStatus,
  StartupRecoveryItem,
  StartupRecoveryReport
} from '../shared/ipc'

export interface ClassifyServiceDeps {
  db: DatabaseSync
  problemsRepo: ProblemsRepository
  statusHistoryRepo: StatusHistoryRepository
  operationJournalRepo: OperationJournalRepository
  workspacePath: string | null
  fs?: MoveFileSystem
  caseInsensitive?: boolean
  backoffMs?: readonly number[]
}

function buildDemotionWarning(hasFile: boolean, toStatus: MoveTargetStatus): string {
  return hasFile
    ? `Demoting a Solved problem to ${toStatus} is an explicit correction and will move the file out of the rating root.`
    : `Demoting a Solved problem to ${toStatus} is an explicit correction.`
}

function normalizeRelForCompare(relPath: string, caseInsensitive: boolean): string {
  const norm = relPath.replace(/\\/g, '/')
  return caseInsensitive ? norm.toLowerCase() : norm
}

export async function findKeyDuplicateConflict(input: {
  workspacePath: string
  problemKey: string
  displayId: string
  currentRelPath: string
  problemsRepo: ProblemsRepository
  excludeProblemId?: number
  caseInsensitive?: boolean
  hasCustomFs?: boolean
}): Promise<{ collidingPath: string; error: string } | null> {
  const caseInsensitive = input.caseInsensitive ?? process.platform === 'win32'

  const otherDb = input.problemsRepo
    .list()
    .find((p) => p.key === input.problemKey && p.id !== input.excludeProblemId)
  if (otherDb) {
    const loc = otherDb.relPath ?? `status ${otherDb.status}`
    return {
      collidingPath: otherDb.relPath ?? otherDb.key,
      error: `Conflict: ${input.displayId} already exists in the database (${loc}).`
    }
  }

  try {
    const scan = await scanWorkspace(input.workspacePath)
    const currentNorm = normalizeRelForCompare(input.currentRelPath, caseInsensitive)
    for (const file of scan.files) {
      const fileKey =
        file.parseResult.kind === 'parsed'
          ? file.parseResult.canonicalKey
          : file.parseResult.localKey
      if (
        fileKey === input.problemKey &&
        normalizeRelForCompare(file.relativePath, caseInsensitive) !== currentNorm
      ) {
        return {
          collidingPath: file.absolutePath,
          error: `Conflict: another file for ${input.displayId} already exists at ${file.relativePath}.`
        }
      }
    }
  } catch (err) {
    // Allow unit tests using an in-memory mock MoveFileSystem without a real directory on disk.
    if (!input.hasCustomFs) {
      throw err
    }
  }

  return null
}

export async function previewProblemStatusChange(
  deps: ClassifyServiceDeps,
  input: { problemId: number; toStatus: MoveTargetStatus }
): Promise<ClassifyPreviewResult> {
  const problem = deps.problemsRepo.findById(input.problemId)
  if (!problem) {
    throw new Error(`Problem #${input.problemId} was not found.`)
  }

  const displayId =
    problem.contestId !== null && problem.idx !== null
      ? `${problem.contestId}${problem.idx}`
      : problem.key

  const requiresSolvedDemotionWarning = problem.status === 'solved' && input.toStatus !== 'solved'
  const warningMessage = requiresSolvedDemotionWarning
    ? buildDemotionWarning(problem.relPath !== null, input.toStatus)
    : null

  if (problem.status === input.toStatus) {
    return {
      ok: false,
      problemId: problem.id,
      displayId,
      fromStatus: problem.status,
      toStatus: input.toStatus,
      needsFileMove: false,
      sourceRelPath: problem.relPath,
      destinationRelPath: problem.relPath,
      sourceAbsPath: null,
      destinationAbsPath: null,
      collision: false,
      collidingPath: null,
      requiresSolvedDemotionWarning: false,
      warningMessage: null,
      error: `Problem is already marked ${input.toStatus}.`
    }
  }

  if (problem.relPath === null) {
    return {
      ok: true,
      problemId: problem.id,
      displayId,
      fromStatus: problem.status,
      toStatus: input.toStatus,
      needsFileMove: false,
      sourceRelPath: null,
      destinationRelPath: null,
      sourceAbsPath: null,
      destinationAbsPath: null,
      collision: false,
      collidingPath: null,
      requiresSolvedDemotionWarning,
      warningMessage,
      error: null
    }
  }

  if (!deps.workspacePath) {
    return {
      ok: false,
      problemId: problem.id,
      displayId,
      fromStatus: problem.status,
      toStatus: input.toStatus,
      needsFileMove: true,
      sourceRelPath: problem.relPath,
      destinationRelPath: null,
      sourceAbsPath: null,
      destinationAbsPath: null,
      collision: false,
      collidingPath: null,
      requiresSolvedDemotionWarning,
      warningMessage,
      error: 'Workspace folder is not configured.'
    }
  }

  const target = computeTargetRelPath(problem.relPath, problem.groupRating, input.toStatus)
  if (!target.ok) {
    return {
      ok: false,
      problemId: problem.id,
      displayId,
      fromStatus: problem.status,
      toStatus: input.toStatus,
      needsFileMove: true,
      sourceRelPath: problem.relPath,
      destinationRelPath: null,
      sourceAbsPath: null,
      destinationAbsPath: null,
      collision: false,
      collidingPath: null,
      requiresSolvedDemotionWarning,
      warningMessage,
      error: target.error
    }
  }

  const duplicateConflict = await findKeyDuplicateConflict({
    workspacePath: deps.workspacePath,
    problemKey: problem.key,
    displayId,
    currentRelPath: problem.relPath,
    problemsRepo: deps.problemsRepo,
    excludeProblemId: problem.id,
    caseInsensitive: deps.caseInsensitive,
    hasCustomFs: deps.fs !== undefined
  })
  if (duplicateConflict) {
    return {
      ok: false,
      problemId: problem.id,
      displayId,
      fromStatus: problem.status,
      toStatus: input.toStatus,
      needsFileMove: true,
      sourceRelPath: problem.relPath,
      destinationRelPath: target.destinationRelPath,
      sourceAbsPath: null,
      destinationAbsPath: null,
      collision: true,
      collidingPath: duplicateConflict.collidingPath,
      requiresSolvedDemotionWarning,
      warningMessage,
      error: duplicateConflict.error
    }
  }

  const plan = await planMove({
    workspacePath: deps.workspacePath,
    sourceRelPath: problem.relPath,
    destinationRelPath: target.destinationRelPath,
    fs: deps.fs,
    caseInsensitive: deps.caseInsensitive
  })

  return {
    ok: plan.ok,
    problemId: problem.id,
    displayId,
    fromStatus: problem.status,
    toStatus: input.toStatus,
    needsFileMove: plan.needsMove,
    sourceRelPath: plan.sourceRelPath,
    destinationRelPath: plan.destinationRelPath,
    sourceAbsPath: plan.sourceAbsPath,
    destinationAbsPath: plan.destinationAbsPath,
    collision: plan.collision,
    collidingPath: plan.collidingPath,
    requiresSolvedDemotionWarning,
    warningMessage,
    error: plan.error
  }
}

export async function applyProblemStatusChange(
  deps: ClassifyServiceDeps,
  input: {
    problemId: number
    toStatus: MoveTargetStatus
    confirmSolvedDemotion?: boolean
    sessionId?: number | null
  }
): Promise<ClassifyProblemResult> {
  const problem = deps.problemsRepo.findById(input.problemId)
  if (!problem) {
    return {
      ok: false,
      problem: null,
      collision: false,
      sourceAbsPath: null,
      destinationAbsPath: null,
      collidingPath: null,
      lockedFileError: false,
      error: `Problem #${input.problemId} was not found.`
    }
  }

  if (problem.status === input.toStatus) {
    const tags = deps.problemsRepo.getTags(problem.id)
    return {
      ok: true,
      problem: toProblemListItem(problem, tags),
      collision: false,
      sourceAbsPath: null,
      destinationAbsPath: null,
      collidingPath: null,
      lockedFileError: false,
      error: null
    }
  }

  const isSolvedDemotion = problem.status === 'solved' && input.toStatus !== 'solved'
  if (isSolvedDemotion && !input.confirmSolvedDemotion) {
    return {
      ok: false,
      problem: null,
      collision: false,
      sourceAbsPath: null,
      destinationAbsPath: null,
      collidingPath: null,
      lockedFileError: false,
      error: 'Explicit confirmation is required to demote a solved problem.'
    }
  }

  const reason: StatusHistoryReason = isSolvedDemotion ? 'correction' : 'user'
  const now = new Date().toISOString()
  const solvedAt = input.toStatus === 'solved' ? (problem.solvedAt ?? now) : null

  if (problem.relPath === null) {
    const updated = withTransaction(deps.db, () => {
      const next = deps.problemsRepo.updateStatusAndPath({
        id: problem.id,
        status: input.toStatus,
        relPath: null,
        solvedAt
      })
      deps.statusHistoryRepo.append({
        problemId: problem.id,
        fromStatus: problem.status,
        toStatus: input.toStatus,
        at: now,
        reason,
        sessionId: input.sessionId ?? null
      })
      return next
    })
    const tags = deps.problemsRepo.getTags(updated.id)
    return {
      ok: true,
      problem: toProblemListItem(updated, tags),
      collision: false,
      sourceAbsPath: null,
      destinationAbsPath: null,
      collidingPath: null,
      lockedFileError: false,
      error: null
    }
  }

  if (!deps.workspacePath) {
    return {
      ok: false,
      problem: null,
      collision: false,
      sourceAbsPath: null,
      destinationAbsPath: null,
      collidingPath: null,
      lockedFileError: false,
      error: 'Workspace folder is not configured.'
    }
  }

  const target = computeTargetRelPath(problem.relPath, problem.groupRating, input.toStatus)
  if (!target.ok) {
    return {
      ok: false,
      problem: null,
      collision: false,
      sourceAbsPath: null,
      destinationAbsPath: null,
      collidingPath: null,
      lockedFileError: false,
      error: target.error
    }
  }

  const displayId =
    problem.contestId !== null && problem.idx !== null
      ? `${problem.contestId}${problem.idx}`
      : problem.key

  const duplicateConflict = await findKeyDuplicateConflict({
    workspacePath: deps.workspacePath,
    problemKey: problem.key,
    displayId,
    currentRelPath: problem.relPath,
    problemsRepo: deps.problemsRepo,
    excludeProblemId: problem.id,
    caseInsensitive: deps.caseInsensitive,
    hasCustomFs: deps.fs !== undefined
  })
  if (duplicateConflict) {
    return {
      ok: false,
      problem: null,
      collision: true,
      sourceAbsPath: null,
      destinationAbsPath: null,
      collidingPath: duplicateConflict.collidingPath,
      lockedFileError: false,
      error: duplicateConflict.error
    }
  }

  let journalId: number | null = null

  const moveResult = await executeMove({
    workspacePath: deps.workspacePath,
    sourceRelPath: problem.relPath,
    destinationRelPath: target.destinationRelPath,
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
      deps.operationJournalRepo.markFailed(journalId, moveResult.error ?? 'Move failed.')
    }
    return {
      ok: false,
      problem: null,
      collision: moveResult.collision,
      sourceAbsPath: moveResult.sourceAbsPath,
      destinationAbsPath: moveResult.destinationAbsPath,
      collidingPath: moveResult.collidingPath,
      lockedFileError: moveResult.lockedFileError,
      error: moveResult.error ?? 'File move failed.'
    }
  }

  const updated = withTransaction(deps.db, () => {
    const next = deps.problemsRepo.updateStatusAndPath({
      id: problem.id,
      status: input.toStatus,
      relPath: moveResult.destinationRelPath,
      solvedAt
    })
    deps.statusHistoryRepo.append({
      problemId: problem.id,
      fromStatus: problem.status,
      toStatus: input.toStatus,
      at: now,
      reason,
      sessionId: input.sessionId ?? null
    })
    if (journalId !== null) {
      deps.operationJournalRepo.markDone(journalId)
    }
    return next
  })

  const tags = deps.problemsRepo.getTags(updated.id)
  return {
    ok: true,
    problem: toProblemListItem(updated, tags),
    collision: false,
    sourceAbsPath: moveResult.sourceAbsPath,
    destinationAbsPath: moveResult.destinationAbsPath,
    collidingPath: null,
    lockedFileError: false,
    error: null
  }
}

function inferStatusFromRelPath(relPath: string): ProblemStatus | null {
  const normalized = relPath.replace(/\\/g, '/')
  const segments = normalized.split('/')
  if (segments.length < 2 || parseRatingFolderName(segments[0]) === null) {
    return null
  }
  if (segments.length === 2) {
    return 'solved'
  }
  const sub = segments[1].toLowerCase()
  if (sub === 'todo' || sub === 'attempted' || sub === 'later') {
    return sub
  }
  return null
}

async function checkFileExistsInsideWorkspace(
  workspaceRealPath: string,
  relPath: string,
  fsApi: MoveFileSystem,
  caseInsensitive: boolean
): Promise<boolean> {
  const validated = validateRelativeWorkspacePath(relPath)
  if (!validated.ok) {
    return false
  }
  const absPath = join(workspaceRealPath, ...validated.segments)
  try {
    const stats = await fsApi.lstat(absPath)
    if (stats.isSymbolicLink() || !stats.isFile()) {
      return false
    }
    const real = await fsApi.realpath(absPath)
    return isPathInsideWorkspace(workspaceRealPath, real, caseInsensitive)
  } catch {
    return false
  }
}

function findProblemByRelPath(
  problemsRepo: ProblemsRepository,
  relPath: string,
  caseInsensitive: boolean
): ProblemRecord | null {
  const all = problemsRepo.list()
  const target = caseInsensitive ? relPath.toLowerCase() : relPath
  return (
    all.find((p) => {
      if (!p.relPath) return false
      return (caseInsensitive ? p.relPath.toLowerCase() : p.relPath) === target
    }) ?? null
  )
}

export async function reconcilePendingJournal(
  deps: ClassifyServiceDeps
): Promise<StartupRecoveryReport> {
  const pendingRows = deps.operationJournalRepo.listPending()
  if (pendingRows.length === 0) {
    return { reconciledCount: 0, items: [] }
  }

  const fsApi = deps.fs ?? nodeMoveFileSystem
  const caseInsensitive = deps.caseInsensitive ?? process.platform === 'win32'
  const items: StartupRecoveryItem[] = []

  if (!deps.workspacePath) {
    for (const row of pendingRows) {
      items.push({
        journalId: row.id,
        sourceRelPath: row.source,
        destinationRelPath: row.destination,
        outcome: 'workspace_unavailable',
        message: `Pending move (${row.source} -> ${row.destination}) could not be reconciled because the workspace is unavailable.`
      })
    }
    return { reconciledCount: 0, items }
  }

  let workspaceRealPath: string
  try {
    workspaceRealPath = await fsApi.realpath(deps.workspacePath)
  } catch {
    for (const row of pendingRows) {
      items.push({
        journalId: row.id,
        sourceRelPath: row.source,
        destinationRelPath: row.destination,
        outcome: 'workspace_unavailable',
        message: `Pending move (${row.source} -> ${row.destination}) could not be reconciled because the workspace is unavailable.`
      })
    }
    return { reconciledCount: 0, items }
  }

  for (const row of pendingRows) {
    const sourceExists = await checkFileExistsInsideWorkspace(
      workspaceRealPath,
      row.source,
      fsApi,
      caseInsensitive
    )
    const destExists = await checkFileExistsInsideWorkspace(
      workspaceRealPath,
      row.destination,
      fsApi,
      caseInsensitive
    )

    const problem =
      findProblemByRelPath(deps.problemsRepo, row.source, caseInsensitive) ??
      findProblemByRelPath(deps.problemsRepo, row.destination, caseInsensitive)

    const now = new Date().toISOString()

    if (destExists && !sourceExists) {
      const inferredStatus = inferStatusFromRelPath(row.destination)
      withTransaction(deps.db, () => {
        if (problem) {
          const nextStatus = inferredStatus ?? problem.status
          const solvedAt = nextStatus === 'solved' ? (problem.solvedAt ?? now) : null
          deps.problemsRepo.updateStatusAndPath({
            id: problem.id,
            status: nextStatus,
            relPath: row.destination,
            solvedAt
          })
          if (nextStatus !== problem.status) {
            deps.statusHistoryRepo.append({
              problemId: problem.id,
              fromStatus: problem.status,
              toStatus: nextStatus,
              at: now,
              reason: 'reconcile'
            })
          }
        }
        deps.operationJournalRepo.markDone(row.id, now)
      })
      items.push({
        journalId: row.id,
        sourceRelPath: row.source,
        destinationRelPath: row.destination,
        outcome: 'completed_on_disk',
        message: `Recovered interrupted move: file was already at ${posix.normalize(row.destination)}; updated database to match.`
      })
    } else if (sourceExists && !destExists) {
      const msg = 'Interrupted move did not complete; file remains at source.'
      withTransaction(deps.db, () => {
        if (problem && problem.relPath !== row.source) {
          deps.problemsRepo.updateStatusAndPath({
            id: problem.id,
            status: problem.status,
            relPath: row.source
          })
        }
        deps.operationJournalRepo.markFailed(row.id, msg, now)
      })
      items.push({
        journalId: row.id,
        sourceRelPath: row.source,
        destinationRelPath: row.destination,
        outcome: 'reverted_to_source',
        message: `Recovered interrupted move: file remained at ${row.source}; kept previous status.`
      })
    } else if (sourceExists && destExists) {
      const msg = 'Interrupted move left both source and destination on disk.'
      deps.operationJournalRepo.markFailed(row.id, msg, now)
      items.push({
        journalId: row.id,
        sourceRelPath: row.source,
        destinationRelPath: row.destination,
        outcome: 'both_exist',
        message: `Interrupted move left both ${row.source} and ${row.destination} on disk; kept previous status.`
      })
    } else {
      const msg = 'Interrupted move: neither source nor destination file was found.'
      deps.operationJournalRepo.markFailed(row.id, msg, now)
      items.push({
        journalId: row.id,
        sourceRelPath: row.source,
        destinationRelPath: row.destination,
        outcome: 'missing_both',
        message: `Interrupted move: neither ${row.source} nor ${row.destination} was found on disk.`
      })
    }
  }

  return {
    reconciledCount: items.length,
    items
  }
}
