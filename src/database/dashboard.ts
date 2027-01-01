import type { DatabaseSync } from 'node:sqlite'
import {
  compareProblemOrder,
  computeActiveTimeForLocalDate,
  computePracticeStreaks,
  computeSessionActiveTimeMs,
  getSystemTimeZone,
  isTrackedProblemRow,
  parseUtcMs,
  toLocalDateKey,
  toUtcIso,
  type Clock,
  type OutcomeEvent,
  type ProblemAttemptHistorySummary,
  type SessionOutcome,
  type SessionStatus,
  type TimeSegmentRecord
} from '../core'
import { buildProblemAttemptHistory, type RawProblemSessionRow } from '../core/session'
import type { ProblemStatus } from '../shared/ipc'
import type { DatabaseContext } from './index'

export interface DashboardUnfinishedSessionSummary {
  sessionId: number
  status: SessionStatus
  needsRecoveryDecision: boolean
  startedAt: string
  lastSeenAt: string
  doneCount: number
  totalCount: number
  activeTimeMs: number
  ratings: number[]
  currentProblemId: number | null
}

export interface DashboardPickUpItem {
  problemId: number
  displayId: string
  contestId: number | null
  idx: string | null
  name: string | null
  rating: number | null
  groupRating: number | null
  status: ProblemStatus
  relPath: string | null
  attempts: number
  lastAttemptAt: string | null
  firstAttemptedAt: string | null
  totalActiveTimeMs: number
  lastAttemptSource: 'session' | 'cf' | 'file' | null
}

export interface DashboardTodoRatingCount {
  rating: number
  count: number
}

export interface DashboardSummary {
  timeZone: string
  todayLocalDate: string
  solvedToday: number
  activeTimeTodayMs: number
  currentStreak: number
  longestStreak: number
  isPracticedToday: boolean
  unfinishedSession: DashboardUnfinishedSessionSummary | null
  pickUpList: DashboardPickUpItem[]
  todoCountsByRating: DashboardTodoRatingCount[]
  totalProblemCount: number
  totalTodoCount: number
}

export interface GetDashboardSummaryOptions {
  clock?: Clock
  timeZone?: string
  pickUpLimit?: number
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

interface AttemptedProblemRow {
  id: number
  key: string
  contest_id: number | null
  idx: string | null
  name: string | null
  status: ProblemStatus
  group_rating: number | null
  catalogue_rating_col: number | null
  rel_path: string | null
  solved_at: string | null
  first_attempted_at: string | null
  last_attempted_at: string | null
  created_at: string
  catalogue_name: string | null
  catalogue_rating: number | null
  dismissed_at: string | null
}

function mapSegmentRow(row: RawTimeSegmentRow): TimeSegmentRecord {
  return {
    id: row.id,
    sessionId: row.session_id,
    problemId: row.problem_id,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    lastSeenAt: row.last_seen_at,
    edited: row.edited === 1
  }
}

export function dismissAttemptedProblem(
  db: DatabaseSync,
  problemId: number,
  atIso: string = new Date().toISOString()
): { problemId: number; dismissedAt: string } {
  if (!Number.isInteger(problemId) || problemId <= 0) {
    throw new Error(`Invalid problem ID: ${String(problemId)}`)
  }
  const exists = db.prepare('SELECT id FROM problems WHERE id = ?;').get(problemId) as
    { id: number } | undefined
  if (!exists) {
    throw new Error(`Problem ${problemId} not found.`)
  }
  db.prepare(
    `INSERT INTO attempted_dismissals (problem_id, dismissed_at)
     VALUES (?, ?)
     ON CONFLICT(problem_id) DO UPDATE SET dismissed_at = excluded.dismissed_at;`
  ).run(problemId, atIso)
  return { problemId, dismissedAt: atIso }
}

/**
 * Computes the Dashboard summary strictly from SQLite + pure engine helpers.
 * Local dates use the provided timezone (default: system timezone).
 */
export function getDashboardSummary(
  ctx: Pick<DatabaseContext, 'db' | 'sessions'>,
  options: GetDashboardSummaryOptions = {}
): DashboardSummary {
  const clock: Clock = options.clock ?? (() => Date.now())
  const nowMs = clock()
  const timeZone = options.timeZone ?? getSystemTimeZone()
  const todayLocalDate = toLocalDateKey(nowMs, timeZone)
  const pickUpLimit = Math.max(1, Math.min(20, options.pickUpLimit ?? 5))

  // 1. Outcome events for streak & solved-today (from session_problems).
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

  let solvedToday = 0
  for (const row of outcomeRows) {
    if (row.outcome === 'solved' && toLocalDateKey(row.outcome_at, timeZone) === todayLocalDate) {
      solvedToday += 1
    }
  }

  // 2. Active time today (from time_segments with local-midnight splitting).
  const segmentRows = ctx.db
    .prepare(
      `SELECT id, session_id, problem_id, started_at, ended_at, last_seen_at, edited
       FROM time_segments;`
    )
    .all() as unknown as RawTimeSegmentRow[]
  const allSegments = segmentRows.map(mapSegmentRow)
  const activeTimeTodayMs = computeActiveTimeForLocalDate(allSegments, todayLocalDate, timeZone)

  // 3. Streaks (from computePracticeStreaks).
  const streaks = computePracticeStreaks(outcomes, nowMs, timeZone)

  // 4. Unfinished session summary (active or paused).
  const currentSession = ctx.sessions.getCurrentSession()
  let unfinishedSession: DashboardUnfinishedSessionSummary | null = null
  const ratingRowsSql = `SELECT COALESCE(c.rating, p.catalogue_rating, p.group_rating) AS effective_rating
           FROM problems p
           LEFT JOIN catalogue c ON c.contest_id = p.contest_id AND c.problem_index = UPPER(p.idx)
           WHERE p.id IN (`
  if (currentSession) {
    const doneCount = currentSession.queue.filter((item) => item.outcome !== 'pending').length
    const ratingSet = new Set<number>()
    if (currentSession.queue.length > 0) {
      const ids = currentSession.queue.map((q) => q.problemId)
      const placeholders = ids.map(() => '?').join(', ')
      const ratingRows = ctx.db.prepare(`${ratingRowsSql}${placeholders});`).all(...ids) as Array<{
        effective_rating: number | null
      }>
      for (const r of ratingRows) {
        if (typeof r.effective_rating === 'number' && Number.isFinite(r.effective_rating)) {
          ratingSet.add(r.effective_rating)
        }
      }
    }
    unfinishedSession = {
      sessionId: currentSession.session.id,
      status: currentSession.session.status,
      needsRecoveryDecision: currentSession.session.needsRecoveryDecision,
      startedAt: currentSession.session.startedAt,
      lastSeenAt: currentSession.session.lastSeenAt,
      doneCount,
      totalCount: currentSession.queue.length,
      activeTimeMs: computeSessionActiveTimeMs(currentSession.segments),
      ratings: Array.from(ratingSet).sort((a, b) => a - b),
      currentProblemId: currentSession.session.currentProblemId
    }
  }

  // 5. Problem counts & todo counts per effective rating (excluding invalid folders).
  const allProblemMetaRows = ctx.db
    .prepare(
      `SELECT p.id, p.status, p.group_rating, p.rel_path,
              COALESCE(c.rating, p.catalogue_rating, p.group_rating) AS effective_rating
       FROM problems p
       LEFT JOIN catalogue c ON c.contest_id = p.contest_id AND c.problem_index = UPPER(p.idx);`
    )
    .all() as Array<{
    id: number
    status: string
    group_rating: number | null
    rel_path: string | null
    effective_rating: number | null
  }>
  const trackedProblemMetaRows = allProblemMetaRows.filter((row) =>
    isTrackedProblemRow(row.group_rating, row.rel_path)
  )
  const totalProblemCount = trackedProblemMetaRows.length

  const todoByRatingMap = new Map<number, number>()
  let totalTodoCount = 0
  for (const row of trackedProblemMetaRows) {
    if (row.status !== 'todo') continue
    totalTodoCount += 1
    if (typeof row.effective_rating === 'number' && Number.isFinite(row.effective_rating)) {
      todoByRatingMap.set(
        row.effective_rating,
        (todoByRatingMap.get(row.effective_rating) ?? 0) + 1
      )
    }
  }
  const todoCountsByRating: DashboardTodoRatingCount[] = Array.from(todoByRatingMap.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([rating, count]) => ({ rating, count }))

  // 6. Pick up where you left off: attempted problems enriched with session attempt history
  //    (via buildProblemAttemptHistory) and CF submissions (read-only), filtered by dismissal rule.
  const attemptedRows = (
    ctx.db
      .prepare(
        `SELECT p.id, p.key, p.contest_id, p.idx, p.name, p.status, p.group_rating,
                p.catalogue_rating AS catalogue_rating_col,
                p.rel_path, p.solved_at, p.first_attempted_at, p.last_attempted_at, p.created_at,
                c.name AS catalogue_name, c.rating AS catalogue_rating,
                ad.dismissed_at
         FROM problems p
         LEFT JOIN catalogue c ON c.contest_id = p.contest_id AND c.problem_index = UPPER(p.idx)
         LEFT JOIN attempted_dismissals ad ON ad.problem_id = p.id
         WHERE p.status = 'attempted';`
      )
      .all() as unknown as AttemptedProblemRow[]
  ).filter((row) => isTrackedProblemRow(row.group_rating, row.rel_path))

  const sessionRowsByProblem = new Map<number, RawProblemSessionRow[]>()
  const segmentsByProblem = new Map<number, TimeSegmentRecord[]>()
  const cfStatsByKey = new Map<string, { attempts: number; lastAttemptAt: string | null }>()

  if (attemptedRows.length > 0) {
    const ids = attemptedRows.map((r) => r.id)
    const placeholders = ids.map(() => '?').join(', ')

    const allSessionRows = ctx.db
      .prepare(
        `SELECT sp.problem_id AS problemId,
                ps.id AS sessionId, ps.started_at AS startedAt, ps.ended_at AS endedAt,
                ps.status AS status, sp.outcome AS outcome, sp.outcome_at AS outcomeAt
         FROM session_problems sp
         JOIN practice_sessions ps ON ps.id = sp.session_id
         WHERE sp.problem_id IN (${placeholders})
         ORDER BY ps.started_at ASC, ps.id ASC;`
      )
      .all(...ids) as unknown as Array<RawProblemSessionRow & { problemId: number }>

    for (const row of allSessionRows) {
      const list = sessionRowsByProblem.get(row.problemId)
      if (list) {
        list.push(row)
      } else {
        sessionRowsByProblem.set(row.problemId, [row])
      }
    }

    for (const seg of allSegments) {
      if (seg.problemId === null) continue
      const list = segmentsByProblem.get(seg.problemId)
      if (list) {
        list.push(seg)
      } else {
        segmentsByProblem.set(seg.problemId, [seg])
      }
    }

    const cfKeys = attemptedRows
      .filter((r) => r.contest_id !== null && r.idx !== null)
      .map((r) => `${r.contest_id}:${r.idx}`)
    if (cfKeys.length > 0) {
      const subRows = ctx.db
        .prepare(
          `SELECT contest_id, problem_index, COUNT(*) AS attempts, MAX(creation_time) AS max_ts
           FROM submissions
           WHERE contest_id IS NOT NULL AND problem_index IS NOT NULL
           GROUP BY contest_id, problem_index;`
        )
        .all() as Array<{
        contest_id: number
        problem_index: string
        attempts: number
        max_ts: number | null
      }>
      for (const row of subRows) {
        const key = `${row.contest_id}:${row.problem_index.toUpperCase()}`
        cfStatsByKey.set(key, {
          attempts: row.attempts,
          lastAttemptAt:
            typeof row.max_ts === 'number' && Number.isFinite(row.max_ts)
              ? toUtcIso(row.max_ts * 1000)
              : null
        })
      }
    }
  }

  const candidates: Array<{
    item: DashboardPickUpItem
    sortTsMs: number
    hasRecordedAttempt: boolean
  }> = []

  for (const row of attemptedRows) {
    const history: ProblemAttemptHistorySummary = buildProblemAttemptHistory(
      row.id,
      row.solved_at,
      sessionRowsByProblem.get(row.id) ?? [],
      segmentsByProblem.get(row.id) ?? []
    )
    const cfKey =
      row.contest_id !== null && row.idx !== null
        ? `${row.contest_id}:${row.idx.toUpperCase()}`
        : null
    const cfStat = cfKey ? cfStatsByKey.get(cfKey) : undefined

    const sessionLastMs =
      history.mostRecentAttemptAt !== null ? parseUtcMs(history.mostRecentAttemptAt) : null
    const cfLastMs = cfStat?.lastAttemptAt ? parseUtcMs(cfStat.lastAttemptAt) : null

    let lastAttemptAt: string | null = null
    let lastAttemptSource: 'session' | 'cf' | 'file' | null = null
    let lastAttemptMs: number | null = null

    if (sessionLastMs !== null && (cfLastMs === null || sessionLastMs >= cfLastMs)) {
      lastAttemptAt = history.mostRecentAttemptAt
      lastAttemptSource = 'session'
      lastAttemptMs = sessionLastMs
    } else if (cfLastMs !== null && cfStat?.lastAttemptAt) {
      lastAttemptAt = cfStat.lastAttemptAt
      lastAttemptSource = 'cf'
      lastAttemptMs = cfLastMs
    }

    // Dismissal rule: hide if dismissed_at >= most recent recorded attempt timestamp.
    // Reappears automatically when a newer attempt occurs (lastAttemptMs > dismissedAtMs).
    if (row.dismissed_at !== null) {
      const dismissedMs = parseUtcMs(row.dismissed_at)
      if (lastAttemptMs === null || lastAttemptMs <= dismissedMs) {
        continue
      }
    }

    const attempts = Math.max(history.attemptCount, cfStat?.attempts ?? 0)
    const fallbackMs = parseUtcMs(row.last_attempted_at ?? row.created_at)
    const displayId =
      row.contest_id !== null && row.idx !== null ? `${row.contest_id}${row.idx}` : row.key

    candidates.push({
      item: {
        problemId: row.id,
        displayId,
        contestId: row.contest_id,
        idx: row.idx,
        name: row.catalogue_name ?? row.name ?? null,
        rating: row.catalogue_rating ?? row.catalogue_rating_col ?? row.group_rating ?? null,
        groupRating: row.group_rating,
        status: row.status,
        relPath: row.rel_path,
        attempts,
        lastAttemptAt: lastAttemptAt ?? row.last_attempted_at,
        firstAttemptedAt: history.firstAttemptedAt ?? row.first_attempted_at,
        totalActiveTimeMs: history.totalActiveTimeMs,
        lastAttemptSource: lastAttemptSource ?? (row.rel_path ? 'file' : null)
      },
      sortTsMs: lastAttemptMs ?? fallbackMs,
      hasRecordedAttempt: lastAttemptMs !== null
    })
  }

  // Tie-breaking order for Dashboard pick-up list: most recent attempt first.
  candidates.sort((a, b) => {
    if (a.hasRecordedAttempt !== b.hasRecordedAttempt) {
      return a.hasRecordedAttempt ? -1 : 1
    }
    if (b.sortTsMs !== a.sortTsMs) {
      return b.sortTsMs - a.sortTsMs
    }
    if (b.item.attempts !== a.item.attempts) {
      return b.item.attempts - a.item.attempts
    }
    return compareProblemOrder(
      {
        contestId: a.item.contestId,
        idx: a.item.idx,
        key: a.item.displayId
      },
      {
        contestId: b.item.contestId,
        idx: b.item.idx,
        key: b.item.displayId
      }
    )
  })

  return {
    timeZone,
    todayLocalDate,
    solvedToday,
    activeTimeTodayMs,
    currentStreak: streaks.currentStreak,
    longestStreak: streaks.longestStreak,
    isPracticedToday: streaks.isPracticedToday,
    unfinishedSession,
    pickUpList: candidates.slice(0, pickUpLimit).map((c) => c.item),
    todoCountsByRating,
    totalProblemCount,
    totalTodoCount
  }
}

export interface ReminderPracticeStatus {
  practisedToday: boolean
  waitingAttemptedCount: number
}

/**
 * Reuses Dashboard's exact "solved today", outcome-day, and active-time definitions
 * for the daily reminder skip check, plus the count of tracked attempted problems waiting.
 */
export function getReminderPracticeStatus(
  ctx: Pick<DatabaseContext, 'db' | 'sessions'>,
  options: Pick<GetDashboardSummaryOptions, 'clock' | 'timeZone'> = {}
): ReminderPracticeStatus {
  const summary = getDashboardSummary(ctx, options)
  const attemptedRows = ctx.db
    .prepare(
      `SELECT group_rating, rel_path
       FROM problems
       WHERE status = 'attempted';`
    )
    .all() as Array<{ group_rating: number | null; rel_path: string | null }>
  const waitingAttemptedCount = attemptedRows.filter((row) =>
    isTrackedProblemRow(row.group_rating, row.rel_path)
  ).length

  return {
    practisedToday:
      summary.isPracticedToday || summary.solvedToday > 0 || summary.activeTimeTodayMs > 0,
    waitingAttemptedCount
  }
}
