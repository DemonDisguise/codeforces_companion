import { isTrackedProblemRow } from '../core'
import type { DatabaseSync } from 'node:sqlite'
import {
  aggregateDailyReport,
  computeActiveTimeForLocalDate,
  DEFAULT_REPORTS_ENABLED,
  DEFAULT_REPORTS_FOLDER_NAME,
  getSystemTimeZone,
  toLocalDateKey,
  validateReportsFolderName,
  type DailyReportData,
  type DailyReportIndexEntry,
  type ReportProblemMetadata,
  type ReportSessionInput,
  type ReportSessionProblemInput,
  type SessionOutcome,
  type SessionStatus,
  type TimeSegmentRecord
} from '../core'
import { DailyNotesRepository } from './repositories/dailyNotesRepo'
import { SettingsRepository } from './repositories/settingsRepo'

export const REPORTS_ENABLED_SETTING_KEY = 'reports.enabled'
export const REPORTS_FOLDER_NAME_SETTING_KEY = 'reports.folderName'

export interface ReportsSettings {
  enabled: boolean
  folderName: string
}

export function readReportsSettingsFromDb(settingsRepo: SettingsRepository): ReportsSettings {
  const rawEnabled = settingsRepo.get<unknown>(REPORTS_ENABLED_SETTING_KEY)
  const enabled = typeof rawEnabled === 'boolean' ? rawEnabled : DEFAULT_REPORTS_ENABLED

  const rawFolder = settingsRepo.get<unknown>(REPORTS_FOLDER_NAME_SETTING_KEY)
  const validated = validateReportsFolderName(rawFolder)
  const folderName = validated.ok ? validated.folderName : DEFAULT_REPORTS_FOLDER_NAME

  return { enabled, folderName }
}

export function writeReportsSettingsToDb(
  settingsRepo: SettingsRepository,
  patch: Partial<ReportsSettings>
): ReportsSettings {
  const current = readReportsSettingsFromDb(settingsRepo)
  let nextEnabled = current.enabled
  let nextFolderName = current.folderName

  if (patch.enabled !== undefined) {
    if (typeof patch.enabled !== 'boolean') {
      throw new Error('Reports enabled setting must be a boolean.')
    }
    nextEnabled = patch.enabled
  }

  if (patch.folderName !== undefined) {
    const validated = validateReportsFolderName(patch.folderName)
    if (!validated.ok) {
      throw new Error(validated.error)
    }
    nextFolderName = validated.folderName
  }

  settingsRepo.set(REPORTS_ENABLED_SETTING_KEY, nextEnabled)
  settingsRepo.set(REPORTS_FOLDER_NAME_SETTING_KEY, nextFolderName)
  return { enabled: nextEnabled, folderName: nextFolderName }
}

interface RawSessionRow {
  id: number
  started_at: string
  ended_at: string | null
  status: SessionStatus
}

interface RawSessionProblemRow {
  session_id: number
  problem_id: number
  position: number
  outcome: SessionOutcome
  outcome_at: string | null
}

interface RawSegmentRow {
  id: number
  session_id: number
  problem_id: number | null
  started_at: string
  ended_at: string | null
  last_seen_at: string
  edited: number
}

interface RawProblemRow {
  id: number
  key: string
  contest_id: number | null
  idx: string | null
  name: string | null
  group_rating: number | null
  catalogue_rating: number | null
  url: string | null
}

interface LoadedReportRows {
  sessions: ReportSessionInput[]
  sessionProblems: ReportSessionProblemInput[]
  segments: TimeSegmentRecord[]
  problemsById: Map<number, ReportProblemMetadata>
  reflectionsByDate: Map<string, string>
}

function loadAllReportRows(db: DatabaseSync): LoadedReportRows {
  const sessionRows = db
    .prepare('SELECT id, started_at, ended_at, status FROM practice_sessions ORDER BY id ASC;')
    .all() as unknown as RawSessionRow[]

  const sessionProblemRows = db
    .prepare(
      'SELECT session_id, problem_id, position, outcome, outcome_at FROM session_problems ORDER BY session_id ASC, position ASC;'
    )
    .all() as unknown as RawSessionProblemRow[]

  const segmentRows = db
    .prepare(
      'SELECT id, session_id, problem_id, started_at, ended_at, last_seen_at, edited FROM time_segments ORDER BY id ASC;'
    )
    .all() as unknown as RawSegmentRow[]

  const problemRows = db
    .prepare(
      `SELECT p.id, p.key, p.contest_id, p.idx,
              COALESCE(p.name, c.name) AS name,
              p.group_rating,
              p.rel_path,
              COALESCE(p.catalogue_rating, c.rating) AS catalogue_rating,
              p.url
       FROM problems p
       LEFT JOIN catalogue c ON p.contest_id = c.contest_id AND p.idx = c.problem_index;`
    )
    .all() as unknown as Array<RawProblemRow & { rel_path: string | null }>

  const notesRepo = new DailyNotesRepository(db)
  const notes = notesRepo.getAll()
  const reflectionsByDate = new Map<string, string>()
  for (const note of notes) {
    reflectionsByDate.set(note.localDate, note.reflection)
  }

  const problemsById = new Map<number, ReportProblemMetadata>()
  for (const row of problemRows) {
    if (!isTrackedProblemRow(row.group_rating, row.rel_path)) {
      continue
    }
    problemsById.set(row.id, {
      id: row.id,
      key: row.key,
      contestId: row.contest_id,
      idx: row.idx,
      name: row.name,
      groupRating: row.group_rating,
      catalogueRating: row.catalogue_rating,
      url: row.url
    })
  }

  return {
    sessions: sessionRows.map((row) => ({
      id: row.id,
      startedAt: row.started_at,
      endedAt: row.ended_at,
      status: row.status
    })),
    sessionProblems: sessionProblemRows.map((row) => ({
      sessionId: row.session_id,
      problemId: row.problem_id,
      position: row.position,
      outcome: row.outcome,
      outcomeAt: row.outcome_at
    })),
    segments: segmentRows.map((row) => ({
      id: row.id,
      sessionId: row.session_id,
      problemId: row.problem_id,
      startedAt: row.started_at,
      endedAt: row.ended_at,
      lastSeenAt: row.last_seen_at,
      edited: row.edited === 1
    })),
    problemsById,
    reflectionsByDate
  }
}

function addLocalDateRange(
  dates: Set<string>,
  startIso: string,
  endIso: string,
  timeZone: string
): void {
  const startDay = toLocalDateKey(startIso, timeZone)
  const endMs = Date.parse(endIso)
  const startMs = Date.parse(startIso)
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    dates.add(startDay)
    return
  }
  const endDay = toLocalDateKey(endMs - 1, timeZone)
  dates.add(startDay)
  if (endDay === startDay) {
    return
  }
  // Walk day by day (in UTC noon steps around calendar dates) to collect spanned local dates.
  const [sy, sm, sd] = startDay.split('-').map((n) => Number.parseInt(n, 10))
  const [ey, em, ed] = endDay.split('-').map((n) => Number.parseInt(n, 10))
  const cursor = new Date(Date.UTC(sy, sm - 1, sd))
  const limit = new Date(Date.UTC(ey, em - 1, ed))
  while (cursor.getTime() <= limit.getTime()) {
    const yy = String(cursor.getUTCFullYear()).padStart(4, '0')
    const mm = String(cursor.getUTCMonth() + 1).padStart(2, '0')
    const dd = String(cursor.getUTCDate()).padStart(2, '0')
    const key = `${yy}-${mm}-${dd}`
    if (
      computeActiveTimeForLocalDate(
        [{ startedAt: startIso, endedAt: endIso, lastSeenAt: endIso }],
        key,
        timeZone
      ) > 0
    ) {
      dates.add(key)
    }
    cursor.setUTCDate(cursor.getUTCDate() + 1)
  }
}

/**
 * Returns all local dates that have any session, segment, outcome, or reflection in the DB.
 */
export function collectAllReportDates(
  db: DatabaseSync,
  timeZone: string = getSystemTimeZone(),
  extraDates: readonly string[] = []
): string[] {
  const loaded = loadAllReportRows(db)
  const dates = new Set<string>(extraDates)

  for (const session of loaded.sessions) {
    dates.add(toLocalDateKey(session.startedAt, timeZone))
    if (session.endedAt) {
      dates.add(toLocalDateKey(session.endedAt, timeZone))
    }
  }
  for (const sp of loaded.sessionProblems) {
    if (sp.outcomeAt) {
      dates.add(toLocalDateKey(sp.outcomeAt, timeZone))
    }
  }
  for (const seg of loaded.segments) {
    addLocalDateRange(dates, seg.startedAt, seg.endedAt ?? seg.lastSeenAt, timeZone)
  }
  for (const dateKey of loaded.reflectionsByDate.keys()) {
    dates.add(dateKey)
  }

  return Array.from(dates).sort((a, b) => b.localeCompare(a))
}

export function buildDailyReportDataFromDb(
  db: DatabaseSync,
  localDate: string,
  timeZone: string = getSystemTimeZone()
): DailyReportData {
  const loaded = loadAllReportRows(db)
  return aggregateDailyReport({
    localDate,
    timeZone,
    sessions: loaded.sessions,
    sessionProblems: loaded.sessionProblems,
    segments: loaded.segments,
    problemsById: loaded.problemsById,
    reflection: loaded.reflectionsByDate.get(localDate) ?? ''
  })
}

export function buildReportsIndexEntriesFromDb(
  db: DatabaseSync,
  dates: readonly string[],
  timeZone: string = getSystemTimeZone()
): DailyReportIndexEntry[] {
  const loaded = loadAllReportRows(db)
  return dates
    .map((localDate) => {
      const report = aggregateDailyReport({
        localDate,
        timeZone,
        sessions: loaded.sessions,
        sessionProblems: loaded.sessionProblems,
        segments: loaded.segments,
        problemsById: loaded.problemsById,
        reflection: loaded.reflectionsByDate.get(localDate) ?? ''
      })
      return {
        localDate: report.localDate,
        sessionCount: report.sessionCount,
        totalActiveTimeMs: report.totalActiveTimeMs,
        hasTrackedTime: report.hasTrackedTime,
        counts: report.counts,
        hasActivity: report.hasActivity
      }
    })
    .sort((a, b) => b.localDate.localeCompare(a.localDate))
}

export interface ReportDayListItem {
  localDate: string
  sessionCount: number
  solved: number
  attempted: number
  totalActiveTimeMs: number
  hasTrackedTime: boolean
  hasReflection: boolean
  hasActivity: boolean
}

/**
 * Lists dates that have sessions, recorded outcomes, or a non-empty reflection,
 * ordered newest first, with a one-line summary for each date.
 */
export function listReportDaysFromDb(
  db: DatabaseSync,
  timeZone: string = getSystemTimeZone()
): ReportDayListItem[] {
  const loaded = loadAllReportRows(db)
  const candidateDates = new Set<string>()

  for (const session of loaded.sessions) {
    candidateDates.add(toLocalDateKey(session.startedAt, timeZone))
    if (session.endedAt) {
      candidateDates.add(toLocalDateKey(session.endedAt, timeZone))
    }
  }
  for (const sp of loaded.sessionProblems) {
    if (sp.outcomeAt && sp.outcome !== 'pending') {
      candidateDates.add(toLocalDateKey(sp.outcomeAt, timeZone))
    }
  }
  for (const seg of loaded.segments) {
    addLocalDateRange(candidateDates, seg.startedAt, seg.endedAt ?? seg.lastSeenAt, timeZone)
  }
  for (const [dateKey, text] of loaded.reflectionsByDate.entries()) {
    if (text.trim().length > 0) {
      candidateDates.add(dateKey)
    }
  }

  const items: ReportDayListItem[] = []
  for (const localDate of Array.from(candidateDates).sort((a, b) => b.localeCompare(a))) {
    const report = aggregateDailyReport({
      localDate,
      timeZone,
      sessions: loaded.sessions,
      sessionProblems: loaded.sessionProblems,
      segments: loaded.segments,
      problemsById: loaded.problemsById,
      reflection: loaded.reflectionsByDate.get(localDate) ?? ''
    })
    const hasReflection = report.reflection.length > 0
    if (!report.hasActivity && !hasReflection) {
      continue
    }
    items.push({
      localDate: report.localDate,
      sessionCount: report.sessionCount,
      solved: report.counts.solved,
      attempted: report.counts.attempted,
      totalActiveTimeMs: report.totalActiveTimeMs,
      hasTrackedTime: report.hasTrackedTime,
      hasReflection,
      hasActivity: report.hasActivity
    })
  }

  return items
}

/**
 * Computes local dates affected by a specific session's rows (start, end, segments, outcomes).
 */
export function getLocalDatesForSession(
  db: DatabaseSync,
  sessionId: number,
  timeZone: string = getSystemTimeZone()
): string[] {
  const dates = new Set<string>()
  const sessionRow = db
    .prepare('SELECT started_at, ended_at FROM practice_sessions WHERE id = ?;')
    .get(sessionId) as { started_at: string; ended_at: string | null } | undefined
  if (sessionRow) {
    dates.add(toLocalDateKey(sessionRow.started_at, timeZone))
    if (sessionRow.ended_at) {
      dates.add(toLocalDateKey(sessionRow.ended_at, timeZone))
    }
  }

  const spRows = db
    .prepare(
      'SELECT outcome_at FROM session_problems WHERE session_id = ? AND outcome_at IS NOT NULL;'
    )
    .all(sessionId) as Array<{ outcome_at: string }>
  for (const row of spRows) {
    dates.add(toLocalDateKey(row.outcome_at, timeZone))
  }

  const segRows = db
    .prepare('SELECT started_at, ended_at, last_seen_at FROM time_segments WHERE session_id = ?;')
    .all(sessionId) as Array<{ started_at: string; ended_at: string | null; last_seen_at: string }>
  for (const row of segRows) {
    addLocalDateRange(dates, row.started_at, row.ended_at ?? row.last_seen_at, timeZone)
  }

  return Array.from(dates).sort()
}
