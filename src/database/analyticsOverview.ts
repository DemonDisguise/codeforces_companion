import {
  aggregateAnalyticsOverview,
  getSystemTimeZone,
  isTrackedProblemRow,
  type AnalyticsProblemRow,
  type AnalyticsSessionProblemRow,
  type AnalyticsSessionRow,
  type AnalyticsStatusHistoryRow,
  type AnalyticsVerdictCountRow,
  type Clock,
  type SessionOutcome,
  type SessionStatus,
  type TimeSegmentRecord
} from '../core'
import type { AnalyticsCfRatingPoint, AnalyticsOverview, AnalyticsRange } from '../shared/analytics'
import type { DatabaseContext } from './index'

export interface GetAnalyticsOverviewOptions {
  range: AnalyticsRange
  clock?: Clock
  timeZone?: string
  cfHandle?: string | null
}

interface RawProblemQueryRow {
  id: number
  key: string
  contest_id: number | null
  idx: string | null
  name: string | null
  catalogue_name: string | null
  group_rating: number | null
  catalogue_rating_col: number | null
  catalogue_rating: number | null
  catalogue_tags: string | null
  status: 'unreviewed' | 'todo' | 'attempted' | 'later' | 'solved'
  first_attempted_at: string | null
  last_attempted_at: string | null
  solved_at: string | null
}

interface RawProblemTagRow {
  problem_id: number
  tag: string
}

interface RawStatusHistoryRow {
  problem_id: number
  from_status: string | null
  to_status: string
  at: string
  reason: string
}

interface RawSessionRow {
  id: number
  started_at: string
  ended_at: string | null
  status: SessionStatus
  needs_recovery_decision: number
}

interface RawSessionProblemRow {
  session_id: number
  problem_id: number
  outcome: SessionOutcome
  outcome_at: string | null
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

interface RawRatingHistoryRow {
  contest_id: number
  contest_name: string
  rank: number
  old_rating: number
  new_rating: number
  rating_update_time: number
}

interface RawVerdictCountRow {
  verdict: string | null
  count: number
}

interface RawSyncMetaRow {
  last_synced_at: string | null
}

function parseCatalogueTagsJson(raw: string | null): string[] {
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    if (Array.isArray(parsed)) {
      return parsed.filter(
        (item): item is string => typeof item === 'string' && item.trim().length > 0
      )
    }
  } catch {
    // Ignore malformed JSON and fall back to empty tags.
  }
  return []
}

/**
 * Thin read-only SQLite query layer for Analytics v2.
 * Performs SELECT queries only and delegates all aggregation to `aggregateAnalyticsOverview`.
 */
export function getAnalyticsOverview(
  ctx: Pick<DatabaseContext, 'db'>,
  options: GetAnalyticsOverviewOptions
): AnalyticsOverview {
  const clock: Clock = options.clock ?? (() => Date.now())
  const nowMs = clock()
  const timeZone = options.timeZone ?? getSystemTimeZone()

  // 1. Problems joined with catalogue (for name, fallback rating, and cached tags).
  const rawProblems = (
    ctx.db
      .prepare(
        `SELECT
           p.id,
           p.key,
           p.contest_id,
           p.idx,
           p.name,
           c.name AS catalogue_name,
           p.group_rating,
           p.catalogue_rating AS catalogue_rating_col,
           c.rating AS catalogue_rating,
           c.tags AS catalogue_tags,
           p.status,
           p.rel_path,
           p.first_attempted_at,
           p.last_attempted_at,
           p.solved_at
         FROM problems p
         LEFT JOIN catalogue c
           ON p.contest_id = c.contest_id AND UPPER(p.idx) = c.problem_index;`
      )
      .all() as unknown as Array<RawProblemQueryRow & { rel_path: string | null }>
  ).filter((row) => isTrackedProblemRow(row.group_rating, row.rel_path))
  const trackedProblemIds = new Set(rawProblems.map((row) => row.id))

  // 2. Optional per-problem tags from problem_tags table (merged with catalogue.tags).
  const rawProblemTags = ctx.db
    .prepare('SELECT problem_id, tag FROM problem_tags;')
    .all() as unknown as RawProblemTagRow[]
  const extraTagsByProblem = new Map<number, string[]>()
  for (const row of rawProblemTags) {
    if (!row.tag || row.tag.trim().length === 0) continue
    const list = extraTagsByProblem.get(row.problem_id) ?? []
    list.push(row.tag.trim())
    extraTagsByProblem.set(row.problem_id, list)
  }

  const problems: AnalyticsProblemRow[] = rawProblems.map((row) => {
    const mergedTags = new Set<string>([
      ...parseCatalogueTagsJson(row.catalogue_tags),
      ...(extraTagsByProblem.get(row.id) ?? [])
    ])
    const catRating =
      typeof row.catalogue_rating === 'number' && Number.isFinite(row.catalogue_rating)
        ? row.catalogue_rating
        : typeof row.catalogue_rating_col === 'number' && Number.isFinite(row.catalogue_rating_col)
          ? row.catalogue_rating_col
          : null
    return {
      id: row.id,
      key: row.key,
      contestId: row.contest_id,
      idx: row.idx,
      name: row.name ?? row.catalogue_name ?? null,
      groupRating:
        typeof row.group_rating === 'number' && Number.isFinite(row.group_rating)
          ? row.group_rating
          : null,
      catalogueRating: catRating,
      status: row.status,
      firstAttemptedAt: row.first_attempted_at,
      lastAttemptedAt: row.last_attempted_at,
      solvedAt: row.solved_at,
      tags: Array.from(mergedTags)
    }
  })

  // 3. Status history (for Rematches won and Milestones).
  const rawHistory = ctx.db
    .prepare(
      `SELECT problem_id, from_status, to_status, at, reason
       FROM problem_status_history
       ORDER BY at ASC;`
    )
    .all() as unknown as RawStatusHistoryRow[]
  const statusHistory: AnalyticsStatusHistoryRow[] = rawHistory
    .filter((row) => trackedProblemIds.has(row.problem_id))
    .map((row) => ({
      problemId: row.problem_id,
      fromStatus: row.from_status,
      toStatus: row.to_status,
      at: row.at,
      reason: row.reason
    }))

  // 4. Practice sessions.
  const rawSessions = ctx.db
    .prepare(
      `SELECT id, started_at, ended_at, status, needs_recovery_decision
       FROM practice_sessions;`
    )
    .all() as unknown as RawSessionRow[]
  const sessions: AnalyticsSessionRow[] = rawSessions.map((row) => ({
    id: row.id,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    status: row.status,
    needsRecoveryDecision: row.needs_recovery_decision === 1
  }))

  // 5. Session problem outcomes.
  const rawSessionProblems = ctx.db
    .prepare(
      `SELECT session_id, problem_id, outcome, outcome_at
       FROM session_problems;`
    )
    .all() as unknown as RawSessionProblemRow[]
  const sessionProblems: AnalyticsSessionProblemRow[] = rawSessionProblems
    .filter((row) => trackedProblemIds.has(row.problem_id))
    .map((row) => ({
      sessionId: row.session_id,
      problemId: row.problem_id,
      outcome: row.outcome,
      outcomeAt: row.outcome_at
    }))

  // 6. Time segments.
  const rawSegments = ctx.db
    .prepare(
      `SELECT id, session_id, problem_id, started_at, ended_at, last_seen_at, edited
       FROM time_segments;`
    )
    .all() as unknown as RawTimeSegmentRow[]
  const timeSegments: TimeSegmentRecord[] = rawSegments.map((row) => ({
    id: row.id,
    sessionId: row.session_id,
    problemId: row.problem_id,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    lastSeenAt: row.last_seen_at,
    edited: row.edited === 1
  }))

  // 7. Optional Codeforces linked-handle data.
  const cfHandle = options.cfHandle?.trim() ? options.cfHandle.trim() : null
  let cfLastSyncedAt: string | null = null
  let cfRatingHistory: AnalyticsCfRatingPoint[] = []
  let cfVerdictCounts: AnalyticsVerdictCountRow[] = []

  if (cfHandle) {
    const syncRow = ctx.db
      .prepare('SELECT last_synced_at FROM sync_meta WHERE id = 1;')
      .get() as unknown as RawSyncMetaRow | undefined
    cfLastSyncedAt = syncRow?.last_synced_at ?? null

    const rawRatingRows = ctx.db
      .prepare(
        `SELECT contest_id, contest_name, rank, old_rating, new_rating, rating_update_time
         FROM rating_history
         ORDER BY rating_update_time ASC;`
      )
      .all() as unknown as RawRatingHistoryRow[]
    cfRatingHistory = rawRatingRows.map((row) => ({
      contestId: row.contest_id,
      contestName: row.contest_name,
      rank: row.rank,
      oldRating: row.old_rating,
      newRating: row.new_rating,
      ratingUpdateTime: row.rating_update_time
    }))

    const rawVerdicts = ctx.db
      .prepare(
        `SELECT verdict, COUNT(*) AS count
         FROM submissions
         GROUP BY verdict;`
      )
      .all() as unknown as RawVerdictCountRow[]
    cfVerdictCounts = rawVerdicts.map((row) => ({
      verdict: row.verdict,
      count: row.count
    }))
  }

  return aggregateAnalyticsOverview({
    range: options.range,
    nowMs,
    timeZone,
    problems,
    statusHistory,
    sessions,
    sessionProblems,
    timeSegments,
    cfHandle,
    cfLastSyncedAt,
    cfRatingHistory,
    cfVerdictCounts
  })
}
