import { existsSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

export interface ForeignKeyIssue {
  table: string
  rowid: number
  parent: string
  fkid: number
}

export interface FullIntegrityCheckResult {
  ok: boolean
  integrityOk: boolean
  integrityMessages: string[]
  foreignKeyIssues: ForeignKeyIssue[]
  summary: string
}

export interface ApiCacheStats {
  catalogueRowCount: number
  approxBytes: number
  lastCatalogueSyncAt: string | null
  submissionRowCount: number
  ratingHistoryRowCount: number
  lastSubmissionsSyncAt: string | null
}

export interface ClearApiCacheResult {
  catalogueRowsRemoved: number
  submissionsRemoved: number
  ratingHistoryRemoved: number
}

export interface RestoreCandidateValidation {
  ok: boolean
  filePath: string
  workspaceId: string | null
  canonicalPath: string | null
  schemaVersion: number
  problemCount: number
  sessionCount: number
  submissionCount: number
  integrityMessages: string[]
  willAdoptWorkspaceId: boolean
  adoptReason: string | null
  error: string | null
}

export const EXPORT_FORMAT_VERSION = 1

export interface ExportDataPayload {
  formatVersion: typeof EXPORT_FORMAT_VERSION
  exportedAt: string
  appVersion: string
  workspaceId: string | null
  includeSubmissions: boolean
  problems: Array<{
    id: number
    key: string
    contestId: number | null
    idx: string | null
    name: string | null
    groupRating: number | null
    catalogueRating: number | null
    url: string | null
    status: string
    relPath: string | null
    firstAttemptedAt: string | null
    lastAttemptedAt: string | null
    solvedAt: string | null
    notes: string | null
    createdAt: string
  }>
  problemTags: Array<{
    problemId: number
    tag: string
  }>
  statusHistory: Array<{
    id: number
    problemId: number
    fromStatus: string | null
    toStatus: string
    at: string
    reason: string
    sessionId: number | null
  }>
  sessions: Array<{
    id: number
    startedAt: string
    endedAt: string | null
    status: string
    targetCount: number | null
    targetMinutes: number | null
    lastSeenAt: string
    currentProblemId: number | null
    needsRecoveryDecision: boolean
  }>
  sessionProblems: Array<{
    sessionId: number
    problemId: number
    position: number
    outcome: string
    outcomeAt: string | null
  }>
  timeSegments: Array<{
    id: number
    sessionId: number
    problemId: number | null
    startedAt: string
    endedAt: string | null
    lastSeenAt: string
    edited: boolean
  }>
  dailyNotes: Array<{
    localDate: string
    reflection: string
    updatedAt: string
  }>
  submissions?: Array<{
    submissionId: number
    contestId: number
    problemIndex: string
    problemKey: string
    verdict: string | null
    creationTime: number
    language: string | null
  }>
}

function tableExists(db: DatabaseSync, tableName: string): boolean {
  const row = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?;")
    .get(tableName)
  return Boolean(row)
}

function countTableRows(db: DatabaseSync, tableName: string): number {
  if (!tableExists(db, tableName)) return 0
  const row = db.prepare(`SELECT COUNT(*) AS count FROM "${tableName}";`).get() as
    { count?: number } | undefined
  return typeof row?.count === 'number' ? row.count : 0
}

export function getApiCacheStats(db: DatabaseSync): ApiCacheStats {
  const catalogueRowCount = countTableRows(db, 'catalogue')
  let approxBytes = 0
  if (catalogueRowCount > 0 && tableExists(db, 'catalogue')) {
    try {
      const sizeRow = db
        .prepare(
          `SELECT COALESCE(SUM(
            LENGTH(COALESCE(name, '')) +
            LENGTH(COALESCE(tags, '')) +
            LENGTH(COALESCE(problem_index, '')) +
            16
          ), 0) AS bytes FROM catalogue;`
        )
        .get() as { bytes?: number } | undefined
      approxBytes = typeof sizeRow?.bytes === 'number' ? sizeRow.bytes : 0
    } catch {
      approxBytes = 0
    }
  }

  let lastCatalogueSyncAt: string | null = null
  if (tableExists(db, 'catalogue_meta')) {
    const row = db.prepare('SELECT fetched_at FROM catalogue_meta WHERE id = 1;').get() as
      { fetched_at?: string | null } | undefined
    lastCatalogueSyncAt = typeof row?.fetched_at === 'string' ? row.fetched_at : null
  }

  const submissionRowCount = countTableRows(db, 'submissions')
  const ratingHistoryRowCount = countTableRows(db, 'rating_history')
  let lastSubmissionsSyncAt: string | null = null
  if (tableExists(db, 'sync_meta')) {
    const row = db.prepare('SELECT last_synced_at FROM sync_meta WHERE id = 1;').get() as
      { last_synced_at?: string | null } | undefined
    lastSubmissionsSyncAt = typeof row?.last_synced_at === 'string' ? row.last_synced_at : null
  }

  return {
    catalogueRowCount,
    approxBytes,
    lastCatalogueSyncAt,
    submissionRowCount,
    ratingHistoryRowCount,
    lastSubmissionsSyncAt
  }
}

export function runFullIntegrityCheck(db: DatabaseSync): FullIntegrityCheckResult {
  const integrityRows = db.prepare('PRAGMA integrity_check;').all() as Array<{
    integrity_check: string
  }>
  const integrityMessages = integrityRows.map((r) => String(r.integrity_check))
  const integrityOk = integrityMessages.length === 1 && integrityMessages[0] === 'ok'

  const fkRows = db.prepare('PRAGMA foreign_key_check;').all() as Array<{
    table: string
    rowid: number
    parent: string
    fkid: number
  }>
  const foreignKeyIssues: ForeignKeyIssue[] = fkRows.map((r) => ({
    table: String(r.table),
    rowid: Number(r.rowid),
    parent: String(r.parent),
    fkid: Number(r.fkid)
  }))

  const ok = integrityOk && foreignKeyIssues.length === 0
  let summary: string
  if (ok) {
    summary = 'Database integrity check passed with no errors or broken references.'
  } else {
    const parts: string[] = []
    if (!integrityOk) {
      parts.push(`SQLite integrity check reported ${integrityMessages.length} issue(s).`)
    }
    if (foreignKeyIssues.length > 0) {
      parts.push(`Foreign key check found ${foreignKeyIssues.length} broken reference(s).`)
    }
    parts.push('Consider restoring from a recent backup or snapshot.')
    summary = parts.join(' ')
  }

  return {
    ok,
    integrityOk,
    integrityMessages,
    foreignKeyIssues,
    summary
  }
}

export function clearApiCache(
  db: DatabaseSync,
  options: { clearSubmissions?: boolean } = {}
): ClearApiCacheResult {
  const clearSubmissions = Boolean(options.clearSubmissions)

  db.exec('BEGIN IMMEDIATE;')
  try {
    let catalogueRowsRemoved = 0
    if (tableExists(db, 'catalogue')) {
      catalogueRowsRemoved = countTableRows(db, 'catalogue')
      db.exec('DELETE FROM catalogue;')
    }
    if (tableExists(db, 'catalogue_meta')) {
      db.exec('DELETE FROM catalogue_meta;')
    }

    let submissionsRemoved = 0
    let ratingHistoryRemoved = 0
    if (clearSubmissions) {
      if (tableExists(db, 'submissions')) {
        submissionsRemoved = countTableRows(db, 'submissions')
        db.exec('DELETE FROM submissions;')
      }
      if (tableExists(db, 'rating_history')) {
        ratingHistoryRemoved = countTableRows(db, 'rating_history')
        db.exec('DELETE FROM rating_history;')
      }
      if (tableExists(db, 'sync_meta')) {
        db.exec('DELETE FROM sync_meta;')
      }
      if (tableExists(db, 'sync_suggestion_ignores')) {
        db.exec('DELETE FROM sync_suggestion_ignores;')
      }
    }

    db.exec('COMMIT;')
    return {
      catalogueRowsRemoved,
      submissionsRemoved,
      ratingHistoryRemoved
    }
  } catch (err) {
    try {
      db.exec('ROLLBACK;')
    } catch {
      // Ignore rollback failure so original error surfaces.
    }
    throw err
  }
}

export function buildExportPayload(
  db: DatabaseSync,
  options: {
    includeSubmissions?: boolean
    appVersion: string
    workspaceId: string | null
    exportedAt?: string
  }
): ExportDataPayload {
  const includeSubmissions = Boolean(options.includeSubmissions)

  const problems = tableExists(db, 'problems')
    ? (
        db
          .prepare(
            `SELECT id, key, contest_id, idx, name, group_rating, catalogue_rating, url,
                    status, rel_path, first_attempted_at, last_attempted_at, solved_at, notes, created_at
             FROM problems
             ORDER BY id ASC;`
          )
          .all() as Array<{
          id: number
          key: string
          contest_id: number | null
          idx: string | null
          name: string | null
          group_rating: number | null
          catalogue_rating: number | null
          url: string | null
          status: string
          rel_path: string | null
          first_attempted_at: string | null
          last_attempted_at: string | null
          solved_at: string | null
          notes: string | null
          created_at: string
        }>
      ).map((r) => ({
        id: r.id,
        key: r.key,
        contestId: r.contest_id,
        idx: r.idx,
        name: r.name,
        groupRating: r.group_rating,
        catalogueRating: r.catalogue_rating,
        url: r.url,
        status: r.status,
        relPath: r.rel_path,
        firstAttemptedAt: r.first_attempted_at,
        lastAttemptedAt: r.last_attempted_at,
        solvedAt: r.solved_at,
        notes: r.notes,
        createdAt: r.created_at
      }))
    : []

  const problemTags = tableExists(db, 'problem_tags')
    ? (
        db
          .prepare('SELECT problem_id, tag FROM problem_tags ORDER BY problem_id ASC, tag ASC;')
          .all() as Array<{ problem_id: number; tag: string }>
      ).map((r) => ({
        problemId: r.problem_id,
        tag: r.tag
      }))
    : []

  const statusHistory = tableExists(db, 'problem_status_history')
    ? (
        db
          .prepare(
            `SELECT id, problem_id, from_status, to_status, at, reason, session_id
             FROM problem_status_history
             ORDER BY id ASC;`
          )
          .all() as Array<{
          id: number
          problem_id: number
          from_status: string | null
          to_status: string
          at: string
          reason: string
          session_id: number | null
        }>
      ).map((r) => ({
        id: r.id,
        problemId: r.problem_id,
        fromStatus: r.from_status,
        toStatus: r.to_status,
        at: r.at,
        reason: r.reason,
        sessionId: r.session_id
      }))
    : []

  const sessions = tableExists(db, 'practice_sessions')
    ? (
        db
          .prepare(
            `SELECT id, started_at, ended_at, status, target_count, target_minutes,
                    last_seen_at, current_problem_id, needs_recovery_decision
             FROM practice_sessions
             ORDER BY id ASC;`
          )
          .all() as Array<{
          id: number
          started_at: string
          ended_at: string | null
          status: string
          target_count: number | null
          target_minutes: number | null
          last_seen_at: string
          current_problem_id: number | null
          needs_recovery_decision: number
        }>
      ).map((r) => ({
        id: r.id,
        startedAt: r.started_at,
        endedAt: r.ended_at,
        status: r.status,
        targetCount: r.target_count,
        targetMinutes: r.target_minutes,
        lastSeenAt: r.last_seen_at,
        currentProblemId: r.current_problem_id,
        needsRecoveryDecision: r.needs_recovery_decision === 1
      }))
    : []

  const sessionProblems = tableExists(db, 'session_problems')
    ? (
        db
          .prepare(
            `SELECT session_id, problem_id, position, outcome, outcome_at
             FROM session_problems
             ORDER BY session_id ASC, position ASC;`
          )
          .all() as Array<{
          session_id: number
          problem_id: number
          position: number
          outcome: string
          outcome_at: string | null
        }>
      ).map((r) => ({
        sessionId: r.session_id,
        problemId: r.problem_id,
        position: r.position,
        outcome: r.outcome,
        outcomeAt: r.outcome_at
      }))
    : []

  const timeSegments = tableExists(db, 'time_segments')
    ? (
        db
          .prepare(
            `SELECT id, session_id, problem_id, started_at, ended_at, last_seen_at, edited
             FROM time_segments
             ORDER BY id ASC;`
          )
          .all() as Array<{
          id: number
          session_id: number
          problem_id: number | null
          started_at: string
          ended_at: string | null
          last_seen_at: string
          edited: number
        }>
      ).map((r) => ({
        id: r.id,
        sessionId: r.session_id,
        problemId: r.problem_id,
        startedAt: r.started_at,
        endedAt: r.ended_at,
        lastSeenAt: r.last_seen_at,
        edited: r.edited === 1
      }))
    : []

  const dailyNotes = tableExists(db, 'daily_notes')
    ? (
        db
          .prepare(
            'SELECT local_date, reflection, updated_at FROM daily_notes ORDER BY local_date ASC;'
          )
          .all() as Array<{ local_date: string; reflection: string; updated_at: string }>
      ).map((r) => ({
        localDate: r.local_date,
        reflection: r.reflection,
        updatedAt: r.updated_at
      }))
    : []

  const payload: ExportDataPayload = {
    formatVersion: EXPORT_FORMAT_VERSION,
    exportedAt: options.exportedAt ?? new Date().toISOString(),
    appVersion: options.appVersion,
    workspaceId: options.workspaceId,
    includeSubmissions,
    problems,
    problemTags,
    statusHistory,
    sessions,
    sessionProblems,
    timeSegments,
    dailyNotes
  }

  if (includeSubmissions && tableExists(db, 'submissions')) {
    payload.submissions = (
      db
        .prepare(
          `SELECT submission_id, contest_id, problem_index, verdict, creation_time, language
           FROM submissions
           ORDER BY submission_id ASC;`
        )
        .all() as Array<{
        submission_id: number
        contest_id: number
        problem_index: string
        verdict: string | null
        creation_time: number
        language: string | null
      }>
    ).map((r) => ({
      submissionId: r.submission_id,
      contestId: r.contest_id,
      problemIndex: r.problem_index,
      problemKey: `${r.contest_id}:${r.problem_index}`,
      verdict: r.verdict,
      creationTime: r.creation_time,
      language: r.language
    }))
  }

  return payload
}

/**
 * Returns true when an open workspace database is "fresh":
 * no practice sessions, no daily notes, and no status history entries beyond initial 'import'.
 */
export function isWorkspaceDbFresh(db: DatabaseSync): boolean {
  if (countTableRows(db, 'practice_sessions') > 0) {
    return false
  }
  if (countTableRows(db, 'daily_notes') > 0) {
    return false
  }
  if (tableExists(db, 'problem_status_history')) {
    const row = db
      .prepare("SELECT COUNT(*) AS count FROM problem_status_history WHERE reason != 'import';")
      .get() as { count?: number } | undefined
    if (typeof row?.count === 'number' && row.count > 0) {
      return false
    }
  }
  return true
}

function normalizePathForComparison(
  rawPath: string,
  caseInsensitive: boolean = process.platform === 'win32'
): string {
  let normalized = rawPath.replace(/\\/g, '/')
  if (/^[A-Za-z]:\/+$/.test(normalized)) {
    normalized = `${normalized.slice(0, 2)}/`
  } else if (/^\/+$/.test(normalized)) {
    normalized = '/'
  } else {
    normalized = normalized.replace(/\/+$/, '')
  }
  return caseInsensitive ? normalized.toLowerCase() : normalized
}

/**
 * Validates a backup/snapshot file before restoring:
 * - File exists and opens as a SQLite database
 * - PRAGMA integrity_check returns 'ok'
 * - schema_migrations max version <= maxSchemaVersion (older ones migrate after restore)
 * - meta.workspace_id matches expectedWorkspaceId, OR (exception):
 *   allowAdoptWorkspaceId is true (open DB is fresh) AND backup canonical_path matches expectedCanonicalPath
 */
export function validateRestoreCandidateFile(
  filePath: string,
  options: {
    expectedWorkspaceId: string
    expectedCanonicalPath?: string | null
    allowAdoptWhenFresh?: boolean
    maxSchemaVersion: number
  }
): RestoreCandidateValidation {
  if (!existsSync(filePath)) {
    return {
      ok: false,
      filePath,
      workspaceId: null,
      canonicalPath: null,
      schemaVersion: 0,
      problemCount: 0,
      sessionCount: 0,
      submissionCount: 0,
      integrityMessages: [],
      willAdoptWorkspaceId: false,
      adoptReason: null,
      error: 'The selected backup file does not exist.'
    }
  }

  let ro: DatabaseSync | null = null
  try {
    ro = new DatabaseSync(filePath, { readOnly: true })
    const integrityRows = ro.prepare('PRAGMA integrity_check;').all() as Array<{
      integrity_check: string
    }>
    const integrityMessages = integrityRows.map((r) => String(r.integrity_check))
    if (integrityMessages.length !== 1 || integrityMessages[0] !== 'ok') {
      return {
        ok: false,
        filePath,
        workspaceId: null,
        canonicalPath: null,
        schemaVersion: 0,
        problemCount: 0,
        sessionCount: 0,
        submissionCount: 0,
        integrityMessages,
        willAdoptWorkspaceId: false,
        adoptReason: null,
        error: `Backup file failed SQLite integrity check: ${integrityMessages[0] ?? 'corrupt database'}.`
      }
    }

    let workspaceId: string | null = null
    let canonicalPath: string | null = null
    if (tableExists(ro, 'meta')) {
      const metaRow = ro
        .prepare('SELECT workspace_id, canonical_path FROM meta WHERE id = 1;')
        .get() as { workspace_id?: string; canonical_path?: string } | undefined
      workspaceId = typeof metaRow?.workspace_id === 'string' ? metaRow.workspace_id : null
      canonicalPath = typeof metaRow?.canonical_path === 'string' ? metaRow.canonical_path : null
    }

    if (!workspaceId) {
      return {
        ok: false,
        filePath,
        workspaceId: null,
        canonicalPath: null,
        schemaVersion: 0,
        problemCount: 0,
        sessionCount: 0,
        submissionCount: 0,
        integrityMessages,
        willAdoptWorkspaceId: false,
        adoptReason: null,
        error: 'Backup file is missing workspace metadata and cannot be restored safely.'
      }
    }

    let schemaVersion = 0
    if (tableExists(ro, 'schema_migrations')) {
      const verRow = ro.prepare('SELECT MAX(version) AS version FROM schema_migrations;').get() as
        { version?: number | null } | undefined
      schemaVersion = typeof verRow?.version === 'number' ? verRow.version : 0
    }

    if (schemaVersion > options.maxSchemaVersion) {
      return {
        ok: false,
        filePath,
        workspaceId,
        canonicalPath,
        schemaVersion,
        problemCount: 0,
        sessionCount: 0,
        submissionCount: 0,
        integrityMessages,
        willAdoptWorkspaceId: false,
        adoptReason: null,
        error: `Backup schema version (v${schemaVersion}) is newer than this app supports (v${options.maxSchemaVersion}). Update the app before restoring.`
      }
    }

    let willAdoptWorkspaceId = false
    let adoptReason: string | null = null

    if (workspaceId !== options.expectedWorkspaceId) {
      const pathsMatch = Boolean(
        canonicalPath &&
        options.expectedCanonicalPath &&
        normalizePathForComparison(canonicalPath) ===
          normalizePathForComparison(options.expectedCanonicalPath)
      )
      if (options.allowAdoptWhenFresh && pathsMatch) {
        willAdoptWorkspaceId = true
        adoptReason = `This backup has a different workspace ID (${workspaceId}), but your current database is fresh and matches the same workspace folder. Restoring will adopt the backup's workspace ID.`
      } else {
        return {
          ok: false,
          filePath,
          workspaceId,
          canonicalPath,
          schemaVersion,
          problemCount: 0,
          sessionCount: 0,
          submissionCount: 0,
          integrityMessages,
          willAdoptWorkspaceId: false,
          adoptReason: null,
          error: `This backup belongs to a different workspace (${workspaceId}). Expected ${options.expectedWorkspaceId}.`
        }
      }
    }

    const problemCount = countTableRows(ro, 'problems')
    const sessionCount = countTableRows(ro, 'practice_sessions')
    const submissionCount = countTableRows(ro, 'submissions')

    return {
      ok: true,
      filePath,
      workspaceId,
      canonicalPath,
      schemaVersion,
      problemCount,
      sessionCount,
      submissionCount,
      integrityMessages,
      willAdoptWorkspaceId,
      adoptReason,
      error: null
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return {
      ok: false,
      filePath,
      workspaceId: null,
      canonicalPath: null,
      schemaVersion: 0,
      problemCount: 0,
      sessionCount: 0,
      submissionCount: 0,
      integrityMessages: [],
      willAdoptWorkspaceId: false,
      adoptReason: null,
      error: `Selected file is not a valid SQLite backup database: ${message}`
    }
  } finally {
    if (ro?.isOpen) {
      ro.close()
    }
  }
}
