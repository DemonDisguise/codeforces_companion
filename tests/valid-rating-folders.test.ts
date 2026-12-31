import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  aggregateAnalyticsOverview,
  computeTargetRelPath,
  ensureEmptyTodoFile,
  formatIgnoredFoldersNotice,
  getIgnoredFoldersSignature,
  parseCodeforcesId,
  scanWorkspace,
  type AnalyticsProblemRow
} from '../src/core'
import {
  acceptReconcileItem,
  addTodoProblem,
  closeDatabase,
  detectWorkspaceReconciliation,
  getAnalyticsOverview,
  getAnalyticsSummary,
  getDashboardSummary,
  initializeWorkspaceDatabase
} from '../src/database'
import {
  normalizeSettingsPayload,
  readIgnoredFoldersDismissedSignature,
  setIgnoredFoldersDismissedSignature
} from '../src/main/settings'
import { ensureWorkspaceRatingFolder } from '../src/main/workspace'
import { validateAddProblemRequest, validateCatalogueLookupRequest } from '../src/shared/ipc'

const tempDirs: string[] = []
afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

function makeWorkspaceCopy(): string {
  const root = mkdtempSync(join(tmpdir(), 'cf-valid-folders-'))
  tempDirs.push(root)
  for (const name of ['r_800', 'r_1000', 'r_1280', 'r_850', 'r_3500', 'r_3600', 'edu', 'reports']) {
    mkdirSync(join(root, name), { recursive: true })
  }
  mkdirSync(join(root, 'notes'), { recursive: true })
  writeFileSync(join(root, 'r_800', '4a.py'), '', 'utf8')
  writeFileSync(join(root, 'r_1000', '100a.py'), '', 'utf8')
  writeFileSync(join(root, 'r_3500', '200a.py'), '', 'utf8')
  writeFileSync(join(root, 'r_850', '101a.py'), '', 'utf8')
  writeFileSync(join(root, 'r_1280', '102a.py'), '', 'utf8')
  writeFileSync(join(root, 'r_3600', '103a.py'), '', 'utf8')
  writeFileSync(join(root, 'edu', '999a.py'), '', 'utf8')
  writeFileSync(join(root, 'reports', '2026-01-01.md'), '# report', 'utf8')
  return root
}

describe('valid rating folders — scanner & notice', () => {
  it('scans only r_800, r_1000, r_3500 and reports only invalid r_* folders in ignoredRatingFolders', async () => {
    const ws = makeWorkspaceCopy()
    const scan = await scanWorkspace(ws)
    expect(scan.ratingFolders.map((f) => f.name)).toEqual(['r_800', 'r_1000', 'r_3500'])
    expect(scan.files.map((f) => f.relativePath)).toEqual([
      'r_1000/100a.py',
      'r_3500/200a.py',
      'r_800/4a.py'
    ])
    expect(scan.ignoredRatingFolders).toEqual(['r_1280', 'r_3600', 'r_850'])
    expect(formatIgnoredFoldersNotice(scan.ignoredRatingFolders)).toBe(
      'Ignored 3 folders: r_1280, r_3600, r_850. Tracked folders are r_800 to r_3500 in steps of 100.'
    )
    expect(formatIgnoredFoldersNotice(['r_850'])).toBe(
      'Ignored 1 folder: r_850. Tracked folders are r_800 to r_3500 in steps of 100.'
    )
  })

  it('persists dismissal per exact set signature and reappears when set changes', async () => {
    const userData = mkdtempSync(join(tmpdir(), 'cf-dismiss-'))
    tempDirs.push(userData)

    const sigA = getIgnoredFoldersSignature(['r_1280', 'r_850'])
    const sigASorted = getIgnoredFoldersSignature(['r_850', 'r_1280'])
    const sigB = getIgnoredFoldersSignature(['r_850'])
    expect(sigA).toBe(sigASorted)
    expect(sigA).not.toBe(sigB)

    await setIgnoredFoldersDismissedSignature(userData, sigA)
    expect(await readIgnoredFoldersDismissedSignature(userData)).toBe(sigA)
    expect((await readIgnoredFoldersDismissedSignature(userData)) === sigB).toBe(false)
  })

  it('ignores legacy ratingPattern in old settings files without crashing', () => {
    const normalized = normalizeSettingsPayload({
      version: 2,
      activeId: null,
      cfHandle: null,
      workspaces: [],
      ratingPattern: '^rating-(\\d+)$'
    })
    expect(normalized).not.toBeNull()
    expect(normalized?.version).toBe(2)
  })
})

describe('valid rating folders — guards', () => {
  it('refuses invalid rating folders in move engine, Start, folder creation, and addTodoProblem', async () => {
    const ws = makeWorkspaceCopy()
    const userData = mkdtempSync(join(tmpdir(), 'cf-guards-'))
    tempDirs.push(userData)

    for (const badRating of [700, 799, 850, 1280, 3600, 4000]) {
      expect(computeTargetRelPath('r_800/4a.py', badRating, 'todo').ok).toBe(false)

      const startRes = await ensureEmptyTodoFile({
        workspacePath: ws,
        contestId: 1367,
        idx: 'b',
        groupRating: badRating
      })
      expect(startRes.ok).toBe(false)

      await expect(ensureWorkspaceRatingFolder(ws, badRating, true)).rejects.toThrow()
      expect(() =>
        validateAddProblemRequest({ problemId: '1367B', groupRating: badRating })
      ).toThrow()
    }

    const ctx = await initializeWorkspaceDatabase(userData, ws)
    try {
      expect(() =>
        addTodoProblem({
          db: ctx.db,
          problemsRepo: ctx.problems,
          statusHistoryRepo: ctx.statusHistory,
          problemId: '1367B',
          groupRating: 850
        })
      ).toThrow(/r_800 and r_3500/i)
    } finally {
      closeDatabase(ctx.db)
    }
  })
})

describe('valid rating folders — existing DB rows, reconciliation, relink, and add-problem duplicate', () => {
  it('keeps invalid-folder rows untouched, excludes them from lists/counts/analytics/reconcile, relinks on rename+Accept, and gives clear add-problem message', async () => {
    const ws = makeWorkspaceCopy()
    const userData = mkdtempSync(join(tmpdir(), 'cf-relink-'))
    tempDirs.push(userData)

    const ctx = await initializeWorkspaceDatabase(userData, ws)
    try {
      const createdAt = '2026-01-10T10:00:00.000Z'
      ctx.db
        .prepare(
          `INSERT INTO problems (key, contest_id, idx, group_rating, status, rel_path, created_at)
           VALUES ('4:A', 4, 'A', 800, 'solved', 'r_800/4a.py', ?),
                  ('101:A', 101, 'A', 850, 'attempted', 'r_850/101a.py', ?),
                  ('102:A', 102, 'A', 1280, 'todo', 'r_1280/102a.py', ?);`
        )
        .run(createdAt, createdAt, createdAt)

      const oldRow = ctx.problems.findByKey('101:A')!
      ctx.statusHistory.append({
        problemId: oldRow.id,
        fromStatus: null,
        toStatus: 'attempted',
        at: createdAt,
        reason: 'import'
      })

      // 1. Lists, counts, dashboard, analytics exclude 101:A (850) and 102:A (1280).
      const lib = ctx.problems.getLibrary({})
      expect(lib.counts.all).toBe(1)
      expect(lib.problems.map((p) => p.key)).toEqual(['4:A'])
      expect(lib.availableRatings).toEqual([800])

      const dash = getDashboardSummary(ctx, { timeZone: 'UTC' })
      expect(dash.totalProblemCount).toBe(1)
      expect(dash.pickUpList).toHaveLength(0)

      const summary = getAnalyticsSummary(ctx, { timeZone: 'UTC' })
      expect(summary.totalSolved).toBe(1)
      expect(summary.solvedByRating).toEqual([{ rating: 800, count: 1 }])

      const overview = getAnalyticsOverview(ctx, { range: 'all', timeZone: 'UTC' })
      expect(overview.bandLadder).toEqual([800])
      expect(overview.ratingBands.map((b) => b.rating)).toEqual([800])

      // 2. Reconciliation does NOT report 101:A or 102:A as missing/moved/changed.
      const deps = {
        db: ctx.db,
        problemsRepo: ctx.problems,
        statusHistoryRepo: ctx.statusHistory,
        operationJournalRepo: ctx.operationJournal,
        workspacePath: ws
      }
      const beforeRename = await detectWorkspaceReconciliation(deps)
      expect(
        beforeRename.computation.items.filter((i) => i.key === '101:A' || i.key === '102:A')
      ).toEqual([])

      // 3. Add-problem duplicate for ignored-folder row shows exact helpful message.
      expect(() =>
        addTodoProblem({
          db: ctx.db,
          problemsRepo: ctx.problems,
          statusHistoryRepo: ctx.statusHistory,
          problemId: '101A',
          groupRating: 900
        })
      ).toThrow(
        '101A already exists from an ignored folder (r_850). Move its file into a valid rating folder (r_800 to r_3500) and accept it in Review to bring it back.'
      )

      // 4. Rename r_850 -> r_900, run reconciliation, explicitly Accept -> RELINKS preserving id/history/status/timestamps.
      renameSync(join(ws, 'r_850'), join(ws, 'r_900'))
      const afterRename = await detectWorkspaceReconciliation(deps)
      const relinkCandidate = afterRename.computation.items.find(
        (i) => i.kind === 'new_file' && i.key === '101:A'
      )
      expect(relinkCandidate).toBeDefined()

      const acceptRes = await acceptReconcileItem(deps, {
        item: relinkCandidate!,
        targetStatus: 'unreviewed'
      })
      expect(acceptRes.ok).toBe(true)
      expect(acceptRes.message).toContain('Relinked 101A from r_850/101a.py to r_900/101a.py')

      const updatedRow = ctx.problems.findByKey('101:A')!
      expect(updatedRow.id).toBe(oldRow.id)
      expect(updatedRow.status).toBe('attempted')
      expect(updatedRow.groupRating).toBe(900)
      expect(updatedRow.relPath).toBe('r_900/101a.py')
      expect(updatedRow.createdAt).toBe(createdAt)

      const history = ctx.statusHistory.listByProblem(oldRow.id)
      expect(history.map((h) => h.reason)).toEqual(['import', 'reconcile'])

      const libAfter = ctx.problems.getLibrary({})
      expect(libAfter.problems.some((p) => p.key === '101:A' && p.groupRating === 900)).toBe(true)
    } finally {
      closeDatabase(ctx.db)
    }
  })
})

describe('add-problem check & analytics folder-rating rule', () => {
  it('validates ID formats strictly', () => {
    expect(parseCodeforcesId('1367B')?.displayId).toBe('1367B')
    expect(parseCodeforcesId('1367A1')?.displayId).toBe('1367A1')
    expect(parseCodeforcesId('abc')).toBeNull()
    expect(parseCodeforcesId('0A')).toBeNull()
    expect(parseCodeforcesId('')).toBeNull()
    expect(parseCodeforcesId('123')).toBeNull()
    expect(validateCatalogueLookupRequest({ problemId: '1367B' }).problemId).toBe('1367B')
  })

  it('adds an Add-anyway problem with no catalogue rating and counts it in the chosen folder band (not unrated)', async () => {
    const ws = makeWorkspaceCopy()
    const userData = mkdtempSync(join(tmpdir(), 'cf-add-anyway-'))
    tempDirs.push(userData)
    const ctx = await initializeWorkspaceDatabase(userData, ws)
    try {
      // Catalogue is empty
      expect(ctx.catalogue.count()).toBe(0)

      const added = addTodoProblem({
        db: ctx.db,
        problemsRepo: ctx.problems,
        statusHistoryRepo: ctx.statusHistory,
        problemId: '9999Z',
        groupRating: 1000
      })
      expect(added.catalogueRating).toBeNull()
      expect(added.groupRating).toBe(1000)

      const overview = getAnalyticsOverview(ctx, { range: 'all', timeZone: 'UTC' })
      expect(overview.unratedCount).toBe(0)
      expect(overview.bandLadder).toEqual([1000])
      expect(overview.ratingBands).toEqual([{ rating: 1000, solved: 0, total: 1, percent: 0 }])
    } finally {
      closeDatabase(ctx.db)
    }
  })

  it('regression: with empty catalogue, 163 solved rows in r_800 still appear in the 800 band', () => {
    const problems: AnalyticsProblemRow[] = Array.from({ length: 163 }, (_, i) => ({
      id: i + 1,
      key: `${100 + i}:A`,
      contestId: 100 + i,
      idx: 'A',
      name: null,
      groupRating: 800,
      catalogueRating: null,
      status: 'solved',
      firstAttemptedAt: null,
      lastAttemptedAt: null,
      solvedAt: '2026-01-01T00:00:00.000Z',
      tags: []
    }))
    const overview = aggregateAnalyticsOverview({
      range: 'all',
      nowMs: Date.parse('2026-12-30T12:00:00.000Z'),
      timeZone: 'UTC',
      problems,
      statusHistory: [],
      sessions: [],
      sessionProblems: [],
      timeSegments: [],
      cfHandle: null,
      cfLastSyncedAt: null,
      cfRatingHistory: [],
      cfVerdictCounts: []
    })
    expect(overview.totalSolved).toBe(163)
    expect(overview.unratedCount).toBe(0)
    expect(overview.bandLadder).toEqual([800])
    expect(overview.ratingBands).toEqual([{ rating: 800, solved: 163, total: 163, percent: 100 }])
  })
})
