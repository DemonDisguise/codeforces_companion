import type { DatabaseSync, StatementSync } from 'node:sqlite'
import {
  buildProblemAttemptHistory,
  computeActiveTimeForLocalDate,
  computePracticeStreaks,
  computeProblemActiveTimeMap,
  computeSessionActiveTimeMs,
  getSystemTimeZone,
  MAX_HEARTBEAT_GAP_MS,
  parseUtcMs,
  toLocalDateKey,
  toUtcIso,
  type Clock,
  type OutcomeEvent,
  type PracticeSessionRecord,
  type PracticeSessionSnapshot,
  type PracticeStreakResult,
  type ProblemAttemptHistorySummary,
  type RawProblemSessionRow,
  type SessionOutcome,
  type SessionProblemEntry,
  type SessionRecoveryDecision,
  type SessionStatus,
  type TimeSegmentRecord
} from '../../core'
import { withTransaction } from '../connection'

interface SessionRow {
  id: number
  started_at: string
  ended_at: string | null
  status: SessionStatus
  target_count: number | null
  target_minutes: number | null
  last_seen_at: string
  current_problem_id: number | null
  needs_recovery_decision: number
}

interface SessionProblemRow {
  session_id: number
  problem_id: number
  position: number
  outcome: SessionOutcome
  outcome_at: string | null
}

interface TimeSegmentRow {
  id: number
  session_id: number
  problem_id: number | null
  started_at: string
  ended_at: string | null
  last_seen_at: string
  edited: number
}

export interface StartSessionInput {
  problemIds: number[]
  currentProblemId?: number | null
  targetCount?: number | null
  targetMinutes?: number | null
}

export type QueueUpdateOp =
  | { type: 'add'; problemIds: number[] }
  | { type: 'remove'; problemId: number }
  | { type: 'reorder'; orderedProblemIds: number[] }

export type EditSegmentInput =
  | {
      segmentId: number
      action: 'delete'
    }
  | {
      segmentId: number
      action: 'update'
      durationMs?: number
      startedAt?: string
      endedAt?: string
    }

export interface HeartbeatUpdateResult {
  snapshot: PracticeSessionSnapshot
  sleepGapDetected: boolean
  clockMovedBackwards: boolean
}

export interface StartupSessionRecoveryResult {
  recoveredSessionIds: number[]
  currentSession: PracticeSessionSnapshot | null
}

export interface PracticeStatsResult {
  timeZone: string
  todayLocalDate: string
  activeTimeTodayMs: number
  streaks: PracticeStreakResult
}

function mapSessionRow(row: SessionRow): PracticeSessionRecord {
  return {
    id: row.id,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    status: row.status,
    targetCount: row.target_count,
    targetMinutes: row.target_minutes,
    lastSeenAt: row.last_seen_at,
    currentProblemId: row.current_problem_id,
    needsRecoveryDecision: row.needs_recovery_decision === 1
  }
}

function mapSessionProblemRow(row: SessionProblemRow): SessionProblemEntry {
  return {
    problemId: row.problem_id,
    position: row.position,
    outcome: row.outcome,
    outcomeAt: row.outcome_at
  }
}

function mapTimeSegmentRow(row: TimeSegmentRow): TimeSegmentRecord {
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

function dedupeProblemIds(ids: readonly number[]): number[] {
  const seen = new Set<number>()
  const result: number[] = []
  for (const id of ids) {
    if (!Number.isInteger(id) || id <= 0) {
      throw new Error(`Invalid problem ID: ${String(id)}`)
    }
    if (!seen.has(id)) {
      seen.add(id)
      result.push(id)
    }
  }
  return result
}

export class SessionsRepository {
  private readonly db: DatabaseSync
  private readonly clock: Clock

  private readonly selectCurrentSessionStmt: StatementSync
  private readonly selectSessionByIdStmt: StatementSync
  private readonly selectQueueStmt: StatementSync
  private readonly selectSegmentsStmt: StatementSync
  private readonly selectOpenSegmentsForSessionStmt: StatementSync
  private readonly selectAllOpenSegmentsStmt: StatementSync
  private readonly selectUnfinishedSessionsStmt: StatementSync
  private readonly insertSessionStmt: StatementSync
  private readonly insertQueueItemStmt: StatementSync
  private readonly insertSegmentStmt: StatementSync
  private readonly closeSegmentStmt: StatementSync
  private readonly updateSegmentHeartbeatStmt: StatementSync
  private readonly updateSessionHeartbeatStmt: StatementSync
  private readonly updateSessionStateStmt: StatementSync
  private readonly updateProblemOutcomeStmt: StatementSync

  constructor(db: DatabaseSync, clock: Clock = () => Date.now()) {
    this.db = db
    this.clock = clock

    this.selectCurrentSessionStmt = db.prepare(`
      SELECT id, started_at, ended_at, status, target_count, target_minutes,
             last_seen_at, current_problem_id, needs_recovery_decision
      FROM practice_sessions
      WHERE status IN ('active', 'paused')
      ORDER BY id DESC
      LIMIT 1;
    `)

    this.selectSessionByIdStmt = db.prepare(`
      SELECT id, started_at, ended_at, status, target_count, target_minutes,
             last_seen_at, current_problem_id, needs_recovery_decision
      FROM practice_sessions
      WHERE id = ?;
    `)

    this.selectQueueStmt = db.prepare(`
      SELECT session_id, problem_id, position, outcome, outcome_at
      FROM session_problems
      WHERE session_id = ?
      ORDER BY position ASC;
    `)

    this.selectSegmentsStmt = db.prepare(`
      SELECT id, session_id, problem_id, started_at, ended_at, last_seen_at, edited
      FROM time_segments
      WHERE session_id = ?
      ORDER BY started_at ASC, id ASC;
    `)

    this.selectOpenSegmentsForSessionStmt = db.prepare(`
      SELECT id, session_id, problem_id, started_at, ended_at, last_seen_at, edited
      FROM time_segments
      WHERE session_id = ? AND ended_at IS NULL
      ORDER BY id ASC;
    `)

    this.selectAllOpenSegmentsStmt = db.prepare(`
      SELECT id, session_id, problem_id, started_at, ended_at, last_seen_at, edited
      FROM time_segments
      WHERE ended_at IS NULL
      ORDER BY id ASC;
    `)

    this.selectUnfinishedSessionsStmt = db.prepare(`
      SELECT id, started_at, ended_at, status, target_count, target_minutes,
             last_seen_at, current_problem_id, needs_recovery_decision
      FROM practice_sessions
      WHERE status IN ('active', 'paused')
      ORDER BY id ASC;
    `)

    this.insertSessionStmt = db.prepare(`
      INSERT INTO practice_sessions (
        started_at, ended_at, status, target_count, target_minutes,
        last_seen_at, current_problem_id, needs_recovery_decision
      )
      VALUES (?, NULL, 'active', ?, ?, ?, ?, 0);
    `)

    this.insertQueueItemStmt = db.prepare(`
      INSERT INTO session_problems (session_id, problem_id, position, outcome, outcome_at)
      VALUES (?, ?, ?, 'pending', NULL);
    `)

    this.insertSegmentStmt = db.prepare(`
      INSERT INTO time_segments (session_id, problem_id, started_at, ended_at, last_seen_at, edited)
      VALUES (?, ?, ?, NULL, ?, 0);
    `)

    this.closeSegmentStmt = db.prepare(`
      UPDATE time_segments
      SET ended_at = ?, last_seen_at = ?
      WHERE id = ?;
    `)

    this.updateSegmentHeartbeatStmt = db.prepare(`
      UPDATE time_segments
      SET last_seen_at = ?
      WHERE id = ?;
    `)

    this.updateSessionHeartbeatStmt = db.prepare(`
      UPDATE practice_sessions
      SET last_seen_at = ?
      WHERE id = ?;
    `)

    this.updateSessionStateStmt = db.prepare(`
      UPDATE practice_sessions
      SET status = ?, ended_at = ?, last_seen_at = ?, current_problem_id = ?, needs_recovery_decision = ?
      WHERE id = ?;
    `)

    this.updateProblemOutcomeStmt = db.prepare(`
      UPDATE session_problems
      SET outcome = ?, outcome_at = ?
      WHERE session_id = ? AND problem_id = ?;
    `)
  }

  private buildSnapshot(row: SessionRow): PracticeSessionSnapshot {
    const session = mapSessionRow(row)
    const queueRows = this.selectQueueStmt.all(session.id) as unknown as SessionProblemRow[]
    const segmentRows = this.selectSegmentsStmt.all(session.id) as unknown as TimeSegmentRow[]
    const queue = queueRows.map(mapSessionProblemRow)
    const segments = segmentRows.map(mapTimeSegmentRow)

    return {
      session,
      queue,
      segments,
      totalActiveTimeMs: computeSessionActiveTimeMs(segments),
      problemActiveTimeMs: computeProblemActiveTimeMap(segments)
    }
  }

  private requireSessionRow(sessionId: number): SessionRow {
    const row = this.selectSessionByIdStmt.get(sessionId) as SessionRow | undefined
    if (!row) {
      throw new Error(`Practice session ${sessionId} not found.`)
    }
    return row
  }

  private closeOpenSegments(sessionId: number, closeAtMs: number): boolean {
    const openRows = this.selectOpenSegmentsForSessionStmt.all(
      sessionId
    ) as unknown as TimeSegmentRow[]
    if (openRows.length === 0) {
      return false
    }
    for (const seg of openRows) {
      const startMs = parseUtcMs(seg.started_at)
      const prevLastSeenMs = parseUtcMs(seg.last_seen_at)
      const clampedEndMs = Math.max(startMs, closeAtMs)
      const nextLastSeenMs = Math.max(prevLastSeenMs, clampedEndMs)
      this.closeSegmentStmt.run(toUtcIso(clampedEndMs), toUtcIso(nextLastSeenMs), seg.id)
    }
    return true
  }

  getCurrentSession(): PracticeSessionSnapshot | null {
    const row = this.selectCurrentSessionStmt.get() as SessionRow | undefined
    return row ? this.buildSnapshot(row) : null
  }

  getSessionById(sessionId: number): PracticeSessionSnapshot | null {
    const row = this.selectSessionByIdStmt.get(sessionId) as SessionRow | undefined
    return row ? this.buildSnapshot(row) : null
  }

  startSession(input: StartSessionInput): PracticeSessionSnapshot {
    const uniqueIds = dedupeProblemIds(input.problemIds)
    const currentProblemId =
      input.currentProblemId !== undefined
        ? input.currentProblemId
        : uniqueIds.length > 0
          ? uniqueIds[0]
          : null

    if (currentProblemId !== null && !uniqueIds.includes(currentProblemId)) {
      throw new Error(`Current problem ${currentProblemId} is not in the session queue.`)
    }

    if (
      input.targetCount !== undefined &&
      input.targetCount !== null &&
      (!Number.isInteger(input.targetCount) || input.targetCount <= 0)
    ) {
      throw new Error('targetCount must be a positive integer.')
    }
    if (
      input.targetMinutes !== undefined &&
      input.targetMinutes !== null &&
      (!Number.isInteger(input.targetMinutes) || input.targetMinutes <= 0)
    ) {
      throw new Error('targetMinutes must be a positive integer.')
    }

    return withTransaction(this.db, () => {
      const existing = this.selectCurrentSessionStmt.get() as SessionRow | undefined
      if (existing) {
        throw new Error(
          `An unfinished session (#${existing.id}, status=${existing.status}) already exists.`
        )
      }

      const nowIso = toUtcIso(this.clock())
      const result = this.insertSessionStmt.run(
        nowIso,
        input.targetCount ?? null,
        input.targetMinutes ?? null,
        nowIso,
        currentProblemId
      )
      const sessionId = Number(result.lastInsertRowid)

      for (let i = 0; i < uniqueIds.length; i++) {
        this.insertQueueItemStmt.run(sessionId, uniqueIds[i], i)
      }

      if (currentProblemId !== null) {
        this.insertSegmentStmt.run(sessionId, currentProblemId, nowIso, nowIso)
      }

      return this.buildSnapshot(this.requireSessionRow(sessionId))
    })
  }

  setCurrentProblem(sessionId: number, problemId: number | null): PracticeSessionSnapshot {
    return withTransaction(this.db, () => {
      const row = this.requireSessionRow(sessionId)
      if (row.status === 'ended') {
        throw new Error('Cannot switch current problem on an ended session.')
      }

      const queueRows = this.selectQueueStmt.all(sessionId) as unknown as SessionProblemRow[]
      if (problemId !== null && !queueRows.some((item) => item.problem_id === problemId)) {
        throw new Error(`Problem ${problemId} is not in session #${sessionId} queue.`)
      }

      if (row.current_problem_id === problemId) {
        return this.buildSnapshot(row)
      }

      const nowMs = this.clock()
      const closeAtMs = Math.max(parseUtcMs(row.last_seen_at), nowMs)
      this.closeOpenSegments(sessionId, closeAtMs)

      const nowIso = toUtcIso(nowMs)
      const nextLastSeenIso = toUtcIso(closeAtMs)
      this.updateSessionStateStmt.run(
        row.status,
        row.ended_at,
        nextLastSeenIso,
        problemId,
        row.needs_recovery_decision,
        sessionId
      )

      if (row.status === 'active' && problemId !== null) {
        this.insertSegmentStmt.run(sessionId, problemId, nowIso, nowIso)
      }

      return this.buildSnapshot(this.requireSessionRow(sessionId))
    })
  }

  pauseSession(sessionId: number): PracticeSessionSnapshot {
    return withTransaction(this.db, () => {
      const row = this.requireSessionRow(sessionId)
      if (row.status === 'ended') {
        throw new Error('Cannot pause an ended session.')
      }
      if (row.status === 'paused') {
        return this.buildSnapshot(row)
      }

      const nowMs = this.clock()
      const closeAtMs = Math.max(parseUtcMs(row.last_seen_at), nowMs)
      this.closeOpenSegments(sessionId, closeAtMs)

      this.updateSessionStateStmt.run(
        'paused',
        row.ended_at,
        toUtcIso(closeAtMs),
        row.current_problem_id,
        row.needs_recovery_decision,
        sessionId
      )

      return this.buildSnapshot(this.requireSessionRow(sessionId))
    })
  }

  resumeSession(sessionId: number): PracticeSessionSnapshot {
    return withTransaction(this.db, () => {
      const row = this.requireSessionRow(sessionId)
      if (row.status === 'ended') {
        throw new Error('Cannot resume an ended session.')
      }
      if (row.status === 'active') {
        return this.buildSnapshot(row)
      }

      const nowMs = this.clock()
      const nowIso = toUtcIso(nowMs)
      const nextLastSeenIso = toUtcIso(Math.max(parseUtcMs(row.last_seen_at), nowMs))

      this.updateSessionStateStmt.run(
        'active',
        row.ended_at,
        nextLastSeenIso,
        row.current_problem_id,
        0,
        sessionId
      )

      if (row.current_problem_id !== null) {
        const queueRows = this.selectQueueStmt.all(sessionId) as unknown as SessionProblemRow[]
        const currentEntry = queueRows.find((q) => q.problem_id === row.current_problem_id)
        if (currentEntry && currentEntry.outcome === 'pending') {
          this.insertSegmentStmt.run(sessionId, currentEntry.problem_id, nowIso, nowIso)
        }
      }

      return this.buildSnapshot(this.requireSessionRow(sessionId))
    })
  }

  finishSession(sessionId: number): PracticeSessionSnapshot {
    return withTransaction(this.db, () => {
      const row = this.requireSessionRow(sessionId)
      if (row.status === 'ended') {
        return this.buildSnapshot(row)
      }

      const nowMs = this.clock()
      const endMs = Math.max(parseUtcMs(row.started_at), parseUtcMs(row.last_seen_at), nowMs)
      const endIso = toUtcIso(endMs)

      this.closeOpenSegments(sessionId, endMs)
      this.updateSessionStateStmt.run('ended', endIso, endIso, row.current_problem_id, 0, sessionId)

      return this.buildSnapshot(this.requireSessionRow(sessionId))
    })
  }

  recordOutcome(
    sessionId: number,
    outcome: Exclude<SessionOutcome, 'pending'>
  ): PracticeSessionSnapshot {
    return withTransaction(this.db, () => {
      const row = this.requireSessionRow(sessionId)
      if (row.status === 'ended') {
        throw new Error('Cannot record outcome on an ended session.')
      }
      if (row.current_problem_id === null) {
        throw new Error('No current problem selected to record an outcome.')
      }

      const nowMs = this.clock()
      const closeAtMs = Math.max(parseUtcMs(row.last_seen_at), nowMs)
      const nowIso = toUtcIso(nowMs)
      this.closeOpenSegments(sessionId, closeAtMs)

      this.updateProblemOutcomeStmt.run(outcome, nowIso, sessionId, row.current_problem_id)
      this.updateSessionStateStmt.run(
        row.status,
        row.ended_at,
        toUtcIso(closeAtMs),
        null,
        row.needs_recovery_decision,
        sessionId
      )

      return this.buildSnapshot(this.requireSessionRow(sessionId))
    })
  }

  updateQueue(sessionId: number, op: QueueUpdateOp): PracticeSessionSnapshot {
    return withTransaction(this.db, () => {
      const row = this.requireSessionRow(sessionId)
      if (row.status === 'ended') {
        throw new Error('Cannot modify queue of an ended session.')
      }

      const queueRows = this.selectQueueStmt.all(sessionId) as unknown as SessionProblemRow[]

      if (op.type === 'add') {
        const existing = new Set(queueRows.map((item) => item.problem_id))
        const toAdd = dedupeProblemIds(op.problemIds).filter((id) => !existing.has(id))
        let nextPos = queueRows.length
        for (const problemId of toAdd) {
          this.insertQueueItemStmt.run(sessionId, problemId, nextPos++)
        }
      } else if (op.type === 'remove') {
        const exists = queueRows.some((item) => item.problem_id === op.problemId)
        if (exists) {
          if (row.current_problem_id === op.problemId) {
            const nowMs = this.clock()
            const closeAtMs = Math.max(parseUtcMs(row.last_seen_at), nowMs)
            this.closeOpenSegments(sessionId, closeAtMs)
            this.updateSessionStateStmt.run(
              row.status,
              row.ended_at,
              toUtcIso(closeAtMs),
              null,
              row.needs_recovery_decision,
              sessionId
            )
          }
          this.db
            .prepare('DELETE FROM session_problems WHERE session_id = ? AND problem_id = ?;')
            .run(sessionId, op.problemId)

          const remaining = this.selectQueueStmt.all(sessionId) as unknown as SessionProblemRow[]
          const updatePos = this.db.prepare(
            'UPDATE session_problems SET position = ? WHERE session_id = ? AND problem_id = ?;'
          )
          for (let i = 0; i < remaining.length; i++) {
            updatePos.run(i, sessionId, remaining[i].problem_id)
          }
        }
      } else if (op.type === 'reorder') {
        const ordered = dedupeProblemIds(op.orderedProblemIds)
        if (ordered.length !== queueRows.length) {
          throw new Error('Reordered queue must contain the exact same problems.')
        }
        const existing = new Set(queueRows.map((item) => item.problem_id))
        for (const id of ordered) {
          if (!existing.has(id)) {
            throw new Error(`Problem ${id} is not in session #${sessionId} queue.`)
          }
        }
        const updatePos = this.db.prepare(
          'UPDATE session_problems SET position = ? WHERE session_id = ? AND problem_id = ?;'
        )
        for (let i = 0; i < ordered.length; i++) {
          updatePos.run(i, sessionId, ordered[i])
        }
      }

      return this.buildSnapshot(this.requireSessionRow(sessionId))
    })
  }

  recordHeartbeat(
    sessionId: number,
    maxHeartbeatGapMs: number = MAX_HEARTBEAT_GAP_MS
  ): HeartbeatUpdateResult {
    return withTransaction(this.db, () => {
      const row = this.requireSessionRow(sessionId)
      if (row.status !== 'active') {
        return {
          snapshot: this.buildSnapshot(row),
          sleepGapDetected: false,
          clockMovedBackwards: false
        }
      }

      const nowMs = this.clock()
      const lastSeenMs = parseUtcMs(row.last_seen_at)

      if (nowMs < lastSeenMs) {
        return {
          snapshot: this.buildSnapshot(row),
          sleepGapDetected: false,
          clockMovedBackwards: true
        }
      }

      if (nowMs - lastSeenMs > maxHeartbeatGapMs) {
        // Sleep/suspend protection: close open segment at last_seen_at without counting sleep gap.
        this.closeOpenSegments(sessionId, lastSeenMs)
        this.updateSessionStateStmt.run(
          'paused',
          row.ended_at,
          row.last_seen_at,
          row.current_problem_id,
          1,
          sessionId
        )
        return {
          snapshot: this.buildSnapshot(this.requireSessionRow(sessionId)),
          sleepGapDetected: true,
          clockMovedBackwards: false
        }
      }

      const nowIso = toUtcIso(nowMs)
      const openSegments = this.selectOpenSegmentsForSessionStmt.all(
        sessionId
      ) as unknown as TimeSegmentRow[]
      for (const seg of openSegments) {
        const segLastSeenMs = parseUtcMs(seg.last_seen_at)
        if (nowMs > segLastSeenMs) {
          this.updateSegmentHeartbeatStmt.run(nowIso, seg.id)
        }
      }
      this.updateSessionHeartbeatStmt.run(nowIso, sessionId)

      return {
        snapshot: this.buildSnapshot(this.requireSessionRow(sessionId)),
        sleepGapDetected: false,
        clockMovedBackwards: false
      }
    })
  }

  recoverStartupSessions(): StartupSessionRecoveryResult {
    return withTransaction(this.db, () => {
      const recoveredIds = new Set<number>()
      const openSegments = this.selectAllOpenSegmentsStmt.all() as unknown as TimeSegmentRow[]

      for (const seg of openSegments) {
        const startMs = parseUtcMs(seg.started_at)
        const lastSeenMs = parseUtcMs(seg.last_seen_at)
        const closeAtIso = toUtcIso(Math.max(startMs, lastSeenMs))
        this.closeSegmentStmt.run(closeAtIso, closeAtIso, seg.id)
        recoveredIds.add(seg.session_id)
      }

      const unfinished = this.selectUnfinishedSessionsStmt.all() as unknown as SessionRow[]
      for (const session of unfinished) {
        if (session.status === 'active' || recoveredIds.has(session.id)) {
          this.updateSessionStateStmt.run(
            'paused',
            session.ended_at,
            session.last_seen_at,
            session.current_problem_id,
            1,
            session.id
          )
          recoveredIds.add(session.id)
        }
      }

      return {
        recoveredSessionIds: Array.from(recoveredIds).sort((a, b) => a - b),
        currentSession: this.getCurrentSession()
      }
    })
  }

  applyRecoveryDecision(
    sessionId: number,
    decision: SessionRecoveryDecision
  ): PracticeSessionSnapshot {
    if (decision === 'resume') {
      return this.resumeSession(sessionId)
    }

    return withTransaction(this.db, () => {
      const row = this.requireSessionRow(sessionId)
      if (row.status === 'ended') {
        throw new Error('Cannot apply recovery decision to an ended session.')
      }

      if (decision === 'review') {
        this.updateSessionStateStmt.run(
          'paused',
          row.ended_at,
          row.last_seen_at,
          row.current_problem_id,
          0,
          sessionId
        )
        return this.buildSnapshot(this.requireSessionRow(sessionId))
      }

      // decision === 'end': close at last_seen_at (never counting closed/sleep time).
      const endMs = Math.max(parseUtcMs(row.started_at), parseUtcMs(row.last_seen_at))
      const endIso = toUtcIso(endMs)
      this.closeOpenSegments(sessionId, endMs)
      this.updateSessionStateStmt.run('ended', endIso, endIso, row.current_problem_id, 0, sessionId)
      return this.buildSnapshot(this.requireSessionRow(sessionId))
    })
  }

  editSegment(input: EditSegmentInput): PracticeSessionSnapshot {
    return withTransaction(this.db, () => {
      const seg = this.db
        .prepare(
          'SELECT id, session_id, problem_id, started_at, ended_at, last_seen_at, edited FROM time_segments WHERE id = ?;'
        )
        .get(input.segmentId) as TimeSegmentRow | undefined

      if (!seg) {
        throw new Error(`Time segment ${input.segmentId} not found.`)
      }

      if (input.action === 'delete') {
        this.db.prepare('DELETE FROM time_segments WHERE id = ?;').run(input.segmentId)
        return this.buildSnapshot(this.requireSessionRow(seg.session_id))
      }

      const nextStartMs =
        input.startedAt !== undefined ? parseUtcMs(input.startedAt) : parseUtcMs(seg.started_at)
      let nextEndMs: number

      if (input.durationMs !== undefined) {
        if (!Number.isFinite(input.durationMs) || input.durationMs < 0) {
          throw new Error('Segment durationMs must be a non-negative number.')
        }
        nextEndMs = nextStartMs + Math.round(input.durationMs)
      } else if (input.endedAt !== undefined) {
        nextEndMs = parseUtcMs(input.endedAt)
      } else if (seg.ended_at !== null) {
        nextEndMs = parseUtcMs(seg.ended_at)
      } else {
        nextEndMs = parseUtcMs(seg.last_seen_at)
      }

      if (nextEndMs < nextStartMs) {
        throw new Error('Segment endedAt cannot be earlier than startedAt.')
      }

      const nextStartIso = toUtcIso(nextStartMs)
      const nextEndIso = toUtcIso(nextEndMs)
      const nextLastSeenIso = toUtcIso(Math.max(parseUtcMs(seg.last_seen_at), nextEndMs))

      this.db
        .prepare(
          `UPDATE time_segments
           SET started_at = ?, ended_at = ?, last_seen_at = ?, edited = 1
           WHERE id = ?;`
        )
        .run(nextStartIso, nextEndIso, nextLastSeenIso, input.segmentId)

      return this.buildSnapshot(this.requireSessionRow(seg.session_id))
    })
  }

  getProblemAttemptHistory(problemId: number): ProblemAttemptHistorySummary | null {
    const problemRow = this.db
      .prepare('SELECT id, solved_at FROM problems WHERE id = ?;')
      .get(problemId) as { id: number; solved_at: string | null } | undefined
    if (!problemRow) {
      return null
    }

    const sessionRows = this.db
      .prepare(
        `SELECT ps.id AS sessionId, ps.started_at AS startedAt, ps.ended_at AS endedAt,
                ps.status AS status, sp.outcome AS outcome, sp.outcome_at AS outcomeAt
         FROM session_problems sp
         JOIN practice_sessions ps ON ps.id = sp.session_id
         WHERE sp.problem_id = ?
         ORDER BY ps.started_at ASC, ps.id ASC;`
      )
      .all(problemId) as unknown as RawProblemSessionRow[]

    const segmentRows = this.db
      .prepare(
        `SELECT id, session_id, problem_id, started_at, ended_at, last_seen_at, edited
         FROM time_segments
         WHERE problem_id = ?
         ORDER BY started_at ASC, id ASC;`
      )
      .all(problemId) as unknown as TimeSegmentRow[]

    return buildProblemAttemptHistory(
      problemId,
      problemRow.solved_at,
      sessionRows,
      segmentRows.map(mapTimeSegmentRow)
    )
  }

  getPracticeStats(timeZone: string = getSystemTimeZone()): PracticeStatsResult {
    const nowMs = this.clock()
    const todayLocalDate = toLocalDateKey(nowMs, timeZone)

    const outcomeRows = this.db
      .prepare(
        `SELECT outcome, outcome_at
         FROM session_problems
         WHERE outcome IN ('solved', 'attempted') AND outcome_at IS NOT NULL;`
      )
      .all() as Array<{ outcome: SessionOutcome; outcome_at: string }>

    const outcomes: OutcomeEvent[] = outcomeRows.map((r) => ({
      outcome: r.outcome,
      outcomeAt: r.outcome_at
    }))

    const segmentRows = this.db
      .prepare(
        `SELECT id, session_id, problem_id, started_at, ended_at, last_seen_at, edited
         FROM time_segments;`
      )
      .all() as unknown as TimeSegmentRow[]

    const segments = segmentRows.map(mapTimeSegmentRow)
    const activeTimeTodayMs = computeActiveTimeForLocalDate(segments, todayLocalDate, timeZone)
    const streaks = computePracticeStreaks(outcomes, nowMs, timeZone)

    return {
      timeZone,
      todayLocalDate,
      activeTimeTodayMs,
      streaks
    }
  }
}
