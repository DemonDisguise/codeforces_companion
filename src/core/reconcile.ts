import type { FolderLocation, ScannedFile, WorkspaceScanResult } from './scanner'

export type ReconcileStatus = 'unreviewed' | 'todo' | 'attempted' | 'later' | 'solved'

export interface ReconcileDbProblem {
  id: number
  key: string
  contestId: number | null
  idx: string | null
  groupRating: number | null
  status: ReconcileStatus
  relPath: string | null
  solvedAt: string | null
}

export interface ReconcileMovedItem {
  itemId: string
  kind: 'moved_outside'
  problemId: number
  key: string
  displayId: string
  fromStatus: ReconcileStatus
  fromRelPath: string
  toRelPath: string
  diskLocation: FolderLocation
  diskRating: number
  suggestedStatus: ReconcileStatus
  requiresSolvedConfirmation: boolean
}

export interface ReconcileMissingItem {
  itemId: string
  kind: 'missing'
  problemId: number
  key: string
  displayId: string
  fromStatus: ReconcileStatus
  expectedRelPath: string
}

export interface ReconcileNewFileItem {
  itemId: string
  kind: 'new_file'
  key: string
  displayId: string
  contestId: number | null
  idx: string | null
  relPath: string
  filename: string
  diskLocation: FolderLocation
  diskRating: number
  isParsed: boolean
  suggestedStatus: ReconcileStatus
  allowedStatuses: readonly ReconcileStatus[]
}

export interface ReconcileFileCameBackItem {
  itemId: string
  kind: 'file_came_back'
  problemId: number
  key: string
  displayId: string
  existingStatus: ReconcileStatus
  relPath: string
  diskLocation: FolderLocation
  diskRating: number
}

export interface ReconcileConflictItem {
  itemId: string
  kind: 'conflict'
  key: string
  displayId: string
  problemId: number | null
  existingDbRelPath: string | null
  existingDbStatus: ReconcileStatus | null
  relPaths: string[]
  message: string
}

export type ReconcileItem =
  | ReconcileMovedItem
  | ReconcileMissingItem
  | ReconcileNewFileItem
  | ReconcileFileCameBackItem
  | ReconcileConflictItem

export interface ReconcileComputation {
  items: ReconcileItem[]
  movedCount: number
  missingCount: number
  newFileCount: number
  cameBackCount: number
  conflictCount: number
}

function normalizePathKey(relPath: string, caseInsensitive: boolean): string {
  const normalized = relPath.replace(/\\/g, '/')
  return caseInsensitive ? normalized.toLowerCase() : normalized
}

function getScannedKey(file: ScannedFile): string {
  return file.parseResult.kind === 'parsed'
    ? file.parseResult.canonicalKey
    : file.parseResult.localKey
}

function formatDisplayId(contestId: number | null, idx: string | null, key: string): string {
  if (contestId !== null && idx !== null) {
    return `${contestId}${idx}`
  }
  return key.startsWith('local:') ? key.slice('local:'.length) : key
}

function expectedLocationForStatus(status: ReconcileStatus): FolderLocation | null {
  if (status === 'todo' || status === 'attempted' || status === 'later') {
    return status
  }
  if (status === 'solved') {
    return 'root'
  }
  return null
}

function getAllowedNewFileStatuses(
  location: FolderLocation,
  isParsed: boolean
): readonly ReconcileStatus[] {
  if (!isParsed) {
    return ['unreviewed']
  }
  if (location === 'root') {
    return ['unreviewed', 'solved']
  }
  return [location, 'unreviewed']
}

/**
 * Pure filesystem-vs-database reconciliation diff.
 * Never mutates files or database rows.
 */
export function computeReconciliation(input: {
  scan: WorkspaceScanResult
  dbProblems: readonly ReconcileDbProblem[]
  caseInsensitive?: boolean
}): ReconcileComputation {
  const caseInsensitive = input.caseInsensitive ?? process.platform === 'win32'

  const scannedByRelPath = new Map<string, ScannedFile>()
  const scannedByKey = new Map<string, ScannedFile[]>()

  for (const file of input.scan.files) {
    scannedByRelPath.set(normalizePathKey(file.relativePath, caseInsensitive), file)
    const key = getScannedKey(file)
    const existing = scannedByKey.get(key)
    if (existing) {
      existing.push(file)
    } else {
      scannedByKey.set(key, [file])
    }
  }

  const dbByKey = new Map<string, ReconcileDbProblem>()
  for (const problem of input.dbProblems) {
    dbByKey.set(problem.key, problem)
  }

  const items: ReconcileItem[] = []
  const matchedDiskPaths = new Set<string>()
  const reportedConflictKeys = new Set<string>()

  for (const problem of input.dbProblems) {
    if (problem.relPath === null) {
      continue
    }

    const displayId = formatDisplayId(problem.contestId, problem.idx, problem.key)
    const normExpectedPath = normalizePathKey(problem.relPath, caseInsensitive)
    const fileAtExpected = scannedByRelPath.get(normExpectedPath)
    const diskFilesForKey = scannedByKey.get(problem.key) ?? []

    if (fileAtExpected) {
      matchedDiskPaths.add(normExpectedPath)

      if (diskFilesForKey.length > 1 && !reportedConflictKeys.has(problem.key)) {
        reportedConflictKeys.add(problem.key)
        items.push({
          itemId: `conflict:${problem.key}`,
          kind: 'conflict',
          key: problem.key,
          displayId,
          problemId: problem.id,
          existingDbRelPath: problem.relPath,
          existingDbStatus: problem.status,
          relPaths: diskFilesForKey.map((f) => f.relativePath),
          message: `Duplicate files found for ${displayId} (${diskFilesForKey.map((f) => f.relativePath).join(', ')}).`
        })
        continue
      }

      const expectedLoc = expectedLocationForStatus(problem.status)
      if (expectedLoc !== null && fileAtExpected.folderLocation !== expectedLoc) {
        const diskLoc = fileAtExpected.folderLocation
        const suggestedStatus: ReconcileStatus = diskLoc === 'root' ? 'solved' : diskLoc
        items.push({
          itemId: `moved:${problem.id}:${fileAtExpected.relativePath}`,
          kind: 'moved_outside',
          problemId: problem.id,
          key: problem.key,
          displayId,
          fromStatus: problem.status,
          fromRelPath: problem.relPath,
          toRelPath: fileAtExpected.relativePath,
          diskLocation: diskLoc,
          diskRating: fileAtExpected.rating,
          suggestedStatus,
          requiresSolvedConfirmation: diskLoc === 'root'
        })
      }
      continue
    }

    // Expected file path is not on disk: check if another file for this key exists on disk.
    if (diskFilesForKey.length > 1) {
      if (!reportedConflictKeys.has(problem.key)) {
        reportedConflictKeys.add(problem.key)
        for (const f of diskFilesForKey) {
          matchedDiskPaths.add(normalizePathKey(f.relativePath, caseInsensitive))
        }
        items.push({
          itemId: `conflict:${problem.key}`,
          kind: 'conflict',
          key: problem.key,
          displayId,
          problemId: problem.id,
          existingDbRelPath: problem.relPath,
          existingDbStatus: problem.status,
          relPaths: diskFilesForKey.map((f) => f.relativePath),
          message: `Multiple files on disk share key ${displayId} (${diskFilesForKey.map((f) => f.relativePath).join(', ')}).`
        })
      }
      continue
    }

    if (diskFilesForKey.length === 1) {
      const diskFile = diskFilesForKey[0]
      matchedDiskPaths.add(normalizePathKey(diskFile.relativePath, caseInsensitive))

      const diskLoc = diskFile.folderLocation
      const suggestedStatus: ReconcileStatus = diskLoc === 'root' ? 'solved' : diskLoc
      items.push({
        itemId: `moved:${problem.id}:${diskFile.relativePath}`,
        kind: 'moved_outside',
        problemId: problem.id,
        key: problem.key,
        displayId,
        fromStatus: problem.status,
        fromRelPath: problem.relPath,
        toRelPath: diskFile.relativePath,
        diskLocation: diskLoc,
        diskRating: diskFile.rating,
        suggestedStatus,
        requiresSolvedConfirmation: diskLoc === 'root'
      })
      continue
    }

    // Not found anywhere on disk.
    items.push({
      itemId: `missing:${problem.id}:${problem.relPath}`,
      kind: 'missing',
      problemId: problem.id,
      key: problem.key,
      displayId,
      fromStatus: problem.status,
      expectedRelPath: problem.relPath
    })
  }

  // Check for new untracked files or key-level conflicts in tracked folders.
  for (const file of input.scan.files) {
    const normPath = normalizePathKey(file.relativePath, caseInsensitive)
    if (matchedDiskPaths.has(normPath)) {
      continue
    }

    const key = getScannedKey(file)
    const isParsed = file.parseResult.kind === 'parsed'
    const contestId = file.parseResult.kind === 'parsed' ? file.parseResult.contestId : null
    const idx = file.parseResult.kind === 'parsed' ? file.parseResult.problemIndex : null
    const displayId = formatDisplayId(contestId, idx, key)

    const diskFilesForKey = scannedByKey.get(key) ?? [file]
    const existingDb = dbByKey.get(key)
    if (diskFilesForKey.length > 1) {
      if (!reportedConflictKeys.has(key)) {
        reportedConflictKeys.add(key)
        items.push({
          itemId: `conflict:${key}`,
          kind: 'conflict',
          key,
          displayId,
          problemId: existingDb?.id ?? null,
          existingDbRelPath: existingDb?.relPath ?? null,
          existingDbStatus: existingDb?.status ?? null,
          relPaths: diskFilesForKey.map((f) => f.relativePath),
          message: `Duplicate files found for ${displayId} (${diskFilesForKey.map((f) => f.relativePath).join(', ')}).`
        })
      }
      continue
    }

    if (existingDb) {
      if (existingDb.relPath === null) {
        items.push({
          itemId: `came_back:${existingDb.id}:${file.relativePath}`,
          kind: 'file_came_back',
          problemId: existingDb.id,
          key,
          displayId,
          existingStatus: existingDb.status,
          relPath: file.relativePath,
          diskLocation: file.folderLocation,
          diskRating: file.rating
        })
      } else if (!reportedConflictKeys.has(key)) {
        reportedConflictKeys.add(key)
        items.push({
          itemId: `conflict:${key}:${file.relativePath}`,
          kind: 'conflict',
          key,
          displayId,
          problemId: existingDb.id,
          existingDbRelPath: existingDb.relPath,
          existingDbStatus: existingDb.status,
          relPaths: [file.relativePath],
          message: `Conflict for ${displayId}: ${file.relativePath} conflicts with existing tracked file ${existingDb.relPath}.`
        })
      }
      continue
    }

    const suggestedStatus: ReconcileStatus =
      isParsed &&
      (file.folderLocation === 'todo' ||
        file.folderLocation === 'attempted' ||
        file.folderLocation === 'later')
        ? file.folderLocation
        : 'unreviewed'

    items.push({
      itemId: `new:${file.relativePath}`,
      kind: 'new_file',
      key,
      displayId,
      contestId,
      idx,
      relPath: file.relativePath,
      filename: file.filename,
      diskLocation: file.folderLocation,
      diskRating: file.rating,
      isParsed,
      suggestedStatus,
      allowedStatuses: getAllowedNewFileStatuses(file.folderLocation, isParsed)
    })
  }

  let movedCount = 0
  let missingCount = 0
  let newFileCount = 0
  let cameBackCount = 0
  let conflictCount = 0

  for (const item of items) {
    if (item.kind === 'moved_outside') movedCount += 1
    else if (item.kind === 'missing') missingCount += 1
    else if (item.kind === 'new_file') newFileCount += 1
    else if (item.kind === 'file_came_back') cameBackCount += 1
    else if (item.kind === 'conflict') conflictCount += 1
  }

  return {
    items,
    movedCount,
    missingCount,
    newFileCount,
    cameBackCount,
    conflictCount
  }
}
