import {
  computePracticeStreaks,
  computeSessionActiveTimeMs,
  getSystemTimeZone,
  isTrackedProblemRow,
  isValidRating,
  type Clock,
  type OutcomeEvent,
  type SessionOutcome,
  type TimeSegmentRecord
} from '../core'
import type { DatabaseContext } from './index'

export const MIN_ATTEMPTED_FOR_PERCENTAGE = 10

export interface AnalyticsSolvedByRatingBucket {
  /** Folder rating (group_rating), falling back to catalogue rating, or null if unknown. */
  rating: number | null
  count: number
}

export interface AnalyticsSummaryPayload {
  timeZone: string
  totalSolved: number
  totalAttemptedProblems: number
  solvedOfAttemptedPercent: number | null
  minAttemptedForPercentage: number
  totalTrackedTimeMs: number
  currentStreak: number
  longestStreak: number
  isPracticedToday: boolean
  solvedByRating: AnalyticsSolvedByRatingBucket[]
  cfHandle: string | null
  cfContestRating: number | null
  hasAnyData: boolean
}

export interface GetAnalyticsSummaryOptions {
  clock?: Clock
  timeZone?: string
  cfHandle?: string | null
}

interface RawTimeSegmentRow {
  id: number
  session_id: number
  problem_id: number | null
  started_at: string
  ended_at: string | null
  last_seen_at: string
  edited: number
}

/**
 * Computes the minimal v1 Analytics summary strictly from the local SQLite database
 * using S4.1 streak and segment active-time helpers.
 *
 * Interpretations (recorded in docs/decisions.md):
 * - Total solved: problems with status = 'solved' in `problems`.
 * - Attempted denominator: distinct problems that have been tried — i.e. problems
 *   currently in status 'solved' or 'attempted', OR having any recorded 'solved' or
 *   'attempted' outcome in `session_problems`.
 * - Solved-of-attempted percentage: shown ONLY when attempted >= 10.
 * - Rating source for solved-by-rating chart: folder rating (`group_rating`),
 *   falling back to catalogue rating (`COALESCE(p.group_rating, p.catalogue_rating, c.rating)`).
 * - Total tracked time: sum of all `time_segments` durations via S4.1 `computeSessionActiveTimeMs`.
 * - Streaks: S4.1 `computePracticeStreaks` (local dates in default system timezone;
 *   a practice day has >= 1 recorded 'solved' or 'attempted' outcome).
 */
export function getAnalyticsSummary(
  ctx: Pick<DatabaseContext, 'db' | 'submissions'>,
  options: GetAnalyticsSummaryOptions = {}
): AnalyticsSummaryPayload {
  const clock: Clock = options.clock ?? (() => Date.now())
  const nowMs = clock()
  const timeZone = options.timeZone ?? getSystemTimeZone()

  // 1. Total solved (local DB problems with status = 'solved', excluding invalid folders).
  const allProblemRows = ctx.db
    .prepare(
      `SELECT p.id, p.status, p.group_rating, p.rel_path, p.catalogue_rating, c.rating AS cat_rating
       FROM problems p
       LEFT JOIN catalogue c ON p.contest_id = c.contest_id AND UPPER(p.idx) = c.problem_index;`
    )
    .all() as Array<{
    id: number
    status: string
    group_rating: number | null
    rel_path: string | null
    catalogue_rating: number | null
    cat_rating: number | null
  }>
  const trackedProblems = allProblemRows.filter((row) =>
    isTrackedProblemRow(row.group_rating, row.rel_path)
  )
  const trackedIds = new Set(trackedProblems.map((row) => row.id))
  const totalSolved = trackedProblems.filter((row) => row.status === 'solved').length

  // 2. Distinct attempted problems (for the >= 10 threshold & percentage).
  const attemptedIdSet = new Set<number>()
  for (const row of trackedProblems) {
    if (row.status === 'solved' || row.status === 'attempted') {
      attemptedIdSet.add(row.id)
    }
  }
  const sessionAttemptRows = ctx.db
    .prepare(
      `SELECT DISTINCT problem_id
       FROM session_problems
       WHERE outcome IN ('solved', 'attempted') AND outcome_at IS NOT NULL;`
    )
    .all() as Array<{ problem_id: number }>
  for (const row of sessionAttemptRows) {
    if (trackedIds.has(row.problem_id)) {
      attemptedIdSet.add(row.problem_id)
    }
  }
  const totalAttemptedProblems = attemptedIdSet.size

  const solvedOfAttemptedPercent =
    totalAttemptedProblems >= MIN_ATTEMPTED_FOR_PERCENTAGE
      ? Math.round((Math.min(totalSolved, totalAttemptedProblems) / totalAttemptedProblems) * 100)
      : null

  // 3. Total tracked time (sum of all time_segments).
  const segmentRows = ctx.db
    .prepare(
      `SELECT id, session_id, problem_id, started_at, ended_at, last_seen_at, edited
       FROM time_segments;`
    )
    .all() as unknown as RawTimeSegmentRow[]
  const allSegments: TimeSegmentRecord[] = segmentRows.map((row) => ({
    id: row.id,
    sessionId: row.session_id,
    problemId: row.problem_id,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    lastSeenAt: row.last_seen_at,
    edited: row.edited === 1
  }))
  const totalTrackedTimeMs = computeSessionActiveTimeMs(allSegments)

  // 4. Current and longest streak (reusing S4.1 computePracticeStreaks).
  const outcomeRows = ctx.db
    .prepare(
      `SELECT outcome, outcome_at
       FROM session_problems
       WHERE outcome IN ('solved', 'attempted') AND outcome_at IS NOT NULL;`
    )
    .all() as Array<{ outcome: SessionOutcome; outcome_at: string }>
  const outcomes: OutcomeEvent[] = outcomeRows.map((row) => ({
    outcome: row.outcome,
    outcomeAt: row.outcome_at
  }))
  const streaks = computePracticeStreaks(outcomes, nowMs, timeZone)

  // 5. Solved by rating (strictly folder rating group_rating when valid; no catalogue fallback for bands).
  const bucketCounts = new Map<number | null, number>()
  for (const row of trackedProblems) {
    if (row.status !== 'solved') continue
    const ratingKey =
      typeof row.group_rating === 'number' && isValidRating(row.group_rating)
        ? row.group_rating
        : null
    bucketCounts.set(ratingKey, (bucketCounts.get(ratingKey) ?? 0) + 1)
  }

  const solvedByRating: AnalyticsSolvedByRatingBucket[] = Array.from(bucketCounts.entries())
    .map(([rating, count]) => ({ rating, count }))
    .sort((a, b) => {
      if (a.rating === null && b.rating === null) return 0
      if (a.rating === null) return 1
      if (b.rating === null) return -1
      return a.rating - b.rating
    })

  // 6. Optional Codeforces contest rating (strictly separate from problem ratings).
  const cfHandle = options.cfHandle?.trim() ? options.cfHandle.trim() : null
  const cfContestRating = cfHandle ? ctx.submissions.getRatingSummary().currentRating : null

  const hasAnyData =
    totalSolved > 0 || totalAttemptedProblems > 0 || totalTrackedTimeMs > 0 || outcomes.length > 0

  return {
    timeZone,
    totalSolved,
    totalAttemptedProblems,
    solvedOfAttemptedPercent,
    minAttemptedForPercentage: MIN_ATTEMPTED_FOR_PERCENTAGE,
    totalTrackedTimeMs,
    currentStreak: streaks.currentStreak,
    longestStreak: streaks.longestStreak,
    isPracticedToday: streaks.isPracticedToday,
    solvedByRating,
    cfHandle,
    cfContestRating,
    hasAnyData
  }
}
