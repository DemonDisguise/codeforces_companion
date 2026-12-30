import {
  DEFAULT_HEARTBEAT_INTERVAL_MS,
  type PracticeSessionSnapshot,
  type SessionOutcome,
  type SessionRecoveryDecision
} from '../core'
import type {
  DatabaseContext,
  EditSegmentInput,
  QueueUpdateOp,
  StartSessionInput
} from '../database'

export type SessionChangeListener = (snapshot: PracticeSessionSnapshot | null) => void

export type SessionReportDataChangeListener = (info: {
  sessionId: number
  reason: 'outcome' | 'finish' | 'recover' | 'edit_segment'
  affectedDates?: readonly string[]
}) => void

export class SessionManager {
  private dbContext: DatabaseContext | null = null
  private heartbeatTimer: NodeJS.Timeout | null = null
  private readonly heartbeatIntervalMs: number
  private onSessionChange: SessionChangeListener | null = null
  private onReportDataChange: SessionReportDataChangeListener | null = null

  constructor(heartbeatIntervalMs: number = DEFAULT_HEARTBEAT_INTERVAL_MS) {
    this.heartbeatIntervalMs = heartbeatIntervalMs
  }

  setOnSessionChange(listener: SessionChangeListener | null): void {
    this.onSessionChange = listener
  }

  setOnReportDataChange(listener: SessionReportDataChangeListener | null): void {
    this.onReportDataChange = listener
  }

  private notifyChange(snapshot: PracticeSessionSnapshot | null): void {
    this.onSessionChange?.(snapshot)
  }

  private notifyReportDataChange(
    sessionId: number,
    reason: 'outcome' | 'finish' | 'recover' | 'edit_segment',
    affectedDates?: readonly string[]
  ): void {
    this.onReportDataChange?.({ sessionId, reason, affectedDates })
  }

  onWorkspaceActivated(dbContext: DatabaseContext): PracticeSessionSnapshot | null {
    this.stopHeartbeat()
    this.dbContext = dbContext
    const recovery = dbContext.sessions.recoverStartupSessions()
    this.syncHeartbeatTimer(recovery.currentSession)
    this.notifyChange(recovery.currentSession)
    return recovery.currentSession
  }

  stop(): void {
    this.stopHeartbeat()
    this.dbContext = null
    this.notifyChange(null)
  }

  /**
   * Writes one final heartbeat for any active session with an open segment before the DB closes,
   * then stops the heartbeat interval timer. Uses the existing S4.1 heartbeat path without altering rules.
   */
  flushFinalHeartbeat(): boolean {
    this.stopHeartbeat()
    const ctx = this.dbContext
    if (!ctx || !ctx.db.isOpen) {
      return false
    }
    try {
      const current = ctx.sessions.getCurrentSession()
      if (
        !current ||
        current.session.status !== 'active' ||
        !current.segments.some((seg) => seg.endedAt === null)
      ) {
        return false
      }
      ctx.sessions.recordHeartbeat(current.session.id)
      return true
    } catch {
      return false
    }
  }

  private requireContext(): DatabaseContext {
    if (!this.dbContext || !this.dbContext.db.isOpen) {
      throw new Error('Workspace database is not initialized. Select a workspace first.')
    }
    return this.dbContext
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = null
    }
  }

  private syncHeartbeatTimer(snapshot: PracticeSessionSnapshot | null): void {
    const needsHeartbeat =
      snapshot !== null &&
      snapshot.session.status === 'active' &&
      snapshot.segments.some((seg) => seg.endedAt === null)

    if (!needsHeartbeat) {
      this.stopHeartbeat()
      return
    }

    if (this.heartbeatTimer !== null) {
      return
    }

    const sessionId = snapshot.session.id
    this.heartbeatTimer = setInterval(() => {
      this.tickHeartbeat(sessionId)
    }, this.heartbeatIntervalMs)
    this.heartbeatTimer.unref?.()
  }

  private tickHeartbeat(sessionId: number): void {
    const ctx = this.dbContext
    if (!ctx || !ctx.db.isOpen) {
      this.stopHeartbeat()
      return
    }
    try {
      const result = ctx.sessions.recordHeartbeat(sessionId)
      this.syncHeartbeatTimer(result.snapshot)
      // Push a fresh snapshot on every heartbeat so the overlay re-syncs after sleep or drift.
      this.notifyChange(result.snapshot)
    } catch {
      this.stopHeartbeat()
    }
  }

  getCurrent(): PracticeSessionSnapshot | null {
    const ctx = this.requireContext()
    return ctx.sessions.getCurrentSession()
  }

  start(input: StartSessionInput): PracticeSessionSnapshot {
    const ctx = this.requireContext()
    const snapshot = ctx.sessions.startSession(input)
    this.syncHeartbeatTimer(snapshot)
    this.notifyChange(snapshot)
    return snapshot
  }

  pause(sessionId: number): PracticeSessionSnapshot {
    const ctx = this.requireContext()
    const snapshot = ctx.sessions.pauseSession(sessionId)
    this.syncHeartbeatTimer(snapshot)
    this.notifyChange(snapshot)
    return snapshot
  }

  resume(sessionId: number): PracticeSessionSnapshot {
    const ctx = this.requireContext()
    const snapshot = ctx.sessions.resumeSession(sessionId)
    this.syncHeartbeatTimer(snapshot)
    this.notifyChange(snapshot)
    return snapshot
  }

  finish(sessionId: number): PracticeSessionSnapshot {
    const ctx = this.requireContext()
    const snapshot = ctx.sessions.finishSession(sessionId)
    this.syncHeartbeatTimer(snapshot)
    this.notifyChange(snapshot)
    this.notifyReportDataChange(sessionId, 'finish')
    return snapshot
  }

  setCurrentProblem(sessionId: number, problemId: number | null): PracticeSessionSnapshot {
    const ctx = this.requireContext()
    const snapshot = ctx.sessions.setCurrentProblem(sessionId, problemId)
    this.syncHeartbeatTimer(snapshot)
    this.notifyChange(snapshot)
    return snapshot
  }

  recordOutcome(
    sessionId: number,
    outcome: Exclude<SessionOutcome, 'pending'>
  ): PracticeSessionSnapshot {
    const ctx = this.requireContext()
    const snapshot = ctx.sessions.recordOutcome(sessionId, outcome)
    this.syncHeartbeatTimer(snapshot)
    this.notifyChange(snapshot)
    this.notifyReportDataChange(sessionId, 'outcome')
    return snapshot
  }

  updateQueue(sessionId: number, op: QueueUpdateOp): PracticeSessionSnapshot {
    const ctx = this.requireContext()
    const snapshot = ctx.sessions.updateQueue(sessionId, op)
    this.syncHeartbeatTimer(snapshot)
    this.notifyChange(snapshot)
    return snapshot
  }

  recoverDecision(sessionId: number, decision: SessionRecoveryDecision): PracticeSessionSnapshot {
    const ctx = this.requireContext()
    const snapshot = ctx.sessions.applyRecoveryDecision(sessionId, decision)
    this.syncHeartbeatTimer(snapshot)
    this.notifyChange(snapshot)
    this.notifyReportDataChange(sessionId, 'recover')
    return snapshot
  }

  editSegment(input: EditSegmentInput): PracticeSessionSnapshot {
    const ctx = this.requireContext()
    const snapshot = ctx.sessions.editSegment(input)
    this.syncHeartbeatTimer(snapshot)
    this.notifyChange(snapshot)
    this.notifyReportDataChange(snapshot.session.id, 'edit_segment')
    return snapshot
  }

  /**
   * Toggle pause/resume for the current session from the global shortcut or overlay.
   * Recovery guard: refuses to resume a session paused with needsRecoveryDecision=true.
   */
  togglePauseIfAllowed(): {
    action: 'paused' | 'resumed' | 'recovery_blocked' | 'noop'
    snapshot: PracticeSessionSnapshot | null
  } {
    if (!this.dbContext || !this.dbContext.db.isOpen) {
      return { action: 'noop', snapshot: null }
    }
    const current = this.dbContext.sessions.getCurrentSession()
    if (!current || current.session.status === 'ended') {
      return { action: 'noop', snapshot: current }
    }
    if (current.session.status === 'active') {
      return { action: 'paused', snapshot: this.pause(current.session.id) }
    }
    if (current.session.needsRecoveryDecision) {
      return { action: 'recovery_blocked', snapshot: current }
    }
    return { action: 'resumed', snapshot: this.resume(current.session.id) }
  }
}
