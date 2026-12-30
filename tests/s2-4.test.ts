import { mkdtemp, mkdir, readFile, rename, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type {
  ReconcileFileCameBackItem,
  ReconcileMovedItem,
  ReconcileNewFileItem
} from '../src/core'
import {
  getCommonAllowedImportStatuses,
  type ImportReviewRow
} from '../src/renderer/src/features/onboarding/reviewModel'
import {
  acceptReconcileItem,
  applyProblemStatusChange,
  commitWorkspaceImport,
  detectWorkspaceReconciliation,
  initializeDatabase,
  previewProblemStatusChange,
  previewRevertReconcileItem,
  revertReconcileItem
} from '../src/database'
import { scanWorkspace } from '../src/core'
import { ReconcileManager } from '../src/main/reconcileManager'
import { WORKSPACE_PATH_SETTING_KEY } from '../src/main/settings'

const tempDirs: string[] = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

async function snapshotTree(root: string): Promise<Map<string, { size: number; mtimeMs: number }>> {
  const { readdir } = await import('node:fs/promises')
  const result = new Map<string, { size: number; mtimeMs: number }>()

  async function walk(dir: string, relPrefix: string): Promise<void> {
    const entries = await readdir(dir, { withFileTypes: true })
    for (const entry of entries) {
      const full = join(dir, entry.name)
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        await walk(full, rel)
      } else if (entry.isFile()) {
        const s = await stat(full)
        result.set(rel, { size: s.size, mtimeMs: s.mtimeMs })
      }
    }
  }

  await walk(root, '')
  return result
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

describe('S2.4 reconciliation, Review actions, and key-level duplicate protection', () => {
  it('detects moved outside, missing, and new untracked files without modifying the workspace', async () => {
    const base = await makeTempDir('cf-s24-detect-')
    const workspace = join(base, 'ws')
    const dbPath = join(base, 'companion.db')

    await mkdir(join(workspace, 'r_1200', 'todo'), { recursive: true })
    await mkdir(join(workspace, 'r_1200', 'attempted'), { recursive: true })
    await writeFile(join(workspace, 'r_1200', 'todo', '1367B.py'), '# 1367B\n', 'utf8')
    await writeFile(join(workspace, 'r_1200', 'todo', '1367C.py'), '# 1367C\n', 'utf8')
    await writeFile(join(workspace, 'r_1200', 'attempted', '1367D.py'), '# 1367D\n', 'utf8')

    const dbCtx = await initializeDatabase(dbPath)
    try {
      const initialScan = await scanWorkspace(workspace)
      commitWorkspaceImport({
        db: dbCtx.db,
        problemsRepo: dbCtx.problems,
        statusHistoryRepo: dbCtx.statusHistory,
        scan: initialScan,
        decisions: {
          'r_1200/todo/1367B.py': 'todo',
          'r_1200/todo/1367C.py': 'todo',
          'r_1200/attempted/1367D.py': 'attempted'
        }
      })

      // Simulate external filesystem changes:
      // 1) Move 1367B.py from todo/ to attempted/
      await rename(
        join(workspace, 'r_1200', 'todo', '1367B.py'),
        join(workspace, 'r_1200', 'attempted', '1367B.py')
      )
      // 2) Move 1367C.py from todo/ to rating root (requires explicit Solved? confirmation)
      await rename(
        join(workspace, 'r_1200', 'todo', '1367C.py'),
        join(workspace, 'r_1200', '1367C.py')
      )
      // 3) Delete 1367D.py (missing)
      await unlink(join(workspace, 'r_1200', 'attempted', '1367D.py'))
      // 4) Add new untracked file 1367E.py in attempted/
      await writeFile(join(workspace, 'r_1200', 'attempted', '1367E.py'), '# 1367E\n', 'utf8')

      const before = await snapshotTree(workspace)
      const detected = await detectWorkspaceReconciliation({
        db: dbCtx.db,
        problemsRepo: dbCtx.problems,
        statusHistoryRepo: dbCtx.statusHistory,
        operationJournalRepo: dbCtx.operationJournal,
        workspacePath: workspace
      })
      const after = await snapshotTree(workspace)

      // Detection alone must never modify files or mtimes.
      expect(after).toEqual(before)

      expect(detected.computation.movedCount).toBe(2)
      expect(detected.computation.missingCount).toBe(1)
      expect(detected.computation.newFileCount).toBe(1)
      expect(detected.computation.conflictCount).toBe(0)

      const movedB = detected.computation.items.find(
        (i): i is ReconcileMovedItem => i.kind === 'moved_outside' && i.displayId === '1367B'
      )
      expect(movedB).toBeDefined()
      expect(movedB?.suggestedStatus).toBe('attempted')
      expect(movedB?.requiresSolvedConfirmation).toBe(false)

      const movedC = detected.computation.items.find(
        (i): i is ReconcileMovedItem => i.kind === 'moved_outside' && i.displayId === '1367C'
      )
      expect(movedC).toBeDefined()
      expect(movedC?.suggestedStatus).toBe('solved')
      expect(movedC?.requiresSolvedConfirmation).toBe(true)

      const missingD = detected.computation.items.find(
        (i) => i.kind === 'missing' && i.displayId === '1367D'
      )
      expect(missingD).toBeDefined()

      const newE = detected.computation.items.find(
        (i): i is ReconcileNewFileItem => i.kind === 'new_file' && i.displayId === '1367E'
      )
      expect(newE).toBeDefined()
      expect(newE?.suggestedStatus).toBe('attempted')
    } finally {
      dbCtx.close()
    }
  })

  it('handles Accept (including explicit Solved? confirmation and reconcile history), Revert, and Ignore', async () => {
    const base = await makeTempDir('cf-s24-actions-')
    const workspace = join(base, 'ws')
    const dbPath = join(base, 'companion.db')

    await mkdir(join(workspace, 'r_1200', 'todo'), { recursive: true })
    await mkdir(join(workspace, 'r_1200', 'attempted'), { recursive: true })
    await writeFile(join(workspace, 'r_1200', 'todo', '100A.py'), '# 100A\n', 'utf8')
    await writeFile(join(workspace, 'r_1200', 'todo', '100B.py'), '# 100B\n', 'utf8')
    await writeFile(join(workspace, 'r_1200', 'todo', '100C.py'), '# 100C\n', 'utf8')

    const dbCtx = await initializeDatabase(dbPath)
    try {
      const scan = await scanWorkspace(workspace)
      commitWorkspaceImport({
        db: dbCtx.db,
        problemsRepo: dbCtx.problems,
        statusHistoryRepo: dbCtx.statusHistory,
        scan,
        decisions: {
          'r_1200/todo/100A.py': 'todo',
          'r_1200/todo/100B.py': 'todo',
          'r_1200/todo/100C.py': 'todo'
        }
      })

      // Move 100A to root, move 100B to attempted, add 100D to attempted
      await rename(
        join(workspace, 'r_1200', 'todo', '100A.py'),
        join(workspace, 'r_1200', '100A.py')
      )
      await rename(
        join(workspace, 'r_1200', 'todo', '100B.py'),
        join(workspace, 'r_1200', 'attempted', '100B.py')
      )
      await writeFile(join(workspace, 'r_1200', 'attempted', '100D.py'), '# 100D\n', 'utf8')

      const deps = {
        db: dbCtx.db,
        problemsRepo: dbCtx.problems,
        statusHistoryRepo: dbCtx.statusHistory,
        operationJournalRepo: dbCtx.operationJournal,
        workspacePath: workspace
      }

      const detected = await detectWorkspaceReconciliation(deps)
      const itemA = detected.computation.items.find(
        (i): i is ReconcileMovedItem => i.kind === 'moved_outside' && i.displayId === '100A'
      )!
      const itemB = detected.computation.items.find(
        (i): i is ReconcileMovedItem => i.kind === 'moved_outside' && i.displayId === '100B'
      )!
      const itemD = detected.computation.items.find(
        (i): i is ReconcileNewFileItem => i.kind === 'new_file' && i.displayId === '100D'
      )!

      // 1) Rating root file cannot be accepted as Solved without explicit confirmSolved
      const unconfirmedA = await acceptReconcileItem(deps, {
        item: itemA,
        targetStatus: 'solved',
        confirmSolved: false
      })
      expect(unconfirmedA.ok).toBe(false)

      const confirmedA = await acceptReconcileItem(deps, {
        item: itemA,
        targetStatus: 'solved',
        confirmSolved: true
      })
      expect(confirmedA.ok).toBe(true)
      const problemA = dbCtx.problems.findByKey('100:A')!
      expect(problemA.status).toBe('solved')
      expect(problemA.relPath).toBe('r_1200/100A.py')
      const historyA = dbCtx.statusHistory.listByProblem(problemA.id)
      expect(historyA[historyA.length - 1]?.reason).toBe('reconcile')

      // 2) Revert 100B back to r_1200/todo/100B.py
      const previewB = await previewRevertReconcileItem(deps, itemB)
      expect(previewB.ok).toBe(true)
      expect(previewB.sourceRelPath).toBe('r_1200/attempted/100B.py')
      expect(previewB.destinationRelPath).toBe('r_1200/todo/100B.py')

      const revertB = await revertReconcileItem(deps, itemB)
      expect(revertB.ok).toBe(true)
      expect(await readFile(join(workspace, 'r_1200', 'todo', '100B.py'), 'utf8')).toBe('# 100B\n')
      expect(dbCtx.problems.findByKey('100:B')?.relPath).toBe('r_1200/todo/100B.py')

      // 3) Accept new file 100D as attempted
      const acceptD = await acceptReconcileItem(deps, { item: itemD, targetStatus: 'attempted' })
      expect(acceptD.ok).toBe(true)
      const problemD = dbCtx.problems.findByKey('100:D')!
      expect(problemD.status).toBe('attempted')
      expect(dbCtx.statusHistory.listByProblem(problemD.id)[0]?.reason).toBe('reconcile')

      // 4) Ignore for now via ReconcileManager
      dbCtx.settings.set(WORKSPACE_PATH_SETTING_KEY, workspace)
      await unlink(join(workspace, 'r_1200', 'todo', '100C.py'))
      const manager = new ReconcileManager(dbCtx, 30_000)
      const run1 = await manager.run({ clearIgnored: true })
      expect(run1?.state.missingCount).toBe(1)
      const missingCId = run1!.state.items[0].itemId
      const afterIgnore = manager.ignoreItem(missingCId)
      expect(afterIgnore.totalCount).toBe(0)

      // Throttled focus check returns null within 30s
      expect(await manager.runIfDue()).toBeNull()

      // Manual rescan with clearIgnored restores ignored item
      const run2 = await manager.run({ clearIgnored: true })
      expect(run2?.state.missingCount).toBe(1)
    } finally {
      dbCtx.close()
    }
  })

  it('enforces key-level duplicate protection across filenames, rating folders, and database records', async () => {
    const base = await makeTempDir('cf-s24-dups-')
    const workspace = join(base, 'ws')
    const dbPath = join(base, 'companion.db')

    await mkdir(join(workspace, 'r_1200', 'todo'), { recursive: true })
    await mkdir(join(workspace, 'r_1200', 'attempted'), { recursive: true })
    await mkdir(join(workspace, 'r_800'), { recursive: true })
    await writeFile(join(workspace, 'r_1200', 'todo', '1367B.py'), '# primary\n', 'utf8')

    const dbCtx = await initializeDatabase(dbPath)
    try {
      const scan = await scanWorkspace(workspace)
      commitWorkspaceImport({
        db: dbCtx.db,
        problemsRepo: dbCtx.problems,
        statusHistoryRepo: dbCtx.statusHistory,
        scan,
        decisions: { 'r_1200/todo/1367B.py': 'todo' }
      })

      const problemB = dbCtx.problems.findByKey('1367:B')!
      const classifyDeps = {
        db: dbCtx.db,
        problemsRepo: dbCtx.problems,
        statusHistoryRepo: dbCtx.statusHistory,
        operationJournalRepo: dbCtx.operationJournal,
        workspacePath: workspace
      }

      // Case 1: Same key, different filename in destination folder
      const altDestFile = join(workspace, 'r_1200', 'attempted', '1367B_v2.py')
      await writeFile(altDestFile, '# alt\n', 'utf8')

      const preview1 = await previewProblemStatusChange(classifyDeps, {
        problemId: problemB.id,
        toStatus: 'attempted'
      })
      expect(preview1.ok).toBe(false)
      expect(preview1.collision).toBe(true)
      expect(preview1.collidingPath).toBe(altDestFile)

      const apply1 = await applyProblemStatusChange(classifyDeps, {
        problemId: problemB.id,
        toStatus: 'attempted'
      })
      expect(apply1.ok).toBe(false)
      expect(apply1.collision).toBe(true)
      expect(dbCtx.problems.findByKey('1367:B')?.relPath).toBe('r_1200/todo/1367B.py')

      // Case 3 (part A): During reconciliation, altDestFile must be reported as conflict, not new_file
      const rec1 = await detectWorkspaceReconciliation(classifyDeps)
      expect(rec1.computation.newFileCount).toBe(0)
      expect(rec1.computation.conflictCount).toBe(1)

      await unlink(altDestFile)

      // Case 2: Same key in another rating folder
      const otherRatingFile = join(workspace, 'r_800', '1367B_old.py')
      await writeFile(otherRatingFile, '# other rating\n', 'utf8')

      const preview2 = await previewProblemStatusChange(classifyDeps, {
        problemId: problemB.id,
        toStatus: 'attempted'
      })
      expect(preview2.ok).toBe(false)
      expect(preview2.collision).toBe(true)
      expect(preview2.collidingPath).toBe(otherRatingFile)

      const apply2 = await applyProblemStatusChange(classifyDeps, {
        problemId: problemB.id,
        toStatus: 'attempted'
      })
      expect(apply2.ok).toBe(false)
      expect(apply2.collision).toBe(true)

      await unlink(otherRatingFile)

      // Case 3 (part B): Same key already in DB pointing to a DIFFERENT existing file
      await writeFile(
        join(workspace, 'r_1200', 'attempted', '1900C1.py'),
        '# 1900C1 primary\n',
        'utf8'
      )
      await writeFile(join(workspace, 'r_800', '1900C1_copy.py'), '# 1900C1 copy\n', 'utf8')
      dbCtx.problems.upsertByKey({
        key: '1900:C1',
        contestId: 1900,
        idx: 'C1',
        groupRating: 1200,
        status: 'attempted',
        relPath: 'r_1200/attempted/1900C1.py'
      })

      const rec3 = await detectWorkspaceReconciliation(classifyDeps)
      const conflict1900 = rec3.computation.items.find(
        (i) => i.kind === 'conflict' && i.key === '1900:C1'
      )
      expect(conflict1900).toBeDefined()
      if (conflict1900?.kind === 'conflict') {
        expect(conflict1900.existingDbRelPath).toBe('r_1200/attempted/1900C1.py')
      }
      expect(rec3.computation.newFileCount).toBe(0)
    } finally {
      dbCtx.close()
    }
  })

  it('treats a returning file for a DB record with rel_path = null as file_came_back and links it cleanly', async () => {
    const base = await makeTempDir('cf-s24-came-back-')
    const workspace = join(base, 'ws')
    const dbPath = join(base, 'companion.db')

    await mkdir(join(workspace, 'r_1200', 'attempted'), { recursive: true })
    await writeFile(join(workspace, 'r_1200', 'attempted', '1500A.py'), '# 1500A\n', 'utf8')

    const dbCtx = await initializeDatabase(dbPath)
    try {
      const scan = await scanWorkspace(workspace)
      commitWorkspaceImport({
        db: dbCtx.db,
        problemsRepo: dbCtx.problems,
        statusHistoryRepo: dbCtx.statusHistory,
        scan,
        decisions: { 'r_1200/attempted/1500A.py': 'attempted' }
      })

      const deps = {
        db: dbCtx.db,
        problemsRepo: dbCtx.problems,
        statusHistoryRepo: dbCtx.statusHistory,
        operationJournalRepo: dbCtx.operationJournal,
        workspacePath: workspace
      }

      // Remove file and accept missing -> rel_path becomes null, status remains 'attempted'
      await unlink(join(workspace, 'r_1200', 'attempted', '1500A.py'))
      const missingDetect = await detectWorkspaceReconciliation(deps)
      expect(missingDetect.computation.missingCount).toBe(1)
      const acceptMissing = await acceptReconcileItem(deps, {
        item: missingDetect.computation.items[0]
      })
      expect(acceptMissing.ok).toBe(true)
      expect(dbCtx.problems.findByKey('1500:A')?.relPath).toBeNull()

      // Recreate file on disk -> detected as 'file_came_back', NOT conflict
      await writeFile(join(workspace, 'r_1200', 'attempted', '1500A.py'), '# returned\n', 'utf8')
      const cameBackDetect = await detectWorkspaceReconciliation(deps)
      expect(cameBackDetect.computation.conflictCount).toBe(0)
      expect(cameBackDetect.computation.cameBackCount).toBe(1)

      const cameBackItem = cameBackDetect.computation.items[0] as ReconcileFileCameBackItem
      expect(cameBackItem.kind).toBe('file_came_back')
      expect(cameBackItem.existingStatus).toBe('attempted')

      // Accept 'Link file to existing record' -> keeps status, sets relPath, logs 'reconcile'
      const linked = await acceptReconcileItem(deps, { item: cameBackItem })
      expect(linked.ok).toBe(true)

      const record = dbCtx.problems.findByKey('1500:A')!
      expect(record.status).toBe('attempted')
      expect(record.relPath).toBe('r_1200/attempted/1500A.py')
      const history = dbCtx.statusHistory.listByProblem(record.id)
      expect(history[history.length - 1]?.reason).toBe('reconcile')
      expect(history[history.length - 1]?.toStatus).toBe('attempted')
    } finally {
      dbCtx.close()
    }
  })

  it('computes common allowed import statuses across selected rows and excludes conflicts', () => {
    const makeRow = (overrides: Partial<ImportReviewRow>): ImportReviewRow => ({
      relativePath: 'r_800/1A.py',
      filename: '1A.py',
      contestId: 1,
      problemIndex: 'A',
      detectedId: '1A',
      rating: 800,
      ratingFolderName: 'r_800',
      currentFolder: 'r_800',
      suggestedStatus: 'unreviewed',
      allowedStatuses: ['solved', 'unreviewed'],
      isConflict: false,
      isParsed: true,
      confidenceLabel: 'Unknown',
      reason: 'At rating root',
      ...overrides
    })

    const rootRow = makeRow({
      relativePath: 'r_800/1A.py',
      allowedStatuses: ['solved', 'unreviewed']
    })
    const todoRow = makeRow({
      relativePath: 'r_800/todo/2B.py',
      currentFolder: 'r_800/todo',
      suggestedStatus: 'todo',
      allowedStatuses: ['todo', 'unreviewed']
    })
    const unrecognisedRow = makeRow({
      relativePath: 'r_800/notes.py',
      isParsed: false,
      allowedStatuses: ['unreviewed']
    })
    const conflictRow = makeRow({
      relativePath: 'r_800/3C.py',
      isConflict: true,
      allowedStatuses: ['unreviewed']
    })

    expect(getCommonAllowedImportStatuses([rootRow])).toEqual(['solved', 'unreviewed'])
    expect(getCommonAllowedImportStatuses([todoRow])).toEqual(['todo', 'unreviewed'])
    expect(getCommonAllowedImportStatuses([rootRow, todoRow])).toEqual(['unreviewed'])
    expect(getCommonAllowedImportStatuses([rootRow, unrecognisedRow])).toEqual(['unreviewed'])
    expect(getCommonAllowedImportStatuses([conflictRow])).toEqual([])
    expect(getCommonAllowedImportStatuses([rootRow, conflictRow])).toEqual(['solved', 'unreviewed'])
  })
})
