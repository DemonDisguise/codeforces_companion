import { isIgnoredRatingLikeFolder, isValidRating, parseRatingFolder } from './ratingFolder'
import {
  computeActiveTimeForLocalDate,
  getSystemTimeZone,
  parseUtcMs,
  toLocalDateKey,
  type SessionOutcome,
  type SessionStatus,
  type TimeSegmentRecord
} from './session'

export const DEFAULT_REPORTS_ENABLED = true
export const DEFAULT_REPORTS_FOLDER_NAME = 'reports'
export const MAX_REFLECTION_LENGTH = 10_000
export const MIN_SOLVED_FOR_AVERAGE_TIME = 3

const LOCAL_DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/
const INVALID_WINDOWS_CHARS_RE = /[<>:"|?*]/
const RESERVED_WINDOWS_NAMES = new Set([
  'CON',
  'PRN',
  'AUX',
  'NUL',
  'COM1',
  'COM2',
  'COM3',
  'COM4',
  'COM5',
  'COM6',
  'COM7',
  'COM8',
  'COM9',
  'LPT1',
  'LPT2',
  'LPT3',
  'LPT4',
  'LPT5',
  'LPT6',
  'LPT7',
  'LPT8',
  'LPT9'
])
const FORBIDDEN_REPORT_FOLDERS = new Set(['edu', '.git', 'node_modules'])

export type FolderValidationResult = { ok: true; folderName: string } | { ok: false; error: string }

/**
 * Validates that a configured reports folder name is a single safe directory
 * segment inside the workspace root.
 */
export function validateReportsFolderName(raw: unknown): FolderValidationResult {
  if (typeof raw !== 'string') {
    return { ok: false, error: 'Reports folder name must be a string.' }
  }
  const folderName = raw.trim()
  if (folderName.length === 0) {
    return { ok: false, error: 'Reports folder name cannot be empty.' }
  }
  if (folderName.includes('\0')) {
    return { ok: false, error: 'Reports folder name contains invalid characters.' }
  }
  if (folderName.includes('/') || folderName.includes('\\')) {
    return { ok: false, error: 'Reports folder name must be a single folder name with no slashes.' }
  }
  if (folderName === '.' || folderName === '..' || folderName.includes('..')) {
    return { ok: false, error: 'Reports folder name cannot contain "..".' }
  }
  if (INVALID_WINDOWS_CHARS_RE.test(folderName)) {
    return {
      ok: false,
      error: 'Reports folder name contains characters not allowed on Windows (< > : " | ? *).'
    }
  }
  if (folderName.endsWith('.') || folderName.endsWith(' ')) {
    return { ok: false, error: 'Reports folder name cannot end with a dot or space.' }
  }
  const baseUpper = folderName.split('.')[0].toUpperCase()
  if (RESERVED_WINDOWS_NAMES.has(baseUpper)) {
    return { ok: false, error: `"${folderName}" is a reserved Windows name.` }
  }
  const lower = folderName.toLowerCase()
  if (FORBIDDEN_REPORT_FOLDERS.has(lower)) {
    return { ok: false, error: `"${folderName}" cannot be used as the reports folder.` }
  }
  if (parseRatingFolder(folderName) !== null || isIgnoredRatingLikeFolder(folderName)) {
    return {
      ok: false,
      error: `"${folderName}" starts with r_ and cannot be used as the reports folder.`
    }
  }
  return { ok: true, folderName }
}

export function isValidLocalDateKey(value: string): boolean {
  if (!LOCAL_DATE_KEY_RE.test(value)) {
    return false
  }
  const [y, m, d] = value.split('-').map((n) => Number.parseInt(n, 10))
  const dt = new Date(Date.UTC(y, m - 1, d))
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d
}

export interface ReportProblemMetadata {
  id: number
  key: string
  contestId: number | null
  idx: string | null
  name: string | null
  /** Folder rating (group_rating). Preferred over catalogue rating. */
  groupRating: number | null
  /** Catalogue problem rating (never contest user rating). */
  catalogueRating: number | null
  url: string | null
}

export interface ReportSessionInput {
  id: number
  startedAt: string
  endedAt: string | null
  status: SessionStatus
}

export interface ReportSessionProblemInput {
  sessionId: number
  problemId: number
  position: number
  outcome: SessionOutcome
  outcomeAt: string | null
}

export interface DailyReportAggregationInput {
  localDate: string
  timeZone?: string
  sessions: readonly ReportSessionInput[]
  sessionProblems: readonly ReportSessionProblemInput[]
  segments: readonly TimeSegmentRecord[]
  problemsById: ReadonlyMap<number, ReportProblemMetadata>
  reflection: string
}

export interface DailyReportCounts {
  solved: number
  attempted: number
  postponed: number
  skipped: number
}

export interface DailySolvedByRatingEntry {
  /** Folder rating (preferred) or catalogue rating, or null if unavailable. */
  rating: number | null
  count: number
}

export interface DailySessionSummary {
  sessionId: number
  startedAt: string
  endedAt: string | null
  status: SessionStatus
  activeTimeMs: number
  hasTrackedTime: boolean
  counts: DailyReportCounts
}

export interface DailyProblemRow {
  problemId: number
  displayId: string
  name: string | null
  rating: number | null
  outcome: SessionOutcome | 'not tracked'
  activeTimeMs: number | null
  url: string | null
}

export interface DailySolvedProblemRef {
  problemId: number
  displayId: string
  outcomeAt: string
}

export interface DailyReportData {
  localDate: string
  timeZone: string
  weekday: string
  hasActivity: boolean
  sessionCount: number
  totalActiveTimeMs: number
  hasTrackedTime: boolean
  counts: DailyReportCounts
  solvedByRating: DailySolvedByRatingEntry[]
  solvedProblems: DailySolvedProblemRef[]
  avgTimePerSolvedMs: number | null
  solvedWithTimeCount: number
  sessions: DailySessionSummary[]
  problems: DailyProblemRow[]
  reflection: string
}

export interface DailyReportIndexEntry {
  localDate: string
  sessionCount: number
  totalActiveTimeMs: number
  hasTrackedTime: boolean
  counts: DailyReportCounts
  hasActivity: boolean
}

function getWeekdayName(localDate: string): string {
  const [y, m, d] = localDate.split('-').map((n) => Number.parseInt(n, 10))
  const dt = new Date(Date.UTC(y, m - 1, d, 12, 0, 0))
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC',
    weekday: 'long'
  }).format(dt)
}

function formatDisplayId(meta: ReportProblemMetadata | undefined, problemId: number): string {
  if (!meta) {
    return `#${problemId}`
  }
  if (meta.contestId !== null && meta.idx !== null) {
    return `${meta.contestId}${meta.idx}`
  }
  return meta.key
}

function getEffectiveProblemRating(meta: ReportProblemMetadata | undefined): number | null {
  if (!meta) return null
  if (typeof meta.groupRating === 'number' && isValidRating(meta.groupRating)) {
    return meta.groupRating
  }
  if (typeof meta.catalogueRating === 'number' && Number.isFinite(meta.catalogueRating)) {
    return meta.catalogueRating
  }
  return null
}

function countOutcome(counts: DailyReportCounts, outcome: SessionOutcome): void {
  if (outcome === 'solved') counts.solved += 1
  else if (outcome === 'attempted') counts.attempted += 1
  else if (outcome === 'later') counts.postponed += 1
  else if (outcome === 'skipped') counts.skipped += 1
}

function emptyCounts(): DailyReportCounts {
  return { solved: 0, attempted: 0, postponed: 0, skipped: 0 }
}

/**
 * Normalizes reflection text from the database as plain text with LF line endings.
 */
export function normalizeReflectionText(raw: string): string {
  return raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim()
}

/**
 * Computes all factual metrics for a single local date from raw DB rows.
 * Pure function: identical inputs always produce identical outputs.
 */
export function aggregateDailyReport(input: DailyReportAggregationInput): DailyReportData {
  const timeZone = input.timeZone ?? getSystemTimeZone()
  const { localDate } = input
  if (!isValidLocalDateKey(localDate)) {
    throw new Error(`Invalid local date key: "${localDate}"`)
  }

  const segmentsBySession = new Map<number, TimeSegmentRecord[]>()
  for (const seg of input.segments) {
    const list = segmentsBySession.get(seg.sessionId)
    if (list) list.push(seg)
    else segmentsBySession.set(seg.sessionId, [seg])
  }

  const problemsBySession = new Map<number, ReportSessionProblemInput[]>()
  for (const sp of input.sessionProblems) {
    const list = problemsBySession.get(sp.sessionId)
    if (list) list.push(sp)
    else problemsBySession.set(sp.sessionId, [sp])
  }

  const belongingSessions: ReportSessionInput[] = []
  for (const session of input.sessions) {
    const startDay = toLocalDateKey(session.startedAt, timeZone)
    const endDay = session.endedAt ? toLocalDateKey(session.endedAt, timeZone) : null
    const sessionSegs = segmentsBySession.get(session.id) ?? []
    const sessionProbs = problemsBySession.get(session.id) ?? []

    const segOverlaps = sessionSegs.some(
      (seg) => computeActiveTimeForLocalDate([seg], localDate, timeZone) > 0
    )
    const outcomeOnDate = sessionProbs.some(
      (sp) => sp.outcomeAt !== null && toLocalDateKey(sp.outcomeAt, timeZone) === localDate
    )

    if (startDay === localDate || endDay === localDate || segOverlaps || outcomeOnDate) {
      belongingSessions.push(session)
    }
  }

  belongingSessions.sort((a, b) => {
    const diff = parseUtcMs(a.startedAt) - parseUtcMs(b.startedAt)
    return diff !== 0 ? diff : a.id - b.id
  })

  const totalActiveTimeMs = computeActiveTimeForLocalDate(input.segments, localDate, timeZone)
  const hasAnyOverlappingSegment = input.segments.some(
    (seg) => computeActiveTimeForLocalDate([seg], localDate, timeZone) > 0
  )

  const overallCounts = emptyCounts()
  const solvedRatingMap = new Map<number | null, number>()
  const sessionSummaries: DailySessionSummary[] = []

  // Track latest outcome on this date per problem + per-problem active time on this date.
  const problemOutcomeOnDate = new Map<
    number,
    { outcome: SessionOutcome; outcomeAtMs: number; sessionId: number }
  >()
  const problemActiveMs = new Map<number, number>()
  const touchedProblemIds = new Set<number>()
  const solvedProblemRefs: Array<
    DailySolvedProblemRef & { outcomeAtMs: number; sessionId: number }
  > = []

  for (const seg of input.segments) {
    if (seg.problemId === null) continue
    const ms = computeActiveTimeForLocalDate([seg], localDate, timeZone)
    if (ms > 0) {
      problemActiveMs.set(seg.problemId, (problemActiveMs.get(seg.problemId) ?? 0) + ms)
      touchedProblemIds.add(seg.problemId)
    }
  }

  for (const session of belongingSessions) {
    const sessionSegs = segmentsBySession.get(session.id) ?? []
    const sessionActiveTimeMs = computeActiveTimeForLocalDate(sessionSegs, localDate, timeZone)
    const sessionHasTime = sessionSegs.some(
      (seg) => computeActiveTimeForLocalDate([seg], localDate, timeZone) > 0
    )
    const sessionCounts = emptyCounts()

    const sessionProbs = problemsBySession.get(session.id) ?? []
    for (const sp of sessionProbs) {
      if (sp.outcomeAt === null) continue
      if (toLocalDateKey(sp.outcomeAt, timeZone) !== localDate) continue
      if (sp.outcome === 'pending') continue

      countOutcome(sessionCounts, sp.outcome)
      countOutcome(overallCounts, sp.outcome)
      touchedProblemIds.add(sp.problemId)

      const outcomeAtMs = parseUtcMs(sp.outcomeAt)
      const prev = problemOutcomeOnDate.get(sp.problemId)
      if (
        !prev ||
        outcomeAtMs > prev.outcomeAtMs ||
        (outcomeAtMs === prev.outcomeAtMs && sp.sessionId >= prev.sessionId)
      ) {
        problemOutcomeOnDate.set(sp.problemId, {
          outcome: sp.outcome,
          outcomeAtMs,
          sessionId: sp.sessionId
        })
      }

      if (sp.outcome === 'solved') {
        const meta = input.problemsById.get(sp.problemId)
        const rating = getEffectiveProblemRating(meta)
        solvedRatingMap.set(rating, (solvedRatingMap.get(rating) ?? 0) + 1)
        solvedProblemRefs.push({
          problemId: sp.problemId,
          displayId: formatDisplayId(meta, sp.problemId),
          outcomeAt: sp.outcomeAt,
          outcomeAtMs,
          sessionId: sp.sessionId
        })
      }
    }

    sessionSummaries.push({
      sessionId: session.id,
      startedAt: session.startedAt,
      endedAt: session.endedAt,
      status: session.status,
      activeTimeMs: sessionActiveTimeMs,
      hasTrackedTime: sessionHasTime,
      counts: sessionCounts
    })
  }

  const solvedByRating: DailySolvedByRatingEntry[] = Array.from(solvedRatingMap.entries())
    .map(([rating, count]) => ({ rating, count }))
    .sort((a, b) => {
      if (a.rating === null && b.rating === null) return 0
      if (a.rating === null) return 1
      if (b.rating === null) return -1
      return a.rating - b.rating
    })

  // Average time per solved problem: ONLY when at least 3 solved problems that day have tracked time.
  const solvedWithTimeDurations: number[] = []
  for (const [problemId, info] of problemOutcomeOnDate.entries()) {
    if (info.outcome !== 'solved') continue
    const ms = problemActiveMs.get(problemId) ?? 0
    if (ms > 0) {
      solvedWithTimeDurations.push(ms)
    }
  }
  const avgTimePerSolvedMs =
    solvedWithTimeDurations.length >= MIN_SOLVED_FOR_AVERAGE_TIME
      ? Math.round(
          solvedWithTimeDurations.reduce((sum, ms) => sum + ms, 0) / solvedWithTimeDurations.length
        )
      : null

  const problems: DailyProblemRow[] = Array.from(touchedProblemIds)
    .map((problemId) => {
      const meta = input.problemsById.get(problemId)
      const outcomeInfo = problemOutcomeOnDate.get(problemId)
      const ms = problemActiveMs.get(problemId) ?? 0
      return {
        problemId,
        displayId: formatDisplayId(meta, problemId),
        name: meta?.name ?? null,
        rating: getEffectiveProblemRating(meta),
        outcome: outcomeInfo ? outcomeInfo.outcome : ('not tracked' as const),
        activeTimeMs: ms > 0 ? ms : null,
        url: meta?.url ?? null
      }
    })
    .sort((a, b) => {
      const idCmp = a.displayId.localeCompare(b.displayId, 'en')
      return idCmp !== 0 ? idCmp : a.problemId - b.problemId
    })

  const solvedProblems: DailySolvedProblemRef[] = solvedProblemRefs
    .sort((a, b) => {
      if (a.outcomeAtMs !== b.outcomeAtMs) return a.outcomeAtMs - b.outcomeAtMs
      if (a.sessionId !== b.sessionId) return a.sessionId - b.sessionId
      return a.problemId - b.problemId
    })
    .map(({ problemId, displayId, outcomeAt }) => ({ problemId, displayId, outcomeAt }))

  const totalOutcomes =
    overallCounts.solved + overallCounts.attempted + overallCounts.postponed + overallCounts.skipped
  const hasActivity = belongingSessions.length > 0 || totalActiveTimeMs > 0 || totalOutcomes > 0

  return {
    localDate,
    timeZone,
    weekday: getWeekdayName(localDate),
    hasActivity,
    sessionCount: belongingSessions.length,
    totalActiveTimeMs,
    hasTrackedTime: hasAnyOverlappingSegment,
    counts: overallCounts,
    solvedByRating,
    solvedProblems,
    avgTimePerSolvedMs,
    solvedWithTimeCount: solvedWithTimeDurations.length,
    sessions: sessionSummaries,
    problems,
    reflection: normalizeReflectionText(input.reflection)
  }
}

export function formatDurationMs(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms) || ms < 0) {
    return 'not tracked'
  }
  const totalSeconds = Math.floor(ms / 1000)
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  if (hours > 0) {
    return `${hours}h ${minutes}m`
  }
  if (minutes > 0) {
    return `${minutes}m ${seconds}s`
  }
  return `${seconds}s`
}

function formatLocalTime(utcIso: string | null, timeZone: string): string {
  if (!utcIso) return 'not tracked'
  const ms = parseUtcMs(utcIso)
  return new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  }).format(new Date(ms))
}

function escapeTableCell(value: string): string {
  return value.replace(/\r?\n/g, ' ').replace(/\|/g, '\\|')
}

function formatOutcomeLabel(outcome: SessionOutcome | 'not tracked'): string {
  if (outcome === 'later') return 'postponed'
  return outcome
}

/**
 * Renders a deterministic, factual Markdown report for a single local date.
 * Always uses LF line endings and contains no motivational language.
 */
export function renderDailyReportMarkdown(data: DailyReportData): string {
  const lines: string[] = []
  lines.push(`# ${data.localDate} (${data.weekday})`)
  lines.push('')

  if (!data.hasActivity) {
    lines.push('No activity recorded on this date.')
    lines.push('')
  }

  lines.push('## Summary')
  lines.push('')
  lines.push(`- Sessions: ${data.sessionCount}`)
  lines.push(
    `- Total active time: ${data.hasTrackedTime ? formatDurationMs(data.totalActiveTimeMs) : 'not tracked'}`
  )
  lines.push('')

  lines.push('## Outcomes')
  lines.push('')
  lines.push(`- Solved: ${data.counts.solved}`)
  lines.push(`- Attempted: ${data.counts.attempted}`)
  lines.push(`- Postponed: ${data.counts.postponed}`)
  lines.push(`- Skipped: ${data.counts.skipped}`)
  lines.push('')

  lines.push('## Solved by rating')
  lines.push('')
  if (data.solvedByRating.length === 0) {
    lines.push('- None')
  } else {
    for (const entry of data.solvedByRating) {
      const label = entry.rating !== null ? String(entry.rating) : 'not tracked'
      lines.push(`- ${label}: ${entry.count}`)
    }
  }
  lines.push('')

  lines.push('## Average time per solved problem')
  lines.push('')
  if (data.avgTimePerSolvedMs !== null) {
    lines.push(
      `${formatDurationMs(data.avgTimePerSolvedMs)} (across ${data.solvedWithTimeCount} solved problems with tracked time)`
    )
  } else {
    lines.push(
      `not tracked (requires at least ${MIN_SOLVED_FOR_AVERAGE_TIME} solved problems with tracked time; ${data.solvedWithTimeCount} recorded)`
    )
  }
  lines.push('')

  lines.push('## Sessions')
  lines.push('')
  if (data.sessions.length === 0) {
    lines.push('No sessions recorded.')
  } else {
    for (const session of data.sessions) {
      const start = formatLocalTime(session.startedAt, data.timeZone)
      const end = session.endedAt ? formatLocalTime(session.endedAt, data.timeZone) : 'ongoing'
      const time = session.hasTrackedTime ? formatDurationMs(session.activeTimeMs) : 'not tracked'
      const outcomeParts = [
        `${session.counts.solved} solved`,
        `${session.counts.attempted} attempted`,
        `${session.counts.postponed} postponed`,
        `${session.counts.skipped} skipped`
      ].join(', ')
      lines.push(
        `- Session ${session.sessionId} (${start} – ${end}, ${session.status}): ${time}; ${outcomeParts}`
      )
    }
  }
  lines.push('')

  lines.push('## Problems')
  lines.push('')
  if (data.problems.length === 0) {
    lines.push('No problems recorded.')
  } else {
    lines.push('| ID | Name | Rating | Outcome | Time | Link |')
    lines.push('| --- | --- | --- | --- | --- | --- |')
    for (const problem of data.problems) {
      const name = problem.name ? escapeTableCell(problem.name) : 'not tracked'
      const rating = problem.rating !== null ? String(problem.rating) : 'not tracked'
      const outcome = formatOutcomeLabel(problem.outcome)
      const time =
        problem.activeTimeMs !== null ? formatDurationMs(problem.activeTimeMs) : 'not tracked'
      const link = problem.url ? `[link](${problem.url})` : 'not tracked'
      lines.push(
        `| ${escapeTableCell(problem.displayId)} | ${name} | ${rating} | ${outcome} | ${time} | ${link} |`
      )
    }
  }
  lines.push('')

  lines.push('## Reflection')
  lines.push('')
  if (data.reflection.length > 0) {
    lines.push(data.reflection)
  } else {
    lines.push('No reflection recorded.')
  }
  lines.push('')

  return lines.join('\n')
}

/**
 * Renders `<workspace>/<folder>/index.md` listing all report dates newest first.
 */
export function renderReportsIndexMarkdown(entries: readonly DailyReportIndexEntry[]): string {
  const sorted = [...entries].sort((a, b) => b.localDate.localeCompare(a.localDate))
  const lines: string[] = []
  lines.push('# Practice Reports')
  lines.push('')

  if (sorted.length === 0) {
    lines.push('No reports generated yet.')
    lines.push('')
    return lines.join('\n')
  }

  for (const entry of sorted) {
    const link = `[${entry.localDate}](markdown/${entry.localDate}.md)`
    if (!entry.hasActivity) {
      lines.push(`- ${link} — no activity`)
      continue
    }
    const sessionLabel = entry.sessionCount === 1 ? '1 session' : `${entry.sessionCount} sessions`
    const timeLabel = entry.hasTrackedTime
      ? formatDurationMs(entry.totalActiveTimeMs)
      : 'not tracked'
    lines.push(
      `- ${link} — ${sessionLabel}, ${timeLabel}, ${entry.counts.solved} solved, ${entry.counts.attempted} attempted`
    )
  }
  lines.push('')
  return lines.join('\n')
}
