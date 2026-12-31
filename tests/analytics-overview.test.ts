import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  aggregateAnalyticsOverview,
  formatDisplayRating,
  getCodeforcesRankForRating,
  getNextBandInLadder,
  getNextCodeforcesRank,
  type AnalyticsProblemRow,
  type AnalyticsRawInput
} from '../src/core'
import {
  closeDatabase,
  getAnalyticsOverview,
  getDashboardSummary,
  initializeWorkspaceDatabase
} from '../src/database'
import { validateAnalyticsRange } from '../src/shared/ipc'

const MS_DAY = 24 * 60 * 60 * 1000
const BASE_NOW = Date.parse('2026-12-30T12:00:00.000Z')

function isoAgo(days: number, nowMs = BASE_NOW): string {
  return new Date(nowMs - days * MS_DAY).toISOString()
}

function makeProblem(
  overrides: Partial<AnalyticsProblemRow> & { id: number; key: string }
): AnalyticsProblemRow {
  return {
    contestId: 1000 + overrides.id,
    idx: 'A',
    name: `Problem ${overrides.key}`,
    groupRating: 800,
    catalogueRating: 800,
    status: 'todo',
    firstAttemptedAt: null,
    lastAttemptedAt: null,
    solvedAt: null,
    tags: [],
    ...overrides
  }
}

function makeInput(overrides: Partial<AnalyticsRawInput> = {}): AnalyticsRawInput {
  return {
    range: 30,
    nowMs: BASE_NOW,
    timeZone: 'UTC',
    problems: [],
    statusHistory: [],
    sessions: [],
    sessionProblems: [],
    timeSegments: [],
    cfHandle: null,
    cfLastSyncedAt: null,
    cfRatingHistory: [],
    cfVerdictCounts: [],
    ...overrides
  }
}

const tempDirs: string[] = []
afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})

describe('Analytics v2 — config & rating helpers', () => {
  it('validates range strictly', () => {
    expect(validateAnalyticsRange(7)).toBe(7)
    expect(validateAnalyticsRange(30)).toBe(30)
    expect(validateAnalyticsRange(90)).toBe(90)
    expect(validateAnalyticsRange('all')).toBe('all')
    expect(() => validateAnalyticsRange(14)).toThrow()
    expect(() => validateAnalyticsRange('30')).toThrow()
    expect(() => validateAnalyticsRange(null)).toThrow()
  })

  it('clamps display ratings to [800, 3500]', () => {
    expect(formatDisplayRating(700)).toBe(800)
    expect(formatDisplayRating(800)).toBe(800)
    expect(formatDisplayRating(3600)).toBe(3500)
  })

  it('computes next band from valid folder ladder only (ignoring 850 and 1280), falling back to +100 capped at 3500', () => {
    expect(getNextBandInLadder(800, [800, 850, 1000, 1280])).toBe(1000)
    expect(getNextBandInLadder(1000, [800, 850, 1000, 1280])).toBe(1100)
    expect(getNextBandInLadder(3500, [800, 3500])).toBe(3500)
  })

  it('maps Codeforces rank bands and next rank distance', () => {
    expect(getCodeforcesRankForRating(1199).name).toBe('Newbie')
    expect(getCodeforcesRankForRating(1200).name).toBe('Pupil')
    expect(getCodeforcesRankForRating(1600).name).toBe('Expert')
    expect(getCodeforcesRankForRating(3000).name).toBe('Legendary Grandmaster')
    expect(getNextCodeforcesRank(1150)?.name).toBe('Pupil')
    expect(getNextCodeforcesRank(3200)).toBeNull()
  })
})

describe('Analytics v2 — empty & single data point resilience', () => {
  it('handles empty workspace cleanly', () => {
    const out = aggregateAnalyticsOverview(makeInput())
    expect(out.hasAnyData).toBe(false)
    expect(out.totalSolved).toBe(0)
    expect(out.trackedSuccessRate.percent).toBeNull()
    expect(out.nextMove.primary.ruleId).toBe('new_user')
    expect(out.consistency.heatmapCells).toHaveLength(26 * 7)
    expect(out.consistency.weekdayPattern[0].label).toBe('Mon')
    expect(out.thenVsNow.hasEnoughHistory).toBe(false)
    expect(out.codeforces.linked).toBe(false)
  })

  it('handles single data point without NaN or errors', () => {
    const p = makeProblem({
      id: 1,
      key: '1001A',
      groupRating: null,
      catalogueRating: null,
      status: 'solved',
      solvedAt: isoAgo(1)
    })
    const out = aggregateAnalyticsOverview(
      makeInput({
        problems: [p],
        sessions: [
          {
            id: 1,
            startedAt: isoAgo(1),
            endedAt: isoAgo(1),
            status: 'ended',
            needsRecoveryDecision: false
          }
        ],
        sessionProblems: [{ sessionId: 1, problemId: 1, outcome: 'solved', outcomeAt: isoAgo(1) }],
        timeSegments: [
          {
            id: 1,
            sessionId: 1,
            problemId: 1,
            startedAt: new Date(BASE_NOW - MS_DAY - 600_000).toISOString(),
            endedAt: isoAgo(1),
            lastSeenAt: isoAgo(1),
            edited: false
          }
        ]
      })
    )
    expect(out.hasAnyData).toBe(true)
    expect(out.unratedCount).toBe(1)
    expect(out.ratingBands).toHaveLength(0)
    expect(out.trackedSuccessRate.percent).toBeNull()
    expect(out.personalRecords.fastestSolve?.key).toBe('1001A')
    expect(Number.isNaN(out.totalTrackedTimeMs)).toBe(false)
  })
})

describe('Analytics v2 — Next Move rules (1..7) and stale-rule guard', () => {
  it('rule 1: paused session wins priority', () => {
    const out = aggregateAnalyticsOverview(
      makeInput({
        sessions: [
          {
            id: 1,
            startedAt: isoAgo(0.1),
            endedAt: null,
            status: 'paused',
            needsRecoveryDecision: false
          }
        ],
        problems: Array.from({ length: 6 }, (_, i) =>
          makeProblem({
            id: i + 1,
            key: `100${i}A`,
            status: 'attempted',
            firstAttemptedAt: isoAgo(10)
          })
        )
      })
    )
    expect(out.nextMove.primary.ruleId).toBe('paused_session')
    expect(out.nextMove.secondary[0].ruleId).toBe('waiting_problems')
    expect(out.nextMove.secondary.length).toBeLessThanOrEqual(2)
  })

  it('rule 2: waiting problems boundary (4 fresh silent; 5 fresh triggers; 1 at 7d triggers)', () => {
    const fourFresh = aggregateAnalyticsOverview(
      makeInput({
        problems: Array.from({ length: 4 }, (_, i) =>
          makeProblem({
            id: i + 1,
            key: `1A${i}`,
            status: 'attempted',
            firstAttemptedAt: isoAgo(6)
          })
        )
      })
    )
    expect(fourFresh.nextMove.primary.ruleId).not.toBe('waiting_problems')

    const fiveFresh = aggregateAnalyticsOverview(
      makeInput({
        problems: Array.from({ length: 5 }, (_, i) =>
          makeProblem({
            id: i + 1,
            key: `2A${i}`,
            status: 'attempted',
            firstAttemptedAt: isoAgo(2)
          })
        )
      })
    )
    expect(fiveFresh.nextMove.primary.ruleId).toBe('waiting_problems')
    expect(fiveFresh.nextMove.primary.text).toContain('5 attempted problems are waiting')

    const oneOld = aggregateAnalyticsOverview(
      makeInput({
        problems: [
          makeProblem({ id: 1, key: '3A', status: 'attempted', firstAttemptedAt: isoAgo(7) })
        ]
      })
    )
    expect(oneOld.nextMove.primary.ruleId).toBe('waiting_problems')
    expect(oneOld.nextMove.primary.text).toContain('7 days')
  })

  it('rule 3: ready for next band uses valid folder ladder (ignoring r_850 and r_1280) and excludes pending/skipped/later', () => {
    const problems = [
      makeProblem({ id: 1, key: '10A', groupRating: 800, catalogueRating: 1200 }),
      makeProblem({ id: 2, key: '10B', groupRating: 850, catalogueRating: 900 }),
      makeProblem({ id: 3, key: '10C', groupRating: 1280, catalogueRating: 1300 }),
      makeProblem({ id: 4, key: '10D', groupRating: 1000, catalogueRating: 1000 })
    ]
    const sessionProblems = [
      ...Array.from({ length: 8 }, (_, i) => ({
        sessionId: 1,
        problemId: 1,
        outcome: 'solved' as const,
        outcomeAt: isoAgo(20 - i)
      })),
      { sessionId: 1, problemId: 1, outcome: 'attempted' as const, outcomeAt: isoAgo(5) },
      { sessionId: 1, problemId: 1, outcome: 'attempted' as const, outcomeAt: isoAgo(4) },
      // These must be excluded from tracked outcomes:
      { sessionId: 1, problemId: 1, outcome: 'later' as const, outcomeAt: isoAgo(3) },
      { sessionId: 1, problemId: 1, outcome: 'skipped' as const, outcomeAt: isoAgo(2) },
      { sessionId: 1, problemId: 1, outcome: 'pending' as const, outcomeAt: null }
    ]
    const out = aggregateAnalyticsOverview(makeInput({ problems, sessionProblems }))
    expect(out.nextMove.primary.ruleId).toBe('ready_next_band')
    expect(out.nextMove.primary.text).toContain('8 of your last 10 at 800 were solved')
    expect(out.nextMove.primary.text).toContain('1000s')
    expect(out.bandLadder).toEqual([800, 1000])
    expect(out.ratingBands.map((b) => b.rating)).toEqual([800, 1000])
    // Success rate uses tracked solved/attempted only (10 outcomes, 8 solved = 80%).
    expect(out.trackedSuccessRate.totalTrackedOutcomes).toBe(10)
    expect(out.trackedSuccessRate.percent).toBe(80)
  })

  it('rule 4: rough patch triggers on <=2 of 8 in last 30d and ignores stale (>30d) bad stretches', () => {
    const p800 = makeProblem({ id: 1, key: '800A', groupRating: 800 })
    const p900 = makeProblem({ id: 2, key: '900A', groupRating: 900 })

    const stale = aggregateAnalyticsOverview(
      makeInput({
        problems: [p800, p900],
        sessionProblems: Array.from({ length: 8 }, (_, i) => ({
          sessionId: 1,
          problemId: 2,
          outcome: 'attempted' as const,
          outcomeAt: isoAgo(45 - i) // older than 30 days!
        }))
      })
    )
    expect(stale.nextMove.primary.ruleId).not.toBe('rough_patch')

    const recent = aggregateAnalyticsOverview(
      makeInput({
        problems: [p800, p900],
        sessionProblems: Array.from({ length: 8 }, (_, i) => ({
          sessionId: 1,
          problemId: 2,
          outcome: i < 2 ? ('solved' as const) : ('attempted' as const),
          outcomeAt: isoAgo(10 - i)
        }))
      })
    )
    expect(recent.nextMove.primary.ruleId).toBe('rough_patch')
    expect(recent.nextMove.primary.text).toContain('900')
    expect(recent.nextMove.primary.text).toContain('800s')
  })

  it('rule 5: weak tag uses all-time tracked outcomes, labels "all time", boundary 5 attempts & <=30%', () => {
    const p = makeProblem({ id: 1, key: 'DP1', groupRating: 1200, tags: ['dp'] })
    const fourTries = aggregateAnalyticsOverview(
      makeInput({
        problems: [p],
        sessionProblems: Array.from({ length: 4 }, (_, i) => ({
          sessionId: 1,
          problemId: 1,
          outcome: 'attempted' as const,
          outcomeAt: isoAgo(4 - i)
        }))
      })
    )
    expect(fourTries.nextMove.primary.ruleId).not.toBe('weak_tag')

    const fiveTries = aggregateAnalyticsOverview(
      makeInput({
        problems: [p],
        sessionProblems: Array.from({ length: 5 }, (_, i) => ({
          sessionId: 1,
          problemId: 1,
          outcome: i === 0 ? ('solved' as const) : ('attempted' as const),
          outcomeAt: isoAgo(50 - i) // all time!
        }))
      })
    )
    expect(fiveTries.nextMove.primary.ruleId).toBe('weak_tag')
    expect(fiveTries.nextMove.primary.text).toContain('dp (all time): 1 solved of 5 tried')
  })
})

describe('Analytics v2 — success rate, rematches, and Then vs Now', () => {
  it('excludes imported solved files from tracked success rate denominator', () => {
    const problems = Array.from({ length: 50 }, (_, i) =>
      makeProblem({ id: i + 1, key: `${1000 + i}A`, status: 'solved', solvedAt: isoAgo(5) })
    )
    const out = aggregateAnalyticsOverview(makeInput({ problems }))
    expect(out.totalSolved).toBe(50)
    expect(out.trackedSuccessRate.totalTrackedOutcomes).toBe(0)
    expect(out.trackedSuccessRate.percent).toBeNull()
  })

  it('rematches won: counts imported attempted->solved in total but excludes them from median days', () => {
    const real = makeProblem({
      id: 1,
      key: '1A',
      status: 'solved',
      firstAttemptedAt: isoAgo(10),
      solvedAt: isoAgo(2)
    })
    const imported = makeProblem({
      id: 2,
      key: '2A',
      status: 'solved',
      firstAttemptedAt: isoAgo(40),
      solvedAt: isoAgo(1)
    })
    const out = aggregateAnalyticsOverview(
      makeInput({
        problems: [real, imported],
        statusHistory: [
          {
            problemId: 1,
            fromStatus: 'todo',
            toStatus: 'attempted',
            at: isoAgo(10),
            reason: 'user'
          },
          {
            problemId: 1,
            fromStatus: 'attempted',
            toStatus: 'solved',
            at: isoAgo(2),
            reason: 'user'
          },
          {
            problemId: 2,
            fromStatus: null,
            toStatus: 'attempted',
            at: isoAgo(40),
            reason: 'import'
          },
          {
            problemId: 2,
            fromStatus: 'attempted',
            toStatus: 'solved',
            at: isoAgo(1),
            reason: 'reconcile'
          }
        ]
      })
    )
    expect(out.rematchesWon.totalCount).toBe(2)
    expect(out.rematchesWon.realAttemptCount).toBe(1)
    expect(out.rematchesWon.medianDays).toBe(8)
    const importedRow = out.rematchesWon.recent.find((r) => r.key === '2A')
    expect(importedRow?.daysToSolve).toBeNull()
    expect(importedRow?.isRealAttemptTime).toBe(false)
  })

  it('Then vs Now refuses overlapping windows (<60d history) and works cleanly at >=60d', () => {
    const shortHistory = aggregateAnalyticsOverview(
      makeInput({
        sessions: [
          {
            id: 1,
            startedAt: isoAgo(59),
            endedAt: isoAgo(59),
            status: 'ended',
            needsRecoveryDecision: false
          }
        ]
      })
    )
    expect(shortHistory.thenVsNow.hasEnoughHistory).toBe(false)

    const problems = [1, 2, 3, 4, 5, 6].map((id) =>
      makeProblem({ id, key: `${id}A`, groupRating: 800 })
    )
    const longHistory = aggregateAnalyticsOverview(
      makeInput({
        problems,
        sessions: [
          {
            id: 1,
            startedAt: isoAgo(80),
            endedAt: isoAgo(70),
            status: 'ended',
            needsRecoveryDecision: false
          },
          {
            id: 2,
            startedAt: isoAgo(10),
            endedAt: isoAgo(1),
            status: 'ended',
            needsRecoveryDecision: false
          }
        ],
        sessionProblems: [
          { sessionId: 1, problemId: 1, outcome: 'solved', outcomeAt: isoAgo(75) },
          { sessionId: 1, problemId: 2, outcome: 'solved', outcomeAt: isoAgo(74) },
          { sessionId: 1, problemId: 3, outcome: 'solved', outcomeAt: isoAgo(73) },
          { sessionId: 2, problemId: 4, outcome: 'solved', outcomeAt: isoAgo(5) },
          { sessionId: 2, problemId: 5, outcome: 'solved', outcomeAt: isoAgo(4) },
          { sessionId: 2, problemId: 6, outcome: 'solved', outcomeAt: isoAgo(3) }
        ],
        timeSegments: [
          ...[1, 2, 3].map((id) => ({
            id,
            sessionId: 1,
            problemId: id,
            startedAt: new Date(BASE_NOW - 75 * MS_DAY).toISOString(),
            endedAt: new Date(BASE_NOW - 75 * MS_DAY + 20 * 60_000).toISOString(),
            lastSeenAt: new Date(BASE_NOW - 75 * MS_DAY + 20 * 60_000).toISOString(),
            edited: false
          })),
          ...[4, 5, 6].map((id) => ({
            id,
            sessionId: 2,
            problemId: id,
            startedAt: new Date(BASE_NOW - 5 * MS_DAY).toISOString(),
            endedAt: new Date(BASE_NOW - 5 * MS_DAY + 10 * 60_000).toISOString(),
            lastSeenAt: new Date(BASE_NOW - 5 * MS_DAY + 10 * 60_000).toISOString(),
            edited: false
          }))
        ]
      })
    )
    expect(longHistory.thenVsNow.hasEnoughHistory).toBe(true)
    expect(longHistory.thenVsNow.rows[0].firstWindowMedianMs).toBe(20 * 60_000)
    expect(longHistory.thenVsNow.rows[0].latestWindowMedianMs).toBe(10 * 60_000)
  })
})

describe('Analytics v2 — time zones & Dashboard parity', () => {
  it('places Asia/Kolkata (UTC+5:30) late-night solves on the right local day and hour', () => {
    // 2026-12-29T18:29:00Z = 2026-12-29 23:59 IST
    // 2026-12-29T18:31:00Z = 2026-12-30 00:01 IST
    const nowMs = Date.parse('2026-12-30T10:00:00.000Z') // 15:30 IST on Dec 30
    const out = aggregateAnalyticsOverview(
      makeInput({
        nowMs,
        timeZone: 'Asia/Kolkata',
        problems: [makeProblem({ id: 1, key: '1A' }), makeProblem({ id: 2, key: '2A' })],
        sessionProblems: [
          { sessionId: 1, problemId: 1, outcome: 'solved', outcomeAt: '2026-12-29T18:29:00.000Z' },
          { sessionId: 1, problemId: 2, outcome: 'solved', outcomeAt: '2026-12-29T18:31:00.000Z' }
        ]
      })
    )
    expect(out.todayLocalDate).toBe('2026-12-30')
    expect(out.solvedToday).toBe(1)
    const dec29 = out.consistency.heatmapCells.find((c) => c.localDate === '2026-12-29')
    const dec30 = out.consistency.heatmapCells.find((c) => c.localDate === '2026-12-30')
    expect(dec29?.count).toBe(1)
    expect(dec30?.count).toBe(1)
    expect(out.whereToFocus.hourOfDay[23].count).toBe(1)
    expect(out.whereToFocus.hourOfDay[0].count).toBe(1)
  })

  it('agrees with Dashboard on streaks and solvedToday using a real temp SQLite DB', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cf-analytics-parity-'))
    tempDirs.push(dir)
    const ctx = await initializeWorkspaceDatabase(dir, join(dir, 'ws'))

    try {
      ctx.db
        .prepare(
          `INSERT INTO problems (key, contest_id, idx, name, group_rating, status, created_at)
           VALUES ('100A', 100, 'A', 'Alpha', 800, 'solved', ?),
                  ('101A', 101, 'A', 'Beta', 1000, 'todo', ?);`
        )
        .run(isoAgo(3), isoAgo(2))
      ctx.db
        .prepare(
          `INSERT INTO practice_sessions (started_at, ended_at, status, last_seen_at)
           VALUES (?, ?, 'ended', ?);`
        )
        .run(isoAgo(1), isoAgo(0), isoAgo(0))
      ctx.db
        .prepare(
          `INSERT INTO session_problems (session_id, problem_id, position, outcome, outcome_at)
           VALUES (1, 1, 0, 'solved', ?),
                  (1, 2, 1, 'attempted', ?);`
        )
        .run(isoAgo(0), isoAgo(1))

      const clock = (): number => BASE_NOW
      const dash = getDashboardSummary(ctx, { clock, timeZone: 'UTC' })
      const analytics = getAnalyticsOverview(ctx, {
        range: 30,
        clock,
        timeZone: 'UTC',
        cfHandle: 'testuser'
      })

      expect(analytics.solvedToday).toBe(dash.solvedToday)
      expect(analytics.consistency.currentStreak).toBe(dash.currentStreak)
      expect(analytics.consistency.bestStreak).toBe(dash.longestStreak)
      expect(analytics.consistency.isPracticedToday).toBe(dash.isPracticedToday)
      // Linked handle with no rated contests yet returns empty history cleanly.
      expect(analytics.codeforces.linked).toBe(true)
      expect(analytics.codeforces.ratingHistory).toHaveLength(0)
    } finally {
      closeDatabase(ctx.db)
    }
  })
})
