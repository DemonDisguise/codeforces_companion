import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { ReconcileItem, ReconcileNewFileItem } from '../src/core'
import { scanWorkspace } from '../src/core'
import { commitWorkspaceImport } from '../src/database'
import { WorkspaceDbManager } from '../src/main/workspaceDbManager'
import {
  buildReviewGroups,
  createInitialDecisions,
  getCommonAllowedImportStatuses
} from '../src/renderer/src/features/onboarding/reviewModel'
import {
  getDefaultNewFileStatus,
  getReviewBadgeCount,
  groupReconcileItems
} from '../src/renderer/src/pages/reviewGrouping'

const tempDirs: string[] = []
const managers: WorkspaceDbManager[] = []

async function createTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function makeNewFileItem(
  index: number,
  diskLocation: 'root' | 'todo' | 'attempted' | 'later' = 'root',
  ratingFolder = 'r_800',
  isParsed = true
): ReconcileNewFileItem {
  const relPath =
    diskLocation === 'root'
      ? `${ratingFolder}/${1000 + index}A.py`
      : `${ratingFolder}/${diskLocation}/${1000 + index}A.py`
  return {
    kind: 'new_file',
    itemId: `new:${relPath}`,
    key: `${1000 + index}:A`,
    contestId: 1000 + index,
    idx: 'A',
    displayId: `${1000 + index}A`,
    filename: `${1000 + index}A.py`,
    relPath,
    diskRating: 800,
    diskLocation,
    isParsed,
    suggestedStatus: diskLocation === 'root' ? 'unreviewed' : diskLocation,
    allowedStatuses:
      diskLocation === 'root' ? ['solved', 'unreviewed'] : [diskLocation, 'unreviewed']
  }
}

afterEach(async () => {
  while (managers.length > 0) {
    managers.pop()?.close()
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      await rm(dir, { recursive: true, force: true })
    }
  }
})

describe('UI fix: empty-DB import routing & Review New-file grouping', () => {
  it('routes empty workspace DB to initial import with zero reconciliation items', async () => {
    const root = await createTempDir('cf-empty-db-import-')
    const userData = path.join(root, 'userData')
    const workspace = path.join(root, 'ws')
    await mkdir(userData, { recursive: true })
    await mkdir(path.join(workspace, 'r_800', 'todo'), { recursive: true })
    for (let i = 1; i <= 12; i += 1) {
      await writeFile(path.join(workspace, 'r_800', `${100 + i}A.py`), '', 'utf8')
    }

    const manager = new WorkspaceDbManager(userData)
    managers.push(manager)
    const active = await manager.activateWorkspace(workspace)

    const state = active.reconcileManager.getState()
    expect(state.needsInitialImport).toBe(true)
    expect(state.totalCount).toBe(0)
    expect(state.items).toEqual([])
    expect(getReviewBadgeCount(state)).toBe(0)
  })

  it('groups New file items only when count > 10 and counts groups + single items for badge', () => {
    const tenNew = Array.from({ length: 10 }, (_, i) => makeNewFileItem(i, 'root'))
    const ungrouped = groupReconcileItems(tenNew)
    expect(ungrouped.grouped).toBe(false)
    expect(ungrouped.newFileGroups).toHaveLength(0)
    expect(ungrouped.singleItems).toHaveLength(10)

    const twelveRoot = Array.from({ length: 12 }, (_, i) => makeNewFileItem(i, 'root'))
    const movedItem: ReconcileItem = {
      kind: 'moved_outside',
      itemId: 'moved:1',
      problemId: 1,
      key: '4:A',
      displayId: '4A',
      fromStatus: 'todo',
      fromRelPath: 'r_800/todo/4A.py',
      toRelPath: 'r_800/4A.py',
      diskRating: 800,
      diskLocation: 'root',
      suggestedStatus: 'solved',
      requiresSolvedConfirmation: true
    }

    const grouped = groupReconcileItems([...twelveRoot, movedItem])
    expect(grouped.grouped).toBe(true)
    expect(grouped.newFileGroups).toHaveLength(1)
    expect(grouped.newFileGroups[0]?.label).toBe('r_800 root - 12 files - Solved')
    expect(grouped.newFileGroups[0]?.defaultStatus).toBe('solved')
    expect(grouped.singleItems).toEqual([movedItem])

    const badgeCount = getReviewBadgeCount({
      items: [...twelveRoot, movedItem],
      movedCount: 1,
      missingCount: 0,
      newFileCount: 12,
      cameBackCount: 0,
      conflictCount: 0,
      totalCount: 13,
      needsInitialImport: false,
      looksEmptyWarning: false,
      lastCheckedAt: null
    })
    expect(badgeCount).toBe(2)
  })

  it('Accept all inserts records with prefilled statuses and Ignore all hides the group', async () => {
    const root = await createTempDir('cf-batch-reconcile-')
    const userData = path.join(root, 'userData')
    const workspace = path.join(root, 'ws')
    await mkdir(userData, { recursive: true })
    await mkdir(path.join(workspace, 'r_800', 'todo'), { recursive: true })
    await mkdir(path.join(workspace, 'r_800', 'attempted'), { recursive: true })
    await mkdir(path.join(workspace, 'r_800', 'later'), { recursive: true })
    await writeFile(path.join(workspace, 'r_800', '4A.py'), '', 'utf8')

    const manager = new WorkspaceDbManager(userData)
    managers.push(manager)
    const active = await manager.activateWorkspace(workspace)

    // Seed initial problem so DB is non-empty and reconciliation runs
    const scan1 = await scanWorkspace(workspace)
    commitWorkspaceImport({
      db: active.dbContext.db,
      problemsRepo: active.dbContext.problems,
      statusHistoryRepo: active.dbContext.statusHistory,
      scan: scan1,
      decisions: { 'r_800/4A.py': 'solved' }
    })

    // Add 12 new files across root, todo, attempted, later
    for (let i = 1; i <= 9; i += 1) {
      await writeFile(path.join(workspace, 'r_800', `${100 + i}A.py`), '', 'utf8')
    }
    await writeFile(path.join(workspace, 'r_800', 'todo', '201A.py'), '', 'utf8')
    await writeFile(path.join(workspace, 'r_800', 'attempted', '202A.py'), '', 'utf8')
    await writeFile(path.join(workspace, 'r_800', 'later', '203A.py'), '', 'utf8')

    const runRes = await active.reconcileManager.run({ clearIgnored: true })
    expect(runRes?.state.needsInitialImport).toBe(false)
    expect(runRes?.state.newFileCount).toBe(12)

    const grouped = groupReconcileItems(runRes?.state.items ?? [])
    expect(grouped.grouped).toBe(true)
    expect(grouped.newFileGroups.map((g) => g.defaultStatus).sort()).toEqual([
      'attempted',
      'later',
      'solved',
      'todo'
    ])

    // Ignore the todo group
    const todoGroup = grouped.newFileGroups.find((g) => g.defaultStatus === 'todo')!
    const afterIgnore = active.reconcileManager.ignoreBatch(todoGroup.items.map((i) => i.itemId))
    expect(afterIgnore.newFileCount).toBe(11)

    // Accept all in the root (Solved) group
    const rootGroup = grouped.newFileGroups.find((g) => g.defaultStatus === 'solved')!
    const acceptRes = await active.reconcileManager.acceptBatch(
      rootGroup.items.map((item) => ({
        itemId: item.itemId,
        targetStatus: getDefaultNewFileStatus(item),
        confirmSolved: true
      }))
    )
    expect(acceptRes.ok).toBe(true)
    expect(acceptRes.acceptedCount).toBe(9)
    expect(active.dbContext.problems.findByKey('101:A')?.status).toBe('solved')
  })

  it('prefills root as Solved and excludes duplicate-key conflicts from import', async () => {
    const root = await createTempDir('cf-conflict-prefill-')
    const workspace = path.join(root, 'ws')
    await mkdir(path.join(workspace, 'r_800', 'todo'), { recursive: true })
    await writeFile(path.join(workspace, 'r_800', '4A.py'), '', 'utf8')
    await writeFile(path.join(workspace, 'r_800', 'todo', '4a.py'), '', 'utf8')
    await writeFile(path.join(workspace, 'r_800', '71A.py'), '', 'utf8')

    const scan = await scanWorkspace(workspace)
    const groups = buildReviewGroups(scan)
    const decisions = createInitialDecisions(groups)

    expect(decisions['r_800/71A.py']).toBe('solved')
    const conflictRows = groups.flatMap((g) => g.rows).filter((r) => r.isConflict)
    expect(conflictRows).toHaveLength(2)
    expect(getCommonAllowedImportStatuses(conflictRows)).toEqual([])
  })
})
