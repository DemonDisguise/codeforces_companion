import type { DatabaseSync } from 'node:sqlite'
import {
  getIgnoredFolderLabel,
  isTrackedProblemRow,
  isValidRating,
  parseCodeforcesId,
  type WorkspaceScanResult
} from '../core'
import {
  getAllowedImportStatuses,
  type CommitImportResult,
  type ProblemListItem,
  type ProblemStatus
} from '../shared/ipc'
import { withTransaction } from './connection'
import { ProblemsRepository, toProblemListItem } from './repositories/problemsRepo'
import { StatusHistoryRepository } from './repositories/statusHistoryRepo'

export interface CommitWorkspaceImportInput {
  db: DatabaseSync
  problemsRepo: ProblemsRepository
  statusHistoryRepo: StatusHistoryRepository
  scan: WorkspaceScanResult
  decisions: Record<string, ProblemStatus>
  now?: () => string
}

/**
 * Persists a reviewed workspace scan into SQLite without touching any files
 * on disk. Enforces location-consistency rules, skips duplicate-key conflicts,
 * imports unrecognised files as `local:<path>` unreviewed, and is idempotent
 * on re-import (existing problems keep their status and history).
 */
export function commitWorkspaceImport(input: CommitWorkspaceImportInput): CommitImportResult {
  const { db, problemsRepo, statusHistoryRepo, scan, decisions } = input
  const now = input.now ?? (() => new Date().toISOString())

  const conflictPaths = new Set<string>()
  for (const conflict of scan.conflicts) {
    for (const file of conflict.files) {
      conflictPaths.add(file.relativePath)
    }
  }

  return withTransaction(db, () => {
    let importedCount = 0
    let skippedExistingCount = 0
    let skippedConflictCount = 0
    let unrecognisedCount = 0

    for (const file of scan.files) {
      if (conflictPaths.has(file.relativePath)) {
        skippedConflictCount += 1
        continue
      }

      const isParsed = file.parseResult.kind === 'parsed'
      const allowed = getAllowedImportStatuses(file.folderLocation, isParsed, false)
      const chosenStatus = decisions[file.relativePath] ?? file.suggestedStatus

      if (!allowed.includes(chosenStatus)) {
        throw new Error(
          `Status "${chosenStatus}" is not allowed for "${file.relativePath}" in ${file.folderLocation}/.`
        )
      }

      const key =
        file.parseResult.kind === 'parsed'
          ? file.parseResult.canonicalKey
          : file.parseResult.localKey
      const contestId = file.parseResult.kind === 'parsed' ? file.parseResult.contestId : null
      const idx = file.parseResult.kind === 'parsed' ? file.parseResult.problemIndex : null

      const existing = problemsRepo.findByKey(key)
      if (existing) {
        skippedExistingCount += 1
        continue
      }

      const timestamp = now()
      const created = problemsRepo.upsertByKey({
        key,
        contestId,
        idx,
        groupRating: file.rating,
        status: chosenStatus,
        relPath: file.relativePath,
        solvedAt: chosenStatus === 'solved' ? timestamp : null,
        createdAt: timestamp
      })

      statusHistoryRepo.append({
        problemId: created.id,
        fromStatus: null,
        toStatus: chosenStatus,
        at: timestamp,
        reason: 'import'
      })

      importedCount += 1
      if (!isParsed) {
        unrecognisedCount += 1
      }
    }

    const metaTableExists = db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'meta';")
      .get()
    if (metaTableExists) {
      db.prepare(
        'UPDATE meta SET import_completed_at = COALESCE(import_completed_at, ?) WHERE id = 1;'
      ).run(now())
    }

    return {
      importedCount,
      skippedExistingCount,
      skippedConflictCount,
      unrecognisedCount
    }
  })
}

export interface AddTodoProblemInput {
  db: DatabaseSync
  problemsRepo: ProblemsRepository
  statusHistoryRepo: StatusHistoryRepository
  problemId: string
  groupRating: number
  now?: () => string
}

/**
 * Adds a problem by Codeforces ID + rating folder choice directly to `todo`
 * with `relPath = null` and zero filesystem writes.
 */
export function addTodoProblem(input: AddTodoProblemInput): ProblemListItem {
  const { db, problemsRepo, statusHistoryRepo, problemId, groupRating } = input
  const now = input.now ?? (() => new Date().toISOString())

  const parsed = parseCodeforcesId(problemId)
  if (!parsed) {
    throw new Error(
      `Invalid Codeforces problem ID "${problemId}". Use a format like 1367B or 1900C1.`
    )
  }

  if (!isValidRating(groupRating)) {
    throw new Error('Choose a valid rating folder between r_800 and r_3500 in steps of 100.')
  }

  return withTransaction(db, () => {
    const existing = problemsRepo.findByKey(parsed.canonicalKey)
    if (existing) {
      if (!isTrackedProblemRow(existing.groupRating, existing.relPath)) {
        const folderLabel = getIgnoredFolderLabel(existing.groupRating, existing.relPath)
        throw new Error(
          `${parsed.displayId} already exists from an ignored folder (${folderLabel}). Move its file into a valid rating folder (r_800 to r_3500) and accept it in Review to bring it back.`
        )
      }
      throw new Error(
        `Problem ${parsed.displayId} is already in your library (status: ${existing.status}).`
      )
    }

    const timestamp = now()
    const created = problemsRepo.upsertByKey({
      key: parsed.canonicalKey,
      contestId: parsed.contestId,
      idx: parsed.problemIndex,
      groupRating,
      status: 'todo',
      relPath: null,
      createdAt: timestamp
    })

    statusHistoryRepo.append({
      problemId: created.id,
      fromStatus: null,
      toStatus: 'todo',
      at: timestamp,
      reason: 'user'
    })

    return toProblemListItem(created, [])
  })
}
