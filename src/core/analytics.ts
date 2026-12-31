import type {
  AnalyticsAgeBucket,
  AnalyticsCfRankBand,
  AnalyticsCfRatingPoint,
  AnalyticsCfSection,
  AnalyticsCfVerdictBucket,
  AnalyticsConsistency,
  AnalyticsDailyMinutes,
  AnalyticsHeatmapCell,
  AnalyticsHourBucket,
  AnalyticsMedianTimeByBand,
  AnalyticsMilestone,
  AnalyticsNextMove,
  AnalyticsOverview,
  AnalyticsPersonalRecords,
  AnalyticsRange,
  AnalyticsRatingBandRow,
  AnalyticsRematchesWon,
  AnalyticsRematchItem,
  AnalyticsStuckItem,
  AnalyticsTagStat,
  AnalyticsThenVsNow,
  AnalyticsThenVsNowRow,
  AnalyticsTrackedSuccessRate,
  AnalyticsWeekdayBucket,
  AnalyticsWhereToFocus,
  NextMoveMessage
} from '../shared/analytics'
import { ANALYTICS_CONFIG, CODEFORCES_RANK_BANDS } from './analyticsConfig'
import { isValidRating } from './ratingFolder'
import {
  computeActiveTimeForLocalDate,
  computePracticeStreaks,
  computeSessionActiveTimeMs,
  getSystemTimeZone,
  parseUtcMs,
  toLocalDateKey,
  type OutcomeEvent,
  type SessionOutcome,
  type SessionStatus,
  type TimeSegmentRecord
} from './session'

const MS_PER_DAY = 24 * 60 * 60 * 1000
const WEEKDAY_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const

export interface AnalyticsProblemRow {
  id: number
  key: string
  contestId: number | null
  idx: string | null
  name: string | null
  /** Folder rating (e.g. 800, 850, 900). Preferred for band charts and next-move rules. */
  groupRating: number | null
  /** Catalogue problem rating (COALESCE(problems.catalogue_rating, catalogue.rating)). Null if unrated. */
  catalogueRating: number | null
  status: 'unreviewed' | 'todo' | 'attempted' | 'later' | 'solved'
  firstAttemptedAt: string | null
  lastAttemptedAt: string | null
  solvedAt: string | null
  /** Deduplicated tags from catalogue.tags merged with problem_tags. */
  tags: string[]
}

export interface AnalyticsStatusHistoryRow {
  problemId: number
  fromStatus: string | null
  toStatus: string
  at: string
  reason: string
}

export interface AnalyticsSessionRow {
  id: number
  startedAt: string
  endedAt: string | null
  status: SessionStatus
  needsRecoveryDecision: boolean
}

export interface AnalyticsSessionProblemRow {
  sessionId: number
  problemId: number
  outcome: SessionOutcome
  outcomeAt: string | null
}

export interface AnalyticsVerdictCountRow {
  verdict: string | null
  count: number
}

export interface AnalyticsRawInput {
  range: AnalyticsRange
  nowMs: number
  timeZone?: string
  problems: AnalyticsProblemRow[]
  statusHistory: AnalyticsStatusHistoryRow[]
  sessions: AnalyticsSessionRow[]
  sessionProblems: AnalyticsSessionProblemRow[]
  timeSegments: TimeSegmentRecord[]
  cfHandle: string | null
  cfLastSyncedAt: string | null
  cfRatingHistory: AnalyticsCfRatingPoint[]
  cfVerdictCounts: AnalyticsVerdictCountRow[]
}

/**
 * Clamps a numeric problem rating to the valid display range [800, 3500].
 */
export function formatDisplayRating(rating: number): number {
  if (!Number.isFinite(rating)) return ANALYTICS_CONFIG.minDisplayRating
  const rounded = Math.round(rating)
  if (rounded < ANALYTICS_CONFIG.minDisplayRating) return ANALYTICS_CONFIG.minDisplayRating
  if (rounded > ANALYTICS_CONFIG.maxDisplayRating) return ANALYTICS_CONFIG.maxDisplayRating
  return rounded
}

/**
 * Returns the next higher valid rating band from the user's actual sorted folder ladder.
 * If no higher valid folder exists, returns current + 100 capped at 3500.
 */
export function getNextBandInLadder(currentRating: number, ladder: readonly number[]): number {
  const sorted = Array.from(new Set(ladder))
    .filter((n) => isValidRating(n))
    .sort((a, b) => a - b)
  for (const band of sorted) {
    if (band > currentRating) return band
  }
  return Math.min(
    ANALYTICS_CONFIG.maxDisplayRating,
    currentRating + ANALYTICS_CONFIG.defaultNextBandStep
  )
}

/**
 * Returns the previous lower rating band from the user's actual sorted folder ladder, or null if none.
 */
export function getPreviousBandInLadder(
  currentRating: number,
  ladder: readonly number[]
): number | null {
  const sorted = Array.from(new Set(ladder))
    .filter((n) => Number.isFinite(n))
    .sort((a, b) => b - a)
  for (const band of sorted) {
    if (band < currentRating) return band
  }
  return null
}

/**
 * Computes the median of a numeric array, or null for an empty array.
 */
export function computeMedian(values: readonly number[]): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  if (sorted.length % 2 === 1) {
    return sorted[mid]
  }
  return (sorted[mid - 1] + sorted[mid]) / 2
}

/**
 * Resolves the Codeforces contest rank band for a given rating.
 */
export function getCodeforcesRankForRating(rating: number): AnalyticsCfRankBand {
  for (const band of CODEFORCES_RANK_BANDS) {
    if (band.maxRating === null || rating <= band.maxRating) {
      return band
    }
  }
  return CODEFORCES_RANK_BANDS[CODEFORCES_RANK_BANDS.length - 1]
}

/**
 * Resolves the next higher Codeforces contest rank band, or null if already Legendary Grandmaster.
 */
export function getNextCodeforcesRank(rating: number): AnalyticsCfRankBand | null {
  for (const band of CODEFORCES_RANK_BANDS) {
    if (band.minRating > rating) {
      return band
    }
  }
  return null
}

/**
 * Formats a Codeforces verdict code into a calm, readable label.
 */
export function formatVerdictLabel(verdict: string | null): string {
  if (!verdict) return 'Unknown'
  switch (verdict) {
    case 'OK':
      return 'Accepted (OK)'
    case 'WRONG_ANSWER':
      return 'Wrong Answer'
    case 'TIME_LIMIT_EXCEEDED':
      return 'Time Limit'
    case 'MEMORY_LIMIT_EXCEEDED':
      return 'Memory Limit'
    case 'RUNTIME_ERROR':
      return 'Runtime Error'
    case 'COMPILATION_ERROR':
      return 'Compile Error'
    case 'SKIPPED':
      return 'Skipped'
    case 'CHALLENGED':
      return 'Hacked'
    default:
      return verdict
        .toLowerCase()
        .replace(/_/g, ' ')
        .replace(/\b\w/g, (ch) => ch.toUpperCase())
  }
}

/**
 * Returns local date string shifted by `offsetDays` from a `YYYY-MM-DD` local date key.
 * Uses UTC calendar arithmetic on the date components so DST transitions never skip or duplicate a day.
 */
function shiftLocalDateKey(dateKey: string, offsetDays: number): string {
  const [y, m, d] = dateKey.split('-').map((n) => Number.parseInt(n, 10))
  const dt = new Date(Date.UTC(y, m - 1, d + offsetDays))
  const year = dt.getUTCFullYear()
  const month = String(dt.getUTCMonth() + 1).padStart(2, '0')
  const day = String(dt.getUTCDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

/**
 * Returns the Monday-based day-of-week index (0 = Monday ... 6 = Sunday) for a `YYYY-MM-DD` local date key.
 */
function getMondayBasedDayOfWeek(dateKey: string): number {
  const [y, m, d] = dateKey.split('-').map((n) => Number.parseInt(n, 10))
  const utcDay = new Date(Date.UTC(y, m - 1, d)).getUTCDay() // 0 = Sun, 1 = Mon ... 6 = Sat
  return (utcDay + 6) % 7
}

/**
 * Returns the local hour (0..23) of a UTC millisecond timestamp in the given IANA time zone.
 */
export function getLocalHour(utcMs: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(new Date(utcMs))
  const hourPart = parts.find((p) => p.type === 'hour')?.value ?? '0'
  const hour = Number.parseInt(hourPart, 10)
  return Number.isFinite(hour) ? hour % 24 : 0
}

/**
 * Whole-day calendar difference between two YYYY-MM-DD keys (b - a).
 */
function diffLocalDateKeys(a: string, b: string): number {
  const [ay, am, ad] = a.split('-').map((n) => Number.parseInt(n, 10))
  const [by, bm, bd] = b.split('-').map((n) => Number.parseInt(n, 10))
  return Math.round((Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad)) / MS_PER_DAY)
}

function getHeatmapLevel(count: number): 0 | 1 | 2 | 3 | 4 {
  const [t1, t2, t3, t4] = ANALYTICS_CONFIG.heatmapThresholds
  if (count >= t4) return 4
  if (count >= t3) return 3
  if (count >= t2) return 2
  if (count >= t1) return 1
  return 0
}

function isWithinRange(outcomeMs: number, nowMs: number, range: AnalyticsRange): boolean {
  if (range === 'all') return true
  const cutoffMs = nowMs - range * MS_PER_DAY
  return outcomeMs >= cutoffMs && outcomeMs <= nowMs
}

function isTrackedOutcome(
  row: AnalyticsSessionProblemRow
): row is AnalyticsSessionProblemRow & { outcome: 'solved' | 'attempted'; outcomeAt: string } {
  // Tracked outcomes definition: ONLY `session_problems` outcomes of 'solved' and 'attempted'.
  // 'pending', 'skipped', and 'later' are intentionally excluded ('later' means "not now", not failure).
  return (
    (row.outcome === 'solved' || row.outcome === 'attempted') &&
    typeof row.outcomeAt === 'string' &&
    row.outcomeAt.length > 0
  )
}

function computeNextMove(params: {
  pausedSessionExists: boolean
  attemptedProblemsCount: number
  oldestAttemptedAgeDays: number | null
  trackedOutcomes: Array<{
    problemId: number
    outcome: 'solved' | 'attempted'
    outcomeMs: number
    folderRating: number | null
  }>
  bandLadder: number[]
  allTimeTagStats: AnalyticsTagStat[]
  hasCachedTags: boolean
  todayTrackedCount: number
  nowMs: number
}): AnalyticsNextMove {
  const candidates: NextMoveMessage[] = []
  const cfg = ANALYTICS_CONFIG

  // Rule 1: Paused session exists.
  if (params.pausedSessionExists) {
    candidates.push({
      ruleId: 'paused_session',
      text: 'Resume your paused session.',
      tone: 'action'
    })
  }

  // Rule 2: Waiting attempted problems.
  if (
    params.attemptedProblemsCount >= cfg.waitingAttemptedCountThreshold ||
    (params.oldestAttemptedAgeDays !== null &&
      params.oldestAttemptedAgeDays >= cfg.waitingAttemptedAgeDays)
  ) {
    const noun = params.attemptedProblemsCount === 1 ? 'problem is' : 'problems are'
    if (params.oldestAttemptedAgeDays !== null) {
      const dayLabel = params.oldestAttemptedAgeDays === 1 ? 'day' : 'days'
      candidates.push({
        ruleId: 'waiting_problems',
        text: `${params.attemptedProblemsCount} attempted ${noun} waiting, the oldest for ${params.oldestAttemptedAgeDays} ${dayLabel}.`,
        tone: 'action'
      })
    } else {
      candidates.push({
        ruleId: 'waiting_problems',
        text: `${params.attemptedProblemsCount} attempted ${noun} waiting.`,
        tone: 'action'
      })
    }
  }

  // Group tracked outcomes (solved/attempted only) by folder rating (`groupRating`).
  const recent30dCutoffMs = params.nowMs - cfg.readyNextBandWindowDays * MS_PER_DAY
  const roughPatchCutoffMs = params.nowMs - cfg.roughPatchWindowDays * MS_PER_DAY

  const recent30dByBand = new Map<
    number,
    Array<{ outcome: 'solved' | 'attempted'; outcomeMs: number }>
  >()
  const roughPatchWindowByBand = new Map<
    number,
    Array<{ outcome: 'solved' | 'attempted'; outcomeMs: number }>
  >()

  for (const ev of params.trackedOutcomes) {
    if (ev.folderRating === null) continue
    if (ev.outcomeMs >= recent30dCutoffMs && ev.outcomeMs <= params.nowMs) {
      const arr = recent30dByBand.get(ev.folderRating) ?? []
      arr.push({ outcome: ev.outcome, outcomeMs: ev.outcomeMs })
      recent30dByBand.set(ev.folderRating, arr)
    }
    if (ev.outcomeMs >= roughPatchCutoffMs && ev.outcomeMs <= params.nowMs) {
      const arr = roughPatchWindowByBand.get(ev.folderRating) ?? []
      arr.push({ outcome: ev.outcome, outcomeMs: ev.outcomeMs })
      roughPatchWindowByBand.set(ev.folderRating, arr)
    }
  }

  // Rule 3: Ready for next band (band with the most tracked outcomes in last 30d; >=10 outcomes & >=8 of last 10 solved).
  let topBand: number | null = null
  let topBandOutcomes: Array<{ outcome: 'solved' | 'attempted'; outcomeMs: number }> = []
  for (const [band, list] of recent30dByBand.entries()) {
    if (
      list.length > topBandOutcomes.length ||
      (list.length === topBandOutcomes.length && topBand !== null && band > topBand)
    ) {
      topBand = band
      topBandOutcomes = list
    }
  }
  if (topBand !== null && topBandOutcomes.length >= cfg.readyNextBandMinOutcomes) {
    const sorted = [...topBandOutcomes].sort((a, b) => a.outcomeMs - b.outcomeMs)
    const lastWindow = sorted.slice(-cfg.readyNextBandRecentWindow)
    const solvedInWindow = lastWindow.filter((item) => item.outcome === 'solved').length
    if (solvedInWindow >= cfg.readyNextBandSolvedThreshold) {
      const nextBand = getNextBandInLadder(topBand, params.bandLadder)
      candidates.push({
        ruleId: 'ready_next_band',
        text: `${solvedInWindow} of your last ${cfg.readyNextBandRecentWindow} at ${formatDisplayRating(topBand)} were solved. Try a few ${formatDisplayRating(nextBand)}s.`,
        tone: 'positive'
      })
    }
  }

  // Rule 4: Rough patch (stale-rule guard: only bands with tracked outcomes in the last 30 days).
  // Evaluate bands in descending order of recent outcome count so the most active struggling band wins.
  const activeBands = Array.from(roughPatchWindowByBand.entries()).sort((a, b) => {
    if (b[1].length !== a[1].length) return b[1].length - a[1].length
    return b[0] - a[0]
  })
  for (const [band, list] of activeBands) {
    if (list.length < cfg.roughPatchRecentWindow) continue
    const sorted = [...list].sort((a, b) => a.outcomeMs - b.outcomeMs)
    const lastWindow = sorted.slice(-cfg.roughPatchRecentWindow)
    const solvedInWindow = lastWindow.filter((item) => item.outcome === 'solved').length
    if (solvedInWindow <= cfg.roughPatchMaxSolved) {
      const lowerBand = getPreviousBandInLadder(band, params.bandLadder)
      const bandLabel = formatDisplayRating(band)
      if (lowerBand !== null) {
        candidates.push({
          ruleId: 'rough_patch',
          text: `The last few at ${bandLabel} were tough (${solvedInWindow} of ${cfg.roughPatchRecentWindow} solved). A few ${formatDisplayRating(lowerBand)}s can rebuild momentum, or read the editorial sooner and note what you missed.`,
          tone: 'neutral'
        })
      } else {
        candidates.push({
          ruleId: 'rough_patch',
          text: `The last few at ${bandLabel} were tough (${solvedInWindow} of ${cfg.roughPatchRecentWindow} solved). Consider reading the editorial sooner and noting what you missed.`,
          tone: 'neutral'
        })
      }
      break
    }
  }

  // Rule 5: Weak tag (all-time data from tracked `session_problems` solved/attempted outcomes only).
  // Labelled "all time" explicitly so the user understands the window.
  if (params.hasCachedTags) {
    const weakCandidates = params.allTimeTagStats
      .filter((t) => t.isWeak)
      .sort((a, b) => {
        if (a.solveRate !== b.solveRate) return a.solveRate - b.solveRate
        return b.tried - a.tried
      })
    if (weakCandidates.length > 0) {
      const worst = weakCandidates[0]
      candidates.push({
        ruleId: 'weak_tag',
        text: `${worst.tag} (all time): ${worst.solved} solved of ${worst.tried} tried.`,
        tone: 'neutral'
      })
    }
  }

  // Rule 6: Nothing logged today (neutral, never guilt-trips or mentions a broken streak).
  if (params.trackedOutcomes.length > 0 && params.todayTrackedCount === 0) {
    candidates.push({
      ruleId: 'nothing_today',
      text: 'Nothing logged today yet.',
      tone: 'neutral'
    })
  }

  // Rule 7: New user with no tracked history.
  if (params.trackedOutcomes.length === 0) {
    const lowestBand =
      params.bandLadder.length > 0 ? formatDisplayRating(params.bandLadder[0]) : null
    candidates.push({
      ruleId: 'new_user',
      text:
        lowestBand !== null
          ? `Pick a problem from your lowest rating folder (${lowestBand}) to start.`
          : 'Pick a problem from your lowest rating folder to start.',
      tone: 'neutral'
    })
  }

  if (candidates.length === 0) {
    return {
      primary: {
        ruleId: 'nothing_today',
        text: 'Session activity logged today. Keep working at your own pace.',
        tone: 'positive'
      },
      secondary: []
    }
  }

  return {
    primary: candidates[0],
    secondary: candidates.slice(1, 1 + cfg.maxNextMoveSecondaryLines)
  }
}

function buildTagStats(
  trackedOutcomes: Array<{ problemId: number; outcome: 'solved' | 'attempted' }>,
  problemById: Map<number, AnalyticsProblemRow>
): AnalyticsTagStat[] {
  // Uses tracked outcomes (`session_problems` solved/attempted only) — excludes pending/skipped/later and un-tracked imports.
  const tagMap = new Map<string, { solved: number; tried: number }>()
  for (const ev of trackedOutcomes) {
    const problem = problemById.get(ev.problemId)
    if (!problem || problem.tags.length === 0) continue
    for (const tag of problem.tags) {
      const current = tagMap.get(tag) ?? { solved: 0, tried: 0 }
      current.tried += 1
      if (ev.outcome === 'solved') current.solved += 1
      tagMap.set(tag, current)
    }
  }
  const results: AnalyticsTagStat[] = []
  for (const [tag, counts] of tagMap.entries()) {
    const solveRate = counts.tried > 0 ? counts.solved / counts.tried : 0
    const isWeak =
      counts.tried >= ANALYTICS_CONFIG.weakTagMinAttempts &&
      solveRate <= ANALYTICS_CONFIG.weakTagMaxSolveRate
    results.push({
      tag,
      solved: counts.solved,
      tried: counts.tried,
      solveRate,
      isWeak
    })
  }
  return results.sort((a, b) => {
    if (b.tried !== a.tried) return b.tried - a.tried
    return a.tag.localeCompare(b.tag)
  })
}

function computeRematchesWon(
  problems: AnalyticsProblemRow[],
  statusHistory: AnalyticsStatusHistoryRow[],
  trackedOutcomes: Array<{ problemId: number; outcome: 'solved' | 'attempted'; outcomeMs: number }>
): AnalyticsRematchesWon {
  const historyByProblem = new Map<number, AnalyticsStatusHistoryRow[]>()
  for (const row of statusHistory) {
    const list = historyByProblem.get(row.problemId) ?? []
    list.push(row)
    historyByProblem.set(row.problemId, list)
  }

  const trackedAttemptMsByProblem = new Map<number, number>()
  const trackedSolveMsByProblem = new Map<number, number>()
  for (const ev of trackedOutcomes) {
    if (ev.outcome === 'attempted') {
      const prev = trackedAttemptMsByProblem.get(ev.problemId)
      if (prev === undefined || ev.outcomeMs < prev) {
        trackedAttemptMsByProblem.set(ev.problemId, ev.outcomeMs)
      }
    } else if (ev.outcome === 'solved') {
      const prev = trackedSolveMsByProblem.get(ev.problemId)
      if (prev === undefined || ev.outcomeMs < prev) {
        trackedSolveMsByProblem.set(ev.problemId, ev.outcomeMs)
      }
    }
  }

  const rematches: AnalyticsRematchItem[] = []

  for (const problem of problems) {
    const history = (historyByProblem.get(problem.id) ?? []).sort(
      (a, b) => parseUtcMs(a.at) - parseUtcMs(b.at)
    )

    // Determine whether there was ever a real `attempted` entry before a `solved` transition.
    // Match `toStatus === 'attempted'` only (not `fromStatus === 'attempted'` on a later solved row).
    const realHistoryAttempt = history.find(
      (h) => h.toStatus === 'attempted' && h.reason !== 'import'
    )
    const anyHistoryAttempt = history.find(
      (h) => h.toStatus === 'attempted' || h.fromStatus === 'attempted'
    )
    const importAttempt = history.find((h) => h.toStatus === 'attempted' && h.reason === 'import')
    const trackedAttemptMs = trackedAttemptMsByProblem.get(problem.id) ?? null

    // Find solve timestamp.
    const solvedHistoryEntry = history.find(
      (h) => h.toStatus === 'solved' && h.fromStatus === 'attempted'
    )
    const anySolvedHistory = history.find((h) => h.toStatus === 'solved')
    const solvedAt =
      solvedHistoryEntry?.at ??
      (trackedSolveMsByProblem.has(problem.id)
        ? new Date(trackedSolveMsByProblem.get(problem.id)!).toISOString()
        : null) ??
      anySolvedHistory?.at ??
      problem.solvedAt

    if (
      problem.status !== 'solved' &&
      !solvedHistoryEntry &&
      !trackedSolveMsByProblem.has(problem.id)
    ) {
      continue
    }
    if (!solvedAt) continue
    const solvedMs = parseUtcMs(solvedAt)
    if (!Number.isFinite(solvedMs)) continue

    // Check if this problem genuinely went Attempted -> Solved.
    const hadPriorAttempt =
      trackedAttemptMs !== null ||
      realHistoryAttempt !== undefined ||
      anyHistoryAttempt !== undefined ||
      (problem.firstAttemptedAt !== null && parseUtcMs(problem.firstAttemptedAt) < solvedMs)

    if (!hadPriorAttempt) continue

    // Real first attempt timestamp excludes imported attempt timestamps.
    const candidateRealAttemptMs: number[] = []
    if (trackedAttemptMs !== null && trackedAttemptMs <= solvedMs) {
      candidateRealAttemptMs.push(trackedAttemptMs)
    }
    if (realHistoryAttempt && parseUtcMs(realHistoryAttempt.at) <= solvedMs) {
      candidateRealAttemptMs.push(parseUtcMs(realHistoryAttempt.at))
    }
    if (problem.firstAttemptedAt !== null) {
      const firstMs = parseUtcMs(problem.firstAttemptedAt)
      const matchesImportTimestamp =
        importAttempt !== undefined && Math.abs(parseUtcMs(importAttempt.at) - firstMs) < 1000
      if (!matchesImportTimestamp && firstMs <= solvedMs && Number.isFinite(firstMs)) {
        candidateRealAttemptMs.push(firstMs)
      }
    }

    if (candidateRealAttemptMs.length > 0) {
      const firstRealMs = Math.min(...candidateRealAttemptMs)
      const daysToSolve = Math.max(0, Math.round(((solvedMs - firstRealMs) / MS_PER_DAY) * 10) / 10)
      rematches.push({
        problemId: problem.id,
        key: problem.key,
        name: problem.name,
        daysToSolve,
        solvedAt,
        isRealAttemptTime: true
      })
    } else {
      // Imported attempt moved to solved: counted in total, unknown days, excluded from median.
      rematches.push({
        problemId: problem.id,
        key: problem.key,
        name: problem.name,
        daysToSolve: null,
        solvedAt,
        isRealAttemptTime: false
      })
    }
  }

  rematches.sort((a, b) => parseUtcMs(b.solvedAt) - parseUtcMs(a.solvedAt))
  const realDays = rematches
    .filter((r): r is AnalyticsRematchItem & { daysToSolve: number } => r.daysToSolve !== null)
    .map((r) => r.daysToSolve)

  return {
    totalCount: rematches.length,
    realAttemptCount: realDays.length,
    medianDays: computeMedian(realDays),
    recent: rematches.slice(0, ANALYTICS_CONFIG.maxRematchRecentItems)
  }
}

function buildConsistency(params: {
  trackedOutcomes: Array<{ outcome: 'solved' | 'attempted'; outcomeAt: string; outcomeMs: number }>
  rangeTrackedOutcomes: Array<{
    outcome: 'solved' | 'attempted'
    outcomeAt: string
    outcomeMs: number
  }>
  todayLocalDate: string
  nowMs: number
  timeZone: string
}): AnalyticsConsistency {
  const weeks = ANALYTICS_CONFIG.heatmapWeeks
  const todayDow = getMondayBasedDayOfWeek(params.todayLocalDate) // 0=Mon..6=Sun
  const currentWeekMonday = shiftLocalDateKey(params.todayLocalDate, -todayDow)
  const startDate = shiftLocalDateKey(currentWeekMonday, -(weeks - 1) * 7)

  const solvedPerDay = new Map<string, number>()
  for (const ev of params.trackedOutcomes) {
    if (ev.outcome !== 'solved') continue
    const dayKey = toLocalDateKey(ev.outcomeAt, params.timeZone)
    solvedPerDay.set(dayKey, (solvedPerDay.get(dayKey) ?? 0) + 1)
  }

  const heatmapCells: AnalyticsHeatmapCell[] = []
  for (let weekIndex = 0; weekIndex < weeks; weekIndex++) {
    for (let dayOfWeek = 0; dayOfWeek < 7; dayOfWeek++) {
      const localDate = shiftLocalDateKey(startDate, weekIndex * 7 + dayOfWeek)
      const count = solvedPerDay.get(localDate) ?? 0
      heatmapCells.push({
        localDate,
        count,
        level: getHeatmapLevel(count),
        dayOfWeek,
        weekIndex
      })
    }
  }

  // Reuse S4.1 computePracticeStreaks so Analytics and Dashboard always agree.
  const outcomeEvents: OutcomeEvent[] = params.trackedOutcomes.map((ev) => ({
    outcome: ev.outcome,
    outcomeAt: ev.outcomeAt
  }))
  const streaks = computePracticeStreaks(outcomeEvents, params.nowMs, params.timeZone)
  const isStreakBroken = streaks.longestStreak > 0 && streaks.currentStreak === 0

  // Weekday pattern (Monday-first, range-scoped).
  const weekdayBuckets: AnalyticsWeekdayBucket[] = WEEKDAY_LABELS.map((label, dayIndex) => ({
    dayIndex,
    label,
    solvedCount: 0,
    attemptedCount: 0,
    totalCount: 0
  }))
  for (const ev of params.rangeTrackedOutcomes) {
    const dayKey = toLocalDateKey(ev.outcomeAt, params.timeZone)
    const dow = getMondayBasedDayOfWeek(dayKey)
    weekdayBuckets[dow].totalCount += 1
    if (ev.outcome === 'solved') weekdayBuckets[dow].solvedCount += 1
    else weekdayBuckets[dow].attemptedCount += 1
  }

  return {
    heatmapWeeks: weeks,
    heatmapStartDate: startDate,
    heatmapEndDate: params.todayLocalDate,
    heatmapCells,
    currentStreak: streaks.currentStreak,
    bestStreak: streaks.longestStreak,
    isPracticedToday: streaks.isPracticedToday,
    isStreakBroken,
    weekdayPattern: weekdayBuckets
  }
}

function buildThenVsNow(params: {
  sessions: AnalyticsSessionRow[]
  trackedSolves: Array<{ problemId: number; outcomeMs: number; folderRating: number | null }>
  problemTimeMsById: Map<number, number>
  nowMs: number
  timeZone: string
}): AnalyticsThenVsNow {
  const windowDays = ANALYTICS_CONFIG.thenVsNowWindowDays
  const requiredDays = ANALYTICS_CONFIG.thenVsNowMinHistoryDays
  const minSolves = ANALYTICS_CONFIG.thenVsNowMinSolvesPerWindow

  if (params.sessions.length === 0) {
    return {
      hasEnoughHistory: false,
      trackedHistoryDays: 0,
      requiredHistoryDays: requiredDays,
      windowDays,
      minSolvesPerWindow: minSolves,
      firstWindowRange: null,
      latestWindowRange: null,
      rows: []
    }
  }

  const earliestStartMs = Math.min(...params.sessions.map((s) => parseUtcMs(s.startedAt)))
  const trackedHistoryDays = Math.max(0, Math.floor((params.nowMs - earliestStartMs) / MS_PER_DAY))

  // Non-overlapping windows require at least 60 days of tracked history.
  if (!Number.isFinite(earliestStartMs) || trackedHistoryDays < requiredDays) {
    return {
      hasEnoughHistory: false,
      trackedHistoryDays: Number.isFinite(trackedHistoryDays) ? trackedHistoryDays : 0,
      requiredHistoryDays: requiredDays,
      windowDays,
      minSolvesPerWindow: minSolves,
      firstWindowRange: null,
      latestWindowRange: null,
      rows: []
    }
  }

  const firstStartMs = earliestStartMs
  const firstEndMs = earliestStartMs + windowDays * MS_PER_DAY
  const latestEndMs = params.nowMs
  const latestStartMs = params.nowMs - windowDays * MS_PER_DAY

  const firstByBand = new Map<number, number[]>()
  const latestByBand = new Map<number, number[]>()
  const bandsSeen = new Set<number>()

  for (const solve of params.trackedSolves) {
    if (solve.folderRating === null) continue
    const activeMs = params.problemTimeMsById.get(solve.problemId) ?? 0
    if (activeMs <= 0) continue

    if (solve.outcomeMs >= firstStartMs && solve.outcomeMs < firstEndMs) {
      bandsSeen.add(solve.folderRating)
      const list = firstByBand.get(solve.folderRating) ?? []
      list.push(activeMs)
      firstByBand.set(solve.folderRating, list)
    }
    if (solve.outcomeMs >= latestStartMs && solve.outcomeMs <= latestEndMs) {
      bandsSeen.add(solve.folderRating)
      const list = latestByBand.get(solve.folderRating) ?? []
      list.push(activeMs)
      latestByBand.set(solve.folderRating, list)
    }
  }

  const rows: AnalyticsThenVsNowRow[] = Array.from(bandsSeen)
    .sort((a, b) => a - b)
    .map((rating) => {
      const firstList = firstByBand.get(rating) ?? []
      const latestList = latestByBand.get(rating) ?? []
      const hasEnoughData = firstList.length >= minSolves && latestList.length >= minSolves
      return {
        rating: formatDisplayRating(rating),
        firstWindowCount: firstList.length,
        firstWindowMedianMs: hasEnoughData ? computeMedian(firstList) : null,
        latestWindowCount: latestList.length,
        latestWindowMedianMs: hasEnoughData ? computeMedian(latestList) : null,
        hasEnoughData
      }
    })

  return {
    hasEnoughHistory: true,
    trackedHistoryDays,
    requiredHistoryDays: requiredDays,
    windowDays,
    minSolvesPerWindow: minSolves,
    firstWindowRange: {
      start: toLocalDateKey(firstStartMs, params.timeZone),
      end: toLocalDateKey(firstEndMs, params.timeZone)
    },
    latestWindowRange: {
      start: toLocalDateKey(latestStartMs, params.timeZone),
      end: toLocalDateKey(latestEndMs, params.timeZone)
    },
    rows
  }
}

function buildMilestones(params: {
  problems: AnalyticsProblemRow[]
  statusHistory: AnalyticsStatusHistoryRow[]
  trackedSolves: Array<{ problemId: number; outcomeAt: string; outcomeMs: number }>
  bestStreak: number
  bestStreakDate: string | null
}): AnalyticsMilestone[] {
  const earliestSolveByProblem = new Map<number, string>()
  const setIfEarlier = (problemId: number, at: string): void => {
    const ms = parseUtcMs(at)
    if (!Number.isFinite(ms)) return
    const existing = earliestSolveByProblem.get(problemId)
    if (!existing || ms < parseUtcMs(existing)) {
      earliestSolveByProblem.set(problemId, at)
    }
  }

  for (const s of params.trackedSolves) setIfEarlier(s.problemId, s.outcomeAt)
  for (const h of params.statusHistory) {
    if (h.toStatus === 'solved') setIfEarlier(h.problemId, h.at)
  }
  for (const p of params.problems) {
    if (p.status === 'solved' && p.solvedAt) setIfEarlier(p.id, p.solvedAt)
  }

  const problemById = new Map<number, AnalyticsProblemRow>(params.problems.map((p) => [p.id, p]))
  const solvedEvents = Array.from(earliestSolveByProblem.entries())
    .map(([problemId, at]) => ({
      problemId,
      at,
      ms: parseUtcMs(at),
      problem: problemById.get(problemId)
    }))
    .sort((a, b) => a.ms - b.ms)

  const milestones: AnalyticsMilestone[] = []
  const thresholds = new Set<number>(ANALYTICS_CONFIG.solveMilestones)

  solvedEvents.forEach((ev, idx) => {
    const count = idx + 1
    if (thresholds.has(count)) {
      milestones.push({
        id: `solve-${count}`,
        label: count === 1 ? 'First solve' : `${count}th solve`,
        detail: ev.problem ? ev.problem.key : `Problem #${ev.problemId}`,
        at: ev.at,
        kind: 'solve_count'
      })
    }
  })

  // First solve in each rating band (using folder rating `groupRating`).
  const seenBands = new Set<number>()
  for (const ev of solvedEvents) {
    const band = ev.problem?.groupRating ?? null
    if (band === null || seenBands.has(band)) continue
    seenBands.add(band)
    milestones.push({
      id: `band-${band}`,
      label: `First ${formatDisplayRating(band)} solve`,
      detail: ev.problem ? ev.problem.key : `Problem #${ev.problemId}`,
      at: ev.at,
      kind: 'new_band'
    })
  }

  if (params.bestStreak > 0 && params.bestStreakDate) {
    milestones.push({
      id: `streak-${params.bestStreak}`,
      label: `Best streak: ${params.bestStreak} ${params.bestStreak === 1 ? 'day' : 'days'}`,
      detail: `Reached on ${params.bestStreakDate}`,
      at: `${params.bestStreakDate}T00:00:00.000Z`,
      kind: 'best_streak'
    })
  }

  return milestones.sort((a, b) => parseUtcMs(a.at) - parseUtcMs(b.at))
}

function findBestStreakEndDate(practiceDays: readonly string[], bestStreak: number): string | null {
  if (bestStreak <= 0 || practiceDays.length === 0) return null
  let run = 1
  if (bestStreak === 1) return practiceDays[0]
  for (let i = 1; i < practiceDays.length; i++) {
    if (diffLocalDateKeys(practiceDays[i - 1], practiceDays[i]) === 1) {
      run += 1
      if (run === bestStreak) return practiceDays[i]
    } else {
      run = 1
    }
  }
  return practiceDays[practiceDays.length - 1]
}

function buildPersonalRecords(params: {
  problems: AnalyticsProblemRow[]
  sessions: AnalyticsSessionRow[]
  trackedSolves: Array<{ problemId: number; outcomeAt: string }>
  timeSegments: TimeSegmentRecord[]
  problemTimeMsById: Map<number, number>
  bestStreak: number
  timeZone: string
}): AnalyticsPersonalRecords {
  const problemById = new Map<number, AnalyticsProblemRow>(params.problems.map((p) => [p.id, p]))

  // Fastest solve (positive active time only).
  let fastestSolve: AnalyticsPersonalRecords['fastestSolve'] = null
  for (const solve of params.trackedSolves) {
    const ms = params.problemTimeMsById.get(solve.problemId) ?? 0
    if (ms <= 0) continue
    if (!fastestSolve || ms < fastestSolve.activeTimeMs) {
      const p = problemById.get(solve.problemId)
      fastestSolve = {
        problemId: solve.problemId,
        key: p?.key ?? `#${solve.problemId}`,
        name: p?.name ?? null,
        rating:
          p?.groupRating !== null && p?.groupRating !== undefined
            ? formatDisplayRating(p.groupRating)
            : null,
        activeTimeMs: ms,
        solvedAt: solve.outcomeAt
      }
    }
  }

  // Longest session.
  const segmentsBySession = new Map<number, TimeSegmentRecord[]>()
  for (const seg of params.timeSegments) {
    const list = segmentsBySession.get(seg.sessionId) ?? []
    list.push(seg)
    segmentsBySession.set(seg.sessionId, list)
  }
  let longestSession: AnalyticsPersonalRecords['longestSession'] = null
  for (const s of params.sessions) {
    const segs = segmentsBySession.get(s.id) ?? []
    const activeTimeMs = computeSessionActiveTimeMs(segs)
    if (activeTimeMs <= 0) continue
    if (!longestSession || activeTimeMs > longestSession.activeTimeMs) {
      longestSession = {
        sessionId: s.id,
        startedAt: s.startedAt,
        activeTimeMs
      }
    }
  }

  // Most solved in one local day (from tracked solves).
  const dayCounts = new Map<string, number>()
  for (const solve of params.trackedSolves) {
    const dayKey = toLocalDateKey(solve.outcomeAt, params.timeZone)
    dayCounts.set(dayKey, (dayCounts.get(dayKey) ?? 0) + 1)
  }
  let mostSolvedInDay: AnalyticsPersonalRecords['mostSolvedInDay'] = null
  for (const [localDate, count] of dayCounts.entries()) {
    if (!mostSolvedInDay || count > mostSolvedInDay.count) {
      mostSolvedInDay = { localDate, count }
    }
  }

  return {
    fastestSolve,
    longestSession,
    mostSolvedInDay,
    bestStreak: params.bestStreak
  }
}

function buildWhereToFocus(params: {
  problems: AnalyticsProblemRow[]
  problemById: Map<number, AnalyticsProblemRow>
  rangeTrackedOutcomes: Array<{
    problemId: number
    outcome: 'solved' | 'attempted'
    outcomeAt: string
    outcomeMs: number
    folderRating: number | null
  }>
  timeSegments: TimeSegmentRecord[]
  problemTimeMsById: Map<number, number>
  hasCachedTags: boolean
  todayLocalDate: string
  nowMs: number
  timeZone: string
}): AnalyticsWhereToFocus {
  // Attempted-age buckets (lifetime current `attempted` problems).
  const buckets: AnalyticsAgeBucket[] = [
    { label: '0-3d', count: 0 },
    { label: '4-7d', count: 0 },
    { label: '8-30d', count: 0 },
    { label: '30+d', count: 0 }
  ]
  for (const p of params.problems) {
    if (p.status !== 'attempted') continue
    const refAt = p.firstAttemptedAt ?? p.lastAttemptedAt
    if (!refAt) {
      buckets[0].count += 1
      continue
    }
    const ageDays = Math.max(0, Math.floor((params.nowMs - parseUtcMs(refAt)) / MS_PER_DAY))
    if (ageDays <= 3) buckets[0].count += 1
    else if (ageDays <= 7) buckets[1].count += 1
    else if (ageDays <= 30) buckets[2].count += 1
    else buckets[3].count += 1
  }

  // Stuck list: top 5 unsolved problems by total active time.
  const stuckList: AnalyticsStuckItem[] = params.problems
    .filter((p) => p.status !== 'solved')
    .map((p) => ({
      problemId: p.id,
      key: p.key,
      name: p.name,
      rating: p.groupRating !== null ? formatDisplayRating(p.groupRating) : null,
      activeTimeMs: params.problemTimeMsById.get(p.id) ?? 0,
      status: p.status
    }))
    .filter((item) => item.activeTimeMs > 0)
    .sort((a, b) => b.activeTimeMs - a.activeTimeMs)
    .slice(0, ANALYTICS_CONFIG.maxStuckItems)

  // Median time per solve by folder rating band (range-scoped, >=3 samples).
  const solveTimesByBand = new Map<number, number[]>()
  for (const ev of params.rangeTrackedOutcomes) {
    if (ev.outcome !== 'solved' || ev.folderRating === null) continue
    const activeMs = params.problemTimeMsById.get(ev.problemId) ?? 0
    if (activeMs <= 0) continue
    const list = solveTimesByBand.get(ev.folderRating) ?? []
    list.push(activeMs)
    solveTimesByBand.set(ev.folderRating, list)
  }
  const medianTimeByBand: AnalyticsMedianTimeByBand[] = Array.from(solveTimesByBand.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([rating, samples]) => {
      const hasEnoughData = samples.length >= ANALYTICS_CONFIG.minBandTimeSamples
      return {
        rating: formatDisplayRating(rating),
        sampleCount: samples.length,
        medianMs: hasEnoughData ? computeMedian(samples) : null,
        hasEnoughData
      }
    })

  // Tag stats (range-scoped tracked outcomes).
  const tagStats = params.hasCachedTags
    ? buildTagStats(params.rangeTrackedOutcomes, params.problemById)
    : []
  const weakTags = tagStats.filter((t) => t.isWeak)

  // Hour-of-day chart (range-scoped tracked outcomes, local time zone).
  const hourBuckets: AnalyticsHourBucket[] = Array.from({ length: 24 }, (_, hour) => ({
    hour,
    count: 0
  }))
  for (const ev of params.rangeTrackedOutcomes) {
    const hour = getLocalHour(ev.outcomeMs, params.timeZone)
    hourBuckets[hour].count += 1
  }

  // Practice minutes per day for the last 30 days (local midnight splitting).
  const practiceDays = ANALYTICS_CONFIG.practiceMinutesDays
  const startDate = shiftLocalDateKey(params.todayLocalDate, -(practiceDays - 1))
  const practiceMinutesLast30d: AnalyticsDailyMinutes[] = []
  for (let i = 0; i < practiceDays; i++) {
    const localDate = shiftLocalDateKey(startDate, i)
    const activeMs = computeActiveTimeForLocalDate(params.timeSegments, localDate, params.timeZone)
    practiceMinutesLast30d.push({
      localDate,
      minutes: Math.round(activeMs / 60_000)
    })
  }

  return {
    ageBuckets: buckets,
    stuckList,
    medianTimeByBand,
    hasCachedTags: params.hasCachedTags,
    tagStats,
    weakTags,
    hourOfDay: hourBuckets,
    practiceMinutesLast30d
  }
}

function buildCodeforcesSection(input: AnalyticsRawInput): AnalyticsCfSection {
  const handle = input.cfHandle?.trim() ? input.cfHandle.trim() : null
  const rankBands = [...CODEFORCES_RANK_BANDS]

  if (!handle) {
    return {
      linked: false,
      handle: null,
      lastSyncedAt: null,
      currentRating: null,
      currentRank: null,
      nextRank: null,
      distanceToNextRank: null,
      rankBands,
      ratingHistory: [],
      verdictBuckets: [],
      totalSubmissions: 0
    }
  }

  const sortedHistory = [...input.cfRatingHistory].sort(
    (a, b) => a.ratingUpdateTime - b.ratingUpdateTime
  )
  const latest = sortedHistory.length > 0 ? sortedHistory[sortedHistory.length - 1] : null
  const currentRating = latest ? latest.newRating : null
  const currentRank = currentRating !== null ? getCodeforcesRankForRating(currentRating).name : null
  const nextRankBand = currentRating !== null ? getNextCodeforcesRank(currentRating) : null
  const distanceToNextRank =
    currentRating !== null && nextRankBand ? nextRankBand.minRating - currentRating : null

  const verdictBuckets: AnalyticsCfVerdictBucket[] = input.cfVerdictCounts
    .filter((row) => row.count > 0)
    .map((row) => ({
      verdict: row.verdict ?? 'UNKNOWN',
      label: formatVerdictLabel(row.verdict),
      count: row.count
    }))
    .sort((a, b) => b.count - a.count)

  const totalSubmissions = verdictBuckets.reduce((sum, b) => sum + b.count, 0)

  return {
    linked: true,
    handle,
    lastSyncedAt: input.cfLastSyncedAt,
    currentRating,
    currentRank,
    nextRank: nextRankBand ? nextRankBand.name : null,
    distanceToNextRank,
    rankBands,
    ratingHistory: sortedHistory,
    verdictBuckets,
    totalSubmissions
  }
}

/**
 * Pure Analytics v2 aggregator (no Electron imports, no DB handle).
 */
export function aggregateAnalyticsOverview(input: AnalyticsRawInput): AnalyticsOverview {
  const timeZone = input.timeZone ?? getSystemTimeZone()
  const nowMs = input.nowMs
  const todayLocalDate = toLocalDateKey(nowMs, timeZone)

  const problemById = new Map<number, AnalyticsProblemRow>(input.problems.map((p) => [p.id, p]))
  const hasCachedTags = input.problems.some((p) => p.tags.length > 0)

  // Unrated problems: ONLY problems with no valid folder rating (`group_rating`).
  // Catalogue rating is never used for bands; a problem added with "Add anyway"
  // counts in the band of the valid folder the user chose.
  const unratedCount = input.problems.filter(
    (p) => p.groupRating === null || !isValidRating(p.groupRating)
  ).length

  // Band ladder = actual valid rating folders present in workspace, sorted ascending.
  const bandLadder = Array.from(
    new Set(
      input.problems
        .map((p) => p.groupRating)
        .filter((r): r is number => typeof r === 'number' && isValidRating(r))
    )
  ).sort((a, b) => a - b)

  // Tracked outcomes (`session_problems` rows with outcome 'solved' or 'attempted' ONLY).
  const trackedOutcomes = input.sessionProblems.filter(isTrackedOutcome).map((row) => ({
    sessionId: row.sessionId,
    problemId: row.problemId,
    outcome: row.outcome,
    outcomeAt: row.outcomeAt,
    outcomeMs: parseUtcMs(row.outcomeAt),
    folderRating: problemById.get(row.problemId)?.groupRating ?? null
  }))

  const rangeTrackedOutcomes = trackedOutcomes.filter((ev) =>
    isWithinRange(ev.outcomeMs, nowMs, input.range)
  )

  // Success rate strictly from tracked `session_problems` outcomes (fixes the imported-solved 99% bug).
  const rangeSolvedCount = rangeTrackedOutcomes.filter((ev) => ev.outcome === 'solved').length
  const rangeAttemptedCount = rangeTrackedOutcomes.filter((ev) => ev.outcome === 'attempted').length
  const rangeTotalTracked = rangeSolvedCount + rangeAttemptedCount
  const trackedSuccessRate: AnalyticsTrackedSuccessRate = {
    solvedCount: rangeSolvedCount,
    attemptedCount: rangeAttemptedCount,
    totalTrackedOutcomes: rangeTotalTracked,
    percent:
      rangeTotalTracked >= ANALYTICS_CONFIG.minTrackedOutcomesForSuccessRate
        ? Math.round((rangeSolvedCount / rangeTotalTracked) * 100)
        : null,
    minSampleSize: ANALYTICS_CONFIG.minTrackedOutcomesForSuccessRate
  }

  // Match Dashboard's exact `solvedToday` definition.
  const solvedToday = trackedOutcomes.filter(
    (ev) => ev.outcome === 'solved' && toLocalDateKey(ev.outcomeAt, timeZone) === todayLocalDate
  ).length

  const todayTrackedCount = trackedOutcomes.filter(
    (ev) => toLocalDateKey(ev.outcomeAt, timeZone) === todayLocalDate
  ).length

  // Total tracked time and per-problem active time.
  const totalTrackedTimeMs = computeSessionActiveTimeMs(input.timeSegments)
  const problemTimeMsById = new Map<number, number>()
  for (const seg of input.timeSegments) {
    if (seg.problemId === null) continue
    const duration = computeSessionActiveTimeMs([seg])
    if (duration <= 0) continue
    problemTimeMsById.set(seg.problemId, (problemTimeMsById.get(seg.problemId) ?? 0) + duration)
  }

  // Waiting attempted problems for Next Move rule 2.
  const attemptedProblems = input.problems.filter((p) => p.status === 'attempted')
  let oldestAttemptedAgeDays: number | null = null
  for (const p of attemptedProblems) {
    const refAt = p.firstAttemptedAt ?? p.lastAttemptedAt
    if (!refAt) continue
    const ageDays = Math.max(0, Math.floor((nowMs - parseUtcMs(refAt)) / MS_PER_DAY))
    if (oldestAttemptedAgeDays === null || ageDays > oldestAttemptedAgeDays) {
      oldestAttemptedAgeDays = ageDays
    }
  }

  const allTimeTagStats = hasCachedTags ? buildTagStats(trackedOutcomes, problemById) : []
  const pausedSessionExists = input.sessions.some((s) => s.status === 'paused')

  const nextMove = computeNextMove({
    pausedSessionExists,
    attemptedProblemsCount: attemptedProblems.length,
    oldestAttemptedAgeDays,
    trackedOutcomes,
    bandLadder,
    allTimeTagStats,
    hasCachedTags,
    todayTrackedCount,
    nowMs
  })

  const consistency = buildConsistency({
    trackedOutcomes,
    rangeTrackedOutcomes,
    todayLocalDate,
    nowMs,
    timeZone
  })

  const rematchesWon = computeRematchesWon(input.problems, input.statusHistory, trackedOutcomes)

  const trackedSolves = trackedOutcomes.filter((ev) => ev.outcome === 'solved')

  const thenVsNow = buildThenVsNow({
    sessions: input.sessions,
    trackedSolves,
    problemTimeMsById,
    nowMs,
    timeZone
  })

  // Rating bands progress (per valid folder rating, excluding unrated).
  const bandTotals = new Map<number, { solved: number; total: number }>()
  for (const p of input.problems) {
    if (p.groupRating === null || !isValidRating(p.groupRating)) continue
    const entry = bandTotals.get(p.groupRating) ?? { solved: 0, total: 0 }
    entry.total += 1
    if (p.status === 'solved') entry.solved += 1
    bandTotals.set(p.groupRating, entry)
  }
  const ratingBands: AnalyticsRatingBandRow[] = bandLadder.map((rating) => {
    const entry = bandTotals.get(rating) ?? { solved: 0, total: 0 }
    return {
      rating: formatDisplayRating(rating),
      solved: entry.solved,
      total: entry.total,
      percent: entry.total > 0 ? Math.round((entry.solved / entry.total) * 100) : 0
    }
  })

  // Compute practiceDays list for milestone best-streak date.
  const outcomeEvents: OutcomeEvent[] = trackedOutcomes.map((ev) => ({
    outcome: ev.outcome,
    outcomeAt: ev.outcomeAt
  }))
  const streaks = computePracticeStreaks(outcomeEvents, nowMs, timeZone)
  const bestStreakDate = findBestStreakEndDate(streaks.practiceDays, consistency.bestStreak)

  const milestones = buildMilestones({
    problems: input.problems,
    statusHistory: input.statusHistory,
    trackedSolves,
    bestStreak: consistency.bestStreak,
    bestStreakDate
  })

  const personalRecords = buildPersonalRecords({
    problems: input.problems,
    sessions: input.sessions,
    trackedSolves,
    timeSegments: input.timeSegments,
    problemTimeMsById,
    bestStreak: consistency.bestStreak,
    timeZone
  })

  const whereToFocus = buildWhereToFocus({
    problems: input.problems,
    problemById,
    rangeTrackedOutcomes,
    timeSegments: input.timeSegments,
    problemTimeMsById,
    hasCachedTags,
    todayLocalDate,
    nowMs,
    timeZone
  })

  const codeforces = buildCodeforcesSection(input)
  const totalSolved = input.problems.filter((p) => p.status === 'solved').length

  const hasAnyData =
    input.problems.length > 0 ||
    trackedOutcomes.length > 0 ||
    totalTrackedTimeMs > 0 ||
    input.sessions.length > 0

  return {
    range: input.range,
    timeZone,
    todayLocalDate,
    totalSolved,
    solvedToday,
    totalTrackedTimeMs,
    unratedCount,
    bandLadder: bandLadder.map(formatDisplayRating),
    trackedSuccessRate,
    nextMove,
    consistency,
    rematchesWon,
    thenVsNow,
    ratingBands,
    milestones,
    personalRecords,
    whereToFocus,
    codeforces,
    hasAnyData
  }
}

export function createEmptyAnalyticsOverview(
  range: AnalyticsRange,
  cfHandle: string | null = null,
  timeZone?: string,
  nowMs: number = Date.now()
): AnalyticsOverview {
  return aggregateAnalyticsOverview({
    range,
    nowMs,
    timeZone,
    problems: [],
    statusHistory: [],
    sessions: [],
    sessionProblems: [],
    timeSegments: [],
    cfHandle,
    cfLastSyncedAt: null,
    cfRatingHistory: [],
    cfVerdictCounts: []
  })
}
