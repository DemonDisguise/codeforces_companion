import type { ScannedFile, WorkspaceScanResult } from '../../../../shared/browserSafe'
import { getAllowedImportStatuses, type ProblemStatus } from '../../../../shared/ipc'

export type ReviewStatus = ProblemStatus

export const REVIEW_STATUS_OPTIONS: readonly { value: ReviewStatus; label: string }[] = [
  { value: 'solved', label: 'Solved' },
  { value: 'attempted', label: 'Attempted' },
  { value: 'later', label: 'Later' },
  { value: 'todo', label: 'Todo' },
  { value: 'unreviewed', label: 'Unreviewed' }
]

export interface ImportReviewRow {
  relativePath: string
  filename: string
  contestId: number | null
  problemIndex: string | null
  detectedId: string
  rating: number
  ratingFolderName: string
  currentFolder: string
  suggestedStatus: ReviewStatus
  allowedStatuses: readonly ReviewStatus[]
  isConflict: boolean
  isParsed: boolean
  confidenceLabel: 'High' | 'Low' | 'Unknown'
  reason: string
}

export interface RatingReviewGroup {
  rating: number
  folderNames: string[]
  rows: ImportReviewRow[]
}

function buildConflictPathSet(scan: WorkspaceScanResult): Set<string> {
  const paths = new Set<string>()
  for (const conflict of scan.conflicts) {
    for (const file of conflict.files) {
      paths.add(file.relativePath)
    }
  }
  return paths
}

function toReviewRow(file: ScannedFile, conflictPaths: Set<string>): ImportReviewRow {
  const isConflict = conflictPaths.has(file.relativePath)
  const isParsed = file.parseResult.kind === 'parsed'
  const contestId = file.parseResult.kind === 'parsed' ? file.parseResult.contestId : null
  const problemIndex = file.parseResult.kind === 'parsed' ? file.parseResult.problemIndex : null
  const detectedId =
    contestId !== null && problemIndex !== null ? `${contestId}${problemIndex}` : 'Unrecognised'
  const currentFolder =
    file.folderLocation === 'root'
      ? file.ratingFolderName
      : `${file.ratingFolderName}/${file.folderLocation}`

  let suggestedStatus: ReviewStatus = 'unreviewed'
  let confidenceLabel: 'High' | 'Low' | 'Unknown' = 'Unknown'
  let reason = 'Unrecognised filename'

  if (isConflict) {
    suggestedStatus = 'unreviewed'
    confidenceLabel = 'Low'
    reason = 'Duplicate problem ID conflict'
  } else if (!isParsed) {
    suggestedStatus = 'unreviewed'
    confidenceLabel = 'Unknown'
    reason = 'Unrecognised filename'
  } else if (file.folderLocation === 'root') {
    suggestedStatus = 'solved'
    confidenceLabel = 'High'
    reason = 'At rating root (Solved)'
  } else if (
    file.folderLocation === 'todo' ||
    file.folderLocation === 'attempted' ||
    file.folderLocation === 'later'
  ) {
    suggestedStatus = file.folderLocation
    confidenceLabel = 'High'
    reason = `Based on ${file.folderLocation}/ folder`
  }

  const allowedStatuses = getAllowedImportStatuses(file.folderLocation, isParsed, isConflict)

  return {
    relativePath: file.relativePath,
    filename: file.filename,
    contestId,
    problemIndex,
    detectedId,
    rating: file.rating,
    ratingFolderName: file.ratingFolderName,
    currentFolder,
    suggestedStatus,
    allowedStatuses,
    isConflict,
    isParsed,
    confidenceLabel,
    reason
  }
}

function compareReviewRows(a: ImportReviewRow, b: ImportReviewRow): number {
  if (a.contestId !== null && b.contestId !== null) {
    if (a.contestId !== b.contestId) {
      return a.contestId - b.contestId
    }
    const idxCmp = (a.problemIndex ?? '').localeCompare(b.problemIndex ?? '', undefined, {
      numeric: true,
      sensitivity: 'base'
    })
    if (idxCmp !== 0) {
      return idxCmp
    }
  } else if (a.contestId !== null) {
    return -1
  } else if (b.contestId !== null) {
    return 1
  }
  return a.relativePath.localeCompare(b.relativePath)
}

export function buildReviewGroups(scan: WorkspaceScanResult): RatingReviewGroup[] {
  const conflictPaths = buildConflictPathSet(scan)
  const byRating = new Map<number, { folderNames: Set<string>; rows: ImportReviewRow[] }>()

  for (const folder of scan.ratingFolders) {
    const existing = byRating.get(folder.rating)
    if (existing) {
      existing.folderNames.add(folder.name)
    } else {
      byRating.set(folder.rating, { folderNames: new Set([folder.name]), rows: [] })
    }
  }

  for (const file of scan.files) {
    const row = toReviewRow(file, conflictPaths)
    const existing = byRating.get(row.rating)
    if (existing) {
      existing.folderNames.add(row.ratingFolderName)
      existing.rows.push(row)
    } else {
      byRating.set(row.rating, {
        folderNames: new Set([row.ratingFolderName]),
        rows: [row]
      })
    }
  }

  return Array.from(byRating.entries())
    .sort(([a], [b]) => a - b)
    .filter(([, group]) => group.rows.length > 0)
    .map(([rating, group]) => ({
      rating,
      folderNames: Array.from(group.folderNames).sort(),
      rows: group.rows.sort(compareReviewRows)
    }))
}

export function createInitialDecisions(groups: RatingReviewGroup[]): Record<string, ReviewStatus> {
  const decisions: Record<string, ReviewStatus> = {}
  for (const group of groups) {
    for (const row of group.rows) {
      decisions[row.relativePath] = row.suggestedStatus
    }
  }
  return decisions
}

export interface ImportPlanSummary {
  importableCount: number
  conflictKeyCount: number
  conflictFileCount: number
  unrecognisedCount: number
  byStatus: Record<ReviewStatus, number>
}

export function summarizeImportPlan(
  groups: RatingReviewGroup[],
  scan: WorkspaceScanResult | null,
  decisions: Record<string, ReviewStatus>
): ImportPlanSummary {
  const byStatus: Record<ReviewStatus, number> = {
    solved: 0,
    attempted: 0,
    later: 0,
    todo: 0,
    unreviewed: 0
  }
  let importableCount = 0
  let unrecognisedCount = 0

  for (const group of groups) {
    for (const row of group.rows) {
      if (row.isConflict) {
        continue
      }
      importableCount += 1
      if (!row.isParsed) {
        unrecognisedCount += 1
      }
      const status = decisions[row.relativePath] ?? row.suggestedStatus
      byStatus[status] += 1
    }
  }

  const conflictKeyCount = scan?.conflicts.length ?? 0
  const conflictFileCount =
    scan?.conflicts.reduce((sum, conflict) => sum + conflict.files.length, 0) ?? 0

  return {
    importableCount,
    conflictKeyCount,
    conflictFileCount,
    unrecognisedCount,
    byStatus
  }
}

/**
 * Returns the statuses valid for ALL given non-conflict rows, preserving
 * REVIEW_STATUS_OPTIONS order. Returns `[]` if there are no selectable rows.
 */
export function getCommonAllowedImportStatuses(rows: readonly ImportReviewRow[]): ReviewStatus[] {
  const selectable = rows.filter((r) => !r.isConflict)
  if (selectable.length === 0) {
    return []
  }
  return REVIEW_STATUS_OPTIONS.map((opt) => opt.value).filter((status) =>
    selectable.every((row) => row.allowedStatuses.includes(status))
  )
}
