import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { renderDailyReportMarkdown } from '../src/core'
import {
  buildDailyReportDataFromDb,
  getAnalyticsSummary,
  initializeDatabase,
  listReportDaysFromDb,
  MIN_ATTEMPTED_FOR_PERCENTAGE,
  type DatabaseContext
} from '../src/database'
import { ReportService } from '../src/main/reportService'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

async function createTempDbContext(): Promise<{
  ctx: DatabaseContext
  workspaceDir: string
  dbPath: string
}> {
  const root = makeTempDir('cf-companion-s5-2-')
  const workspaceDir = path.join(root, 'workspace')
  fs.mkdirSync(workspaceDir, { recursive: true })
  const dbPath = path.join(root, 'test.db')
  const ctx = await initializeDatabase(dbPath)
  return { ctx, workspaceDir, dbPath }
}

function insertProblem(
  ctx: DatabaseContext,
  opts: {
    key: string
    contestId: number
    idx: string
    status: 'todo' | 'attempted' | 'later' | 'solved' | 'unreviewed'
    groupRating?: number | null
    catalogueRating?: number | null
    name?: string | null
  }
): number {
  const info = ctx.db
    .prepare(
      `INSERT INTO problems (
         key, contest_id, idx, name, group_rating, catalogue_rating, status, rel_path, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?);`
    )
    .run(
      opts.key,
      opts.contestId,
      opts.idx,
      opts.name ?? null,
      opts.groupRating ?? null,
      opts.catalogueRating ?? null,
      opts.status,
      '2026-12-20T00:00:00.000Z'
    )
  return Number(info.lastInsertRowid)
}

function insertSession(
  ctx: DatabaseContext,
  startedAt: string,
  endedAt: string | null,
  status: 'active' | 'paused' | 'ended' = 'ended'
): number {
  const info = ctx.db
    .prepare(
      `INSERT INTO practice_sessions (started_at, ended_at, status, last_seen_at)
       VALUES (?, ?, ?, ?);`
    )
    .run(startedAt, endedAt, status, endedAt ?? startedAt)
  return Number(info.lastInsertRowid)
}

function insertSessionProblem(
  ctx: DatabaseContext,
  sessionId: number,
  problemId: number,
  position: number,
  outcome: 'pending' | 'solved' | 'attempted' | 'later' | 'skipped',
  outcomeAt: string | null
): void {
  ctx.db
    .prepare(
      `INSERT INTO session_problems (session_id, problem_id, position, outcome, outcome_at)
       VALUES (?, ?, ?, ?, ?);`
    )
    .run(sessionId, problemId, position, outcome, outcomeAt)
}

function insertSegment(
  ctx: DatabaseContext,
  sessionId: number,
  problemId: number | null,
  startedAt: string,
  endedAt: string
): void {
  ctx.db
    .prepare(
      `INSERT INTO time_segments (session_id, problem_id, started_at, ended_at, last_seen_at, edited)
       VALUES (?, ?, ?, ?, ?, 0);`
    )
    .run(sessionId, problemId, startedAt, endedAt, endedAt)
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('S5.2 — Analytics summary', () => {
  it('returns empty summary for a fresh database', async () => {
    const { ctx } = await createTempDbContext()
    try {
      const summary = getAnalyticsSummary(ctx, {
        timeZone: 'UTC',
        clock: () => Date.parse('2026-12-28T12:00:00.000Z')
      })
      expect(summary.hasAnyData).toBe(false)
      expect(summary.totalSolved).toBe(0)
      expect(summary.totalAttemptedProblems).toBe(0)
      expect(summary.solvedOfAttemptedPercent).toBeNull()
      expect(summary.minAttemptedForPercentage).toBe(MIN_ATTEMPTED_FOR_PERCENTAGE)
      expect(summary.totalTrackedTimeMs).toBe(0)
      expect(summary.currentStreak).toBe(0)
      expect(summary.longestStreak).toBe(0)
      expect(summary.solvedByRating).toEqual([])
      expect(summary.cfHandle).toBeNull()
      expect(summary.cfContestRating).toBeNull()
    } finally {
      ctx.close()
    }
  })

  it('hides solved-of-attempted percentage under 10 attempted and shows it at >= 10', async () => {
    const { ctx } = await createTempDbContext()
    try {
      // 9 attempted total (6 solved + 3 attempted) -> under threshold.
      for (let i = 1; i <= 6; i += 1) {
        insertProblem(ctx, {
          key: `${1000 + i}:A`,
          contestId: 1000 + i,
          idx: 'A',
          status: 'solved',
          groupRating: 800
        })
      }
      for (let i = 7; i <= 9; i += 1) {
        insertProblem(ctx, {
          key: `${1000 + i}:A`,
          contestId: 1000 + i,
          idx: 'A',
          status: 'attempted',
          groupRating: 900
        })
      }

      const under = getAnalyticsSummary(ctx, {
        timeZone: 'UTC',
        clock: () => Date.parse('2026-12-28T12:00:00.000Z')
      })
      expect(under.totalSolved).toBe(6)
      expect(under.totalAttemptedProblems).toBe(9)
      expect(under.solvedOfAttemptedPercent).toBeNull()

      // Add 1 more solved problem -> 7 solved of 10 attempted = 70%.
      insertProblem(ctx, {
        key: '1010:A',
        contestId: 1010,
        idx: 'A',
        status: 'solved',
        groupRating: 1000
      })

      const atThreshold = getAnalyticsSummary(ctx, {
        timeZone: 'UTC',
        clock: () => Date.parse('2026-12-28T12:00:00.000Z')
      })
      expect(atThreshold.totalSolved).toBe(7)
      expect(atThreshold.totalAttemptedProblems).toBe(10)
      expect(atThreshold.solvedOfAttemptedPercent).toBe(70)
    } finally {
      ctx.close()
    }
  })

  it('computes streaks, tracked time, rating buckets with fallback, and separate CF contest rating', async () => {
    const { ctx } = await createTempDbContext()
    try {
      // Folder rating preferred over catalogue rating (800 wins over 1200).
      const p1 = insertProblem(ctx, {
        key: '1:A',
        contestId: 1,
        idx: 'A',
        status: 'solved',
        groupRating: 800,
        catalogueRating: 1200
      })
      // Null folder rating falls back to catalogue rating column (1100).
      const p2 = insertProblem(ctx, {
        key: '2:A',
        contestId: 2,
        idx: 'A',
        status: 'solved',
        groupRating: null,
        catalogueRating: 1100
      })
      // Null folder & null column falls back to catalogue table (1400).
      ctx.db
        .prepare(
          `INSERT INTO catalogue (contest_id, problem_index, name, rating, tags)
           VALUES (3, 'A', 'Test 3A', 1400, '[]');`
        )
        .run()
      const p3 = insertProblem(ctx, {
        key: '3:A',
        contestId: 3,
        idx: 'A',
        status: 'solved',
        groupRating: null,
        catalogueRating: null
      })
      // Unrated solved problem.
      const p4 = insertProblem(ctx, {
        key: '4:A',
        contestId: 4,
        idx: 'A',
        status: 'solved',
        groupRating: null,
        catalogueRating: null
      })

      // Longest streak: 2026-12-20, 2026-12-21, 2026-12-22 (3 days).
      const sOld = insertSession(ctx, '2026-12-20T10:00:00.000Z', '2026-12-20T10:30:00.000Z')
      insertSessionProblem(ctx, sOld, p1, 0, 'solved', '2026-12-20T10:15:00.000Z')
      insertSessionProblem(ctx, sOld, p2, 1, 'attempted', '2026-12-21T10:15:00.000Z')
      insertSessionProblem(ctx, sOld, p3, 2, 'solved', '2026-12-22T10:15:00.000Z')
      insertSegment(ctx, sOld, p1, '2026-12-20T10:00:00.000Z', '2026-12-20T10:30:00.000Z') // 30m

      // Current streak: 2026-12-27, 2026-12-28 (2 days).
      const sCur = insertSession(ctx, '2026-12-27T14:00:00.000Z', '2026-12-27T14:15:00.000Z')
      insertSessionProblem(ctx, sCur, p4, 0, 'attempted', '2026-12-27T14:10:00.000Z')
      const sCur2 = insertSession(ctx, '2026-12-28T09:00:00.000Z', '2026-12-28T09:10:00.000Z')
      insertSessionProblem(ctx, sCur2, p4, 0, 'solved', '2026-12-28T09:05:00.000Z')
      insertSegment(ctx, sCur, p4, '2026-12-27T14:00:00.000Z', '2026-12-27T14:15:00.000Z') // 15m

      // Separate contest rating history.
      ctx.submissions.replaceRatingHistory([
        {
          contestId: 2000,
          contestName: 'Round 2000',
          rank: 500,
          oldRating: 1500,
          newRating: 1560,
          ratingUpdateTime: 1700000000
        }
      ])

      const summary = getAnalyticsSummary(ctx, {
        timeZone: 'UTC',
        clock: () => Date.parse('2026-12-28T12:00:00.000Z'),
        cfHandle: 'tourist_test'
      })

      expect(summary.totalTrackedTimeMs).toBe(45 * 60 * 1000)
      expect(summary.currentStreak).toBe(2)
      expect(summary.longestStreak).toBe(3)
      expect(summary.isPracticedToday).toBe(true)
      expect(summary.solvedByRating).toEqual([
        { rating: 800, count: 1 },
        { rating: 1100, count: 1 },
        { rating: 1400, count: 1 },
        { rating: null, count: 1 }
      ])
      expect(summary.cfHandle).toBe('tourist_test')
      expect(summary.cfContestRating).toBe(1560)
    } finally {
      ctx.close()
    }
  })
})

describe('S5.2 — Reports listDays, getDay, and Open file path validation', () => {
  it('filters empty reflection-only rows and orders newest first in listReportDaysFromDb', async () => {
    const { ctx } = await createTempDbContext()
    try {
      const p1 = insertProblem(ctx, {
        key: '10:A',
        contestId: 10,
        idx: 'A',
        status: 'solved',
        groupRating: 800
      })

      const s1 = insertSession(ctx, '2026-12-24T10:00:00.000Z', '2026-12-24T10:20:00.000Z')
      insertSessionProblem(ctx, s1, p1, 0, 'solved', '2026-12-24T10:15:00.000Z')
      insertSegment(ctx, s1, p1, '2026-12-24T10:00:00.000Z', '2026-12-24T10:20:00.000Z')

      // Reflection with content on 2026-12-26 -> should appear.
      ctx.dailyNotes.set('2026-12-26', 'Reviewed greedy proofs.', '2026-12-26T12:00:00.000Z')
      // Whitespace-only reflection on 2026-12-25 -> should be filtered out.
      ctx.dailyNotes.set('2026-12-25', '   \n  ', '2026-12-25T12:00:00.000Z')

      const list = listReportDaysFromDb(ctx.db, 'UTC')
      expect(list.map((d) => d.localDate)).toEqual(['2026-12-26', '2026-12-24'])
      expect(list[0]).toMatchObject({
        localDate: '2026-12-26',
        sessionCount: 0,
        solved: 0,
        attempted: 0,
        hasReflection: true,
        hasActivity: false
      })
      expect(list[1]).toMatchObject({
        localDate: '2026-12-24',
        sessionCount: 1,
        solved: 1,
        attempted: 0,
        totalActiveTimeMs: 20 * 60 * 1000,
        hasTrackedTime: true,
        hasActivity: true
      })
    } finally {
      ctx.close()
    }
  })

  it('returns identical structured data from getDay as the Markdown writer uses', async () => {
    const { ctx, workspaceDir } = await createTempDbContext()
    try {
      const p1 = insertProblem(ctx, {
        key: '4:A',
        contestId: 4,
        idx: 'A',
        status: 'solved',
        groupRating: 800,
        name: 'Watermelon'
      })
      const s1 = insertSession(ctx, '2026-12-28T08:00:00.000Z', '2026-12-28T08:10:00.000Z')
      insertSessionProblem(ctx, s1, p1, 0, 'solved', '2026-12-28T08:09:00.000Z')
      insertSegment(ctx, s1, p1, '2026-12-28T08:00:00.000Z', '2026-12-28T08:10:00.000Z')
      ctx.dailyNotes.set('2026-12-28', 'Checked parity edge case.', '2026-12-28T08:11:00.000Z')

      const service = new ReportService({ timeZone: 'UTC', debounceMs: 5 })
      service.attachWorkspace(workspaceDir, ctx)

      const writeRes = await service.regenerate('2026-12-28')
      expect(writeRes.ok).toBe(true)

      const dayPayload = await service.getDay('2026-12-28')
      const writerData = buildDailyReportDataFromDb(ctx.db, '2026-12-28', 'UTC')

      expect(dayPayload.report).toEqual(writerData)
      expect(dayPayload.fileExists).toBe(true)
      expect(dayPayload.reportsEnabled).toBe(true)

      const mdOnDisk = fs.readFileSync(
        path.join(workspaceDir, 'reports', 'markdown', '2026-12-28.md'),
        'utf8'
      )
      expect(mdOnDisk).toBe(renderDailyReportMarkdown(dayPayload.report))
    } finally {
      ctx.close()
    }
  })

  it('validates Open file paths strictly inside <workspace>/<folder>/markdown', async () => {
    const { ctx, workspaceDir } = await createTempDbContext()
    try {
      const service = new ReportService({ timeZone: 'UTC', debounceMs: 5 })
      service.attachWorkspace(workspaceDir, ctx)

      // Missing file rejected.
      const missing = await service.resolveReportFilePath('2026-12-28')
      expect(missing.ok).toBe(false)

      // Invalid date key rejected.
      const badDate = await service.resolveReportFilePath('../evil')
      expect(badDate.ok).toBe(false)

      // Create valid report file -> accepted.
      await service.regenerate('2026-12-28')
      const okRes = await service.resolveReportFilePath('2026-12-28')
      expect(okRes.ok).toBe(true)
      if (okRes.ok) {
        expect(okRes.absPath.endsWith(path.join('reports', 'markdown', '2026-12-28.md'))).toBe(true)
      }

      // Reports disabled -> rejected.
      service.setPrefs({ enabled: false })
      const disabledRes = await service.resolveReportFilePath('2026-12-28')
      expect(disabledRes.ok).toBe(false)

      // Re-enable and verify tampered traversal folderName in DB is rejected.
      ctx.settings.set('reports.enabled', true)
      ctx.settings.set('reports.folderName', '../outside')
      const badFolderRes = await service.resolveReportFilePath('2026-12-28')
      expect(badFolderRes.ok).toBe(false)
    } finally {
      ctx.close()
    }
  })
})
