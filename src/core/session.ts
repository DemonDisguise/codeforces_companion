export type Clock = () => number

export type SessionStatus = 'active' | 'paused' | 'ended'

export type SessionOutcome = 'pending' | 'solved' | 'attempted' | 'later' | 'skipped'

export type SessionRecoveryDecision = 'resume' | 'review' | 'end'

export const DEFAULT_HEARTBEAT_INTERVAL_MS = 15_000

/**
 * Threshold above which a heartbeat gap is treated as system sleep/suspend
 * (sleep/suspend protection, not idle detection).
 */
export const MAX_HEARTBEAT_GAP_MS = 60_000

export interface SessionProblemEntry {
  problemId: number
  position: number
  outcome: SessionOutcome
  outcomeAt: string | null
}

export interface TimeSegmentRecord {
  id: number
  sessionId: number
  problemId: number | null
  startedAt: string
  endedAt: string | null
  lastSeenAt: string
  edited: boolean
}

export interface PracticeSessionRecord {
  id: number
  startedAt: string
  endedAt: string | null
  status: SessionStatus
  targetCount: number | null
  targetMinutes: number | null
  lastSeenAt: string
  currentProblemId: number | null
  needsRecoveryDecision: boolean
}

export interface PracticeSessionSnapshot {
  session: PracticeSessionRecord
  queue: SessionProblemEntry[]
  segments: TimeSegmentRecord[]
  totalActiveTimeMs: number
  problemActiveTimeMs: Record<number, number>
}

export interface PureSessionState {
  status: SessionStatus
  startedAtMs: number
  endedAtMs: number | null
  lastSeenAtMs: number
  targetCount: number | null
  targetMinutes: number | null
  currentProblemId: number | null
  needsRecoveryDecision: boolean
  queue: Array<{
    problemId: number
    position: number
    outcome: SessionOutcome
    outcomeAtMs: number | null
  }>
  segments: Array<{
    id: number
    problemId: number | null
    startedAtMs: number
    endedAtMs: number | null
    lastSeenAtMs: number
    edited: boolean
  }>
  nextSegmentId: number
}

export interface StartPureSessionInput {
  problemIds: number[]
  currentProblemId?: number | null
  targetCount?: number | null
  targetMinutes?: number | null
}

export interface OutcomeEvent {
  outcome: SessionOutcome
  outcomeAt: string | number | null
}

export interface PracticeStreakResult {
  timeZone: string
  practiceDays: string[]
  currentStreak: number
  longestStreak: number
  isPracticedToday: boolean
}

export interface SessionReferenceSummary {
  sessionId: number
  startedAt: string
  endedAt: string | null
  status: SessionStatus
  outcome: SessionOutcome
  outcomeAt: string | null
  activeTimeMs: number
}

export interface ProblemAttemptHistorySummary {
  problemId: number
  firstAttemptedAt: string | null
  mostRecentAttemptAt: string | null
  attemptCount: number
  totalActiveTimeMs: number
  solvedAt: string | null
  sessionReferences: SessionReferenceSummary[]
}

export function toUtcIso(ms: number): string {
  return new Date(ms).toISOString()
}

export function parseUtcMs(value: string | number): number {
  if (typeof value === 'number') {
    return value
  }
  const parsed = Date.parse(value)
  if (!Number.isFinite(parsed)) {
    throw new Error(`Invalid UTC timestamp: "${value}"`)
  }
  return parsed
}

export function computeSegmentDurationMs(segment: {
  startedAt: string | number
  endedAt: string | number | null
  lastSeenAt: string | number
}): number {
  const startMs = parseUtcMs(segment.startedAt)
  const endMs =
    segment.endedAt !== null ? parseUtcMs(segment.endedAt) : parseUtcMs(segment.lastSeenAt)
  return Math.max(0, endMs - startMs)
}

export function computeSessionActiveTimeMs(
  segments: ReadonlyArray<{
    startedAt: string | number
    endedAt: string | number | null
    lastSeenAt: string | number
  }>
): number {
  let total = 0
  for (const segment of segments) {
    total += computeSegmentDurationMs(segment)
  }
  return total
}

export function computeProblemActiveTimeMap(
  segments: ReadonlyArray<{
    problemId: number | null
    startedAt: string | number
    endedAt: string | number | null
    lastSeenAt: string | number
  }>
): Record<number, number> {
  const totals: Record<number, number> = {}
  for (const segment of segments) {
    if (segment.problemId === null) continue
    totals[segment.problemId] = (totals[segment.problemId] ?? 0) + computeSegmentDurationMs(segment)
  }
  return totals
}

function normalizeQueuePositions<T extends { position: number }>(items: T[]): T[] {
  return items.map((item, index) => ({ ...item, position: index }))
}

function dedupePositiveIds(ids: readonly number[]): number[] {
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

function closeOpenPureSegments(state: PureSessionState, closeAtMs: number): PureSessionState {
  let changed = false
  const nextSegments = state.segments.map((segment) => {
    if (segment.endedAtMs !== null) {
      return segment
    }
    changed = true
    // Never count time beyond the recorded lastSeenAt if closeAtMs is behind or if closing at lastSeenAt.
    const clampedEnd = Math.max(segment.startedAtMs, closeAtMs)
    return {
      ...segment,
      endedAtMs: clampedEnd,
      lastSeenAtMs: Math.max(segment.lastSeenAtMs, clampedEnd)
    }
  })
  return changed ? { ...state, segments: nextSegments } : state
}

export function createPureSession(input: StartPureSessionInput, clock: Clock): PureSessionState {
  const nowMs = clock()
  const uniqueIds = dedupePositiveIds(input.problemIds)
  const queue = uniqueIds.map((problemId, index) => ({
    problemId,
    position: index,
    outcome: 'pending' as SessionOutcome,
    outcomeAtMs: null
  }))

  let currentProblemId: number | null = null
  if (input.currentProblemId !== undefined) {
    currentProblemId = input.currentProblemId
  } else if (queue.length > 0) {
    currentProblemId = queue[0].problemId
  }

  if (currentProblemId !== null && !uniqueIds.includes(currentProblemId)) {
    throw new Error(`Current problem ${currentProblemId} is not in the session queue.`)
  }

  const segments: PureSessionState['segments'] = []
  let nextSegmentId = 1
  if (currentProblemId !== null) {
    segments.push({
      id: nextSegmentId++,
      problemId: currentProblemId,
      startedAtMs: nowMs,
      endedAtMs: null,
      lastSeenAtMs: nowMs,
      edited: false
    })
  }

  return {
    status: 'active',
    startedAtMs: nowMs,
    endedAtMs: null,
    lastSeenAtMs: nowMs,
    targetCount: input.targetCount ?? null,
    targetMinutes: input.targetMinutes ?? null,
    currentProblemId,
    needsRecoveryDecision: false,
    queue,
    segments,
    nextSegmentId
  }
}

export function setPureSessionCurrentProblem(
  state: PureSessionState,
  problemId: number | null,
  clock: Clock
): PureSessionState {
  if (state.status === 'ended') {
    throw new Error('Cannot switch current problem on an ended session.')
  }
  if (problemId !== null && !state.queue.some((item) => item.problemId === problemId)) {
    throw new Error(`Problem ${problemId} is not in the session queue.`)
  }
  if (state.currentProblemId === problemId) {
    return state
  }

  const nowMs = clock()
  const closed = closeOpenPureSegments(state, Math.max(state.lastSeenAtMs, nowMs))
  const nextLastSeen = Math.max(closed.lastSeenAtMs, nowMs)

  if (closed.status === 'active' && problemId !== null) {
    return {
      ...closed,
      currentProblemId: problemId,
      lastSeenAtMs: nextLastSeen,
      segments: [
        ...closed.segments,
        {
          id: closed.nextSegmentId,
          problemId,
          startedAtMs: nowMs,
          endedAtMs: null,
          lastSeenAtMs: nowMs,
          edited: false
        }
      ],
      nextSegmentId: closed.nextSegmentId + 1
    }
  }

  return {
    ...closed,
    currentProblemId: problemId,
    lastSeenAtMs: nextLastSeen
  }
}

export function pausePureSession(state: PureSessionState, clock: Clock): PureSessionState {
  if (state.status === 'ended') {
    throw new Error('Cannot pause an ended session.')
  }
  if (state.status === 'paused') {
    return state
  }

  const nowMs = clock()
  const closed = closeOpenPureSegments(state, Math.max(state.lastSeenAtMs, nowMs))
  return {
    ...closed,
    status: 'paused',
    lastSeenAtMs: Math.max(closed.lastSeenAtMs, nowMs)
  }
}

export function resumePureSession(state: PureSessionState, clock: Clock): PureSessionState {
  if (state.status === 'ended') {
    throw new Error('Cannot resume an ended session.')
  }
  if (state.status === 'active') {
    return state
  }

  const nowMs = clock()
  const nextLastSeen = Math.max(state.lastSeenAtMs, nowMs)
  const currentEntry =
    state.currentProblemId !== null
      ? state.queue.find((item) => item.problemId === state.currentProblemId)
      : undefined

  // Only auto-start a segment if a problem is current and still pending.
  if (currentEntry && currentEntry.outcome === 'pending') {
    return {
      ...state,
      status: 'active',
      needsRecoveryDecision: false,
      lastSeenAtMs: nextLastSeen,
      segments: [
        ...state.segments,
        {
          id: state.nextSegmentId,
          problemId: currentEntry.problemId,
          startedAtMs: nowMs,
          endedAtMs: null,
          lastSeenAtMs: nowMs,
          edited: false
        }
      ],
      nextSegmentId: state.nextSegmentId + 1
    }
  }

  return {
    ...state,
    status: 'active',
    needsRecoveryDecision: false,
    lastSeenAtMs: nextLastSeen
  }
}

export function finishPureSession(state: PureSessionState, clock: Clock): PureSessionState {
  if (state.status === 'ended') {
    return state
  }
  const nowMs = clock()
  const closed = closeOpenPureSegments(state, Math.max(state.lastSeenAtMs, nowMs))
  const endMs = Math.max(closed.startedAtMs, closed.lastSeenAtMs, nowMs)
  return {
    ...closed,
    status: 'ended',
    endedAtMs: endMs,
    lastSeenAtMs: endMs,
    needsRecoveryDecision: false
  }
}

export function recordPureSessionOutcome(
  state: PureSessionState,
  outcome: Exclude<SessionOutcome, 'pending'>,
  clock: Clock
): PureSessionState {
  if (state.status === 'ended') {
    throw new Error('Cannot record outcome on an ended session.')
  }
  if (state.currentProblemId === null) {
    throw new Error('No current problem selected to record an outcome.')
  }

  const nowMs = clock()
  const closed = closeOpenPureSegments(state, Math.max(state.lastSeenAtMs, nowMs))
  const targetId = closed.currentProblemId

  const nextQueue = closed.queue.map((item) => {
    if (item.problemId !== targetId) {
      return item
    }
    return {
      ...item,
      outcome,
      outcomeAtMs: nowMs
    }
  })

  return {
    ...closed,
    currentProblemId: null,
    lastSeenAtMs: Math.max(closed.lastSeenAtMs, nowMs),
    queue: nextQueue
  }
}

export function addProblemsToPureQueue(
  state: PureSessionState,
  problemIds: readonly number[]
): PureSessionState {
  if (state.status === 'ended') {
    throw new Error('Cannot modify queue of an ended session.')
  }
  const existing = new Set(state.queue.map((item) => item.problemId))
  const toAdd = dedupePositiveIds(problemIds).filter((id) => !existing.has(id))
  if (toAdd.length === 0) {
    return state
  }
  const startPos = state.queue.length
  const added = toAdd.map((problemId, index) => ({
    problemId,
    position: startPos + index,
    outcome: 'pending' as SessionOutcome,
    outcomeAtMs: null
  }))
  return {
    ...state,
    queue: [...state.queue, ...added]
  }
}

export function removeProblemFromPureQueue(
  state: PureSessionState,
  problemId: number,
  clock: Clock
): PureSessionState {
  if (state.status === 'ended') {
    throw new Error('Cannot modify queue of an ended session.')
  }
  if (!state.queue.some((item) => item.problemId === problemId)) {
    return state
  }

  let nextState = state
  if (state.currentProblemId === problemId) {
    const nowMs = clock()
    nextState = closeOpenPureSegments(state, Math.max(state.lastSeenAtMs, nowMs))
    nextState = { ...nextState, currentProblemId: null }
  }

  return {
    ...nextState,
    queue: normalizeQueuePositions(nextState.queue.filter((item) => item.problemId !== problemId))
  }
}

export function reorderPureQueue(
  state: PureSessionState,
  orderedProblemIds: readonly number[]
): PureSessionState {
  if (state.status === 'ended') {
    throw new Error('Cannot modify queue of an ended session.')
  }
  const unique = dedupePositiveIds(orderedProblemIds)
  if (unique.length !== state.queue.length) {
    throw new Error('Reordered queue must contain the exact same problems.')
  }
  const byId = new Map(state.queue.map((item) => [item.problemId, item]))
  const reordered: PureSessionState['queue'] = []
  for (let i = 0; i < unique.length; i++) {
    const entry = byId.get(unique[i])
    if (!entry) {
      throw new Error(`Problem ${unique[i]} is not in the session queue.`)
    }
    reordered.push({ ...entry, position: i })
  }
  return {
    ...state,
    queue: reordered
  }
}

export interface HeartbeatOutcome {
  state: PureSessionState
  sleepGapDetected: boolean
  clockMovedBackwards: boolean
}

export function applyPureHeartbeat(
  state: PureSessionState,
  clock: Clock,
  maxHeartbeatGapMs: number = MAX_HEARTBEAT_GAP_MS
): HeartbeatOutcome {
  if (state.status !== 'active') {
    return { state, sleepGapDetected: false, clockMovedBackwards: false }
  }

  const nowMs = clock()
  if (nowMs < state.lastSeenAtMs) {
    // Clock moved backwards: never move lastSeenAt backwards.
    return { state, sleepGapDetected: false, clockMovedBackwards: true }
  }

  const gapMs = nowMs - state.lastSeenAtMs
  if (gapMs > maxHeartbeatGapMs) {
    // Sleep/suspend protection: close open segment at lastSeenAt (never count sleep time),
    // pause the session, and flag for user recovery decision.
    const closed = closeOpenPureSegments(state, state.lastSeenAtMs)
    return {
      state: {
        ...closed,
        status: 'paused',
        needsRecoveryDecision: true
      },
      sleepGapDetected: true,
      clockMovedBackwards: false
    }
  }

  const nextSegments = state.segments.map((segment) => {
    if (segment.endedAtMs !== null) {
      return segment
    }
    return {
      ...segment,
      lastSeenAtMs: Math.max(segment.lastSeenAtMs, nowMs)
    }
  })

  return {
    state: {
      ...state,
      lastSeenAtMs: Math.max(state.lastSeenAtMs, nowMs),
      segments: nextSegments
    },
    sleepGapDetected: false,
    clockMovedBackwards: false
  }
}

export function recoverPureSessionAtStartup(state: PureSessionState): PureSessionState {
  if (state.status === 'ended') {
    return state
  }
  const hasOpenSegment = state.segments.some((segment) => segment.endedAtMs === null)
  if (!hasOpenSegment && state.status !== 'active') {
    return state
  }

  const nextSegments = state.segments.map((segment) => {
    if (segment.endedAtMs !== null) {
      return segment
    }
    return {
      ...segment,
      endedAtMs: Math.max(segment.startedAtMs, segment.lastSeenAtMs)
    }
  })

  return {
    ...state,
    status: 'paused',
    needsRecoveryDecision: true,
    segments: nextSegments
  }
}

export function getSystemTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
}

export function toLocalDateKey(
  utcTimestamp: string | number,
  timeZone: string = getSystemTimeZone()
): string {
  const ms = parseUtcMs(utcTimestamp)
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  })
  const parts = formatter.formatToParts(new Date(ms))
  const year = parts.find((p) => p.type === 'year')?.value
  const month = parts.find((p) => p.type === 'month')?.value
  const day = parts.find((p) => p.type === 'day')?.value
  if (!year || !month || !day) {
    throw new Error(`Failed to format local date for timezone "${timeZone}"`)
  }
  return `${year}-${month}-${day}`
}

function addDaysToDateKey(dateKey: string, deltaDays: number): string {
  const [y, m, d] = dateKey.split('-').map((n) => Number.parseInt(n, 10))
  const utc = Date.UTC(y, m - 1, d + deltaDays)
  const dt = new Date(utc)
  const yy = String(dt.getUTCFullYear()).padStart(4, '0')
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0')
  const dd = String(dt.getUTCDate()).padStart(2, '0')
  return `${yy}-${mm}-${dd}`
}

function diffCalendarDays(earlierKey: string, laterKey: string): number {
  const [y1, m1, d1] = earlierKey.split('-').map((n) => Number.parseInt(n, 10))
  const [y2, m2, d2] = laterKey.split('-').map((n) => Number.parseInt(n, 10))
  const t1 = Date.UTC(y1, m1 - 1, d1)
  const t2 = Date.UTC(y2, m2 - 1, d2)
  return Math.round((t2 - t1) / 86_400_000)
}

export function isPracticeDayOutcome(outcome: SessionOutcome): boolean {
  return outcome === 'solved' || outcome === 'attempted'
}

export function computePracticeStreaks(
  outcomes: readonly OutcomeEvent[],
  nowMs: number,
  timeZone: string = getSystemTimeZone()
): PracticeStreakResult {
  const daySet = new Set<string>()
  for (const event of outcomes) {
    if (!isPracticeDayOutcome(event.outcome) || event.outcomeAt === null) {
      continue
    }
    daySet.add(toLocalDateKey(event.outcomeAt, timeZone))
  }

  const practiceDays = Array.from(daySet).sort()
  const todayKey = toLocalDateKey(nowMs, timeZone)
  const yesterdayKey = addDaysToDateKey(todayKey, -1)
  const isPracticedToday = daySet.has(todayKey)

  let longestStreak = 0
  let run = 0
  for (let i = 0; i < practiceDays.length; i++) {
    if (i === 0 || diffCalendarDays(practiceDays[i - 1], practiceDays[i]) !== 1) {
      run = 1
    } else {
      run += 1
    }
    if (run > longestStreak) {
      longestStreak = run
    }
  }

  let currentStreak = 0
  let cursor = isPracticedToday ? todayKey : daySet.has(yesterdayKey) ? yesterdayKey : null
  while (cursor !== null && daySet.has(cursor)) {
    currentStreak += 1
    cursor = addDaysToDateKey(cursor, -1)
  }

  return {
    timeZone,
    practiceDays,
    currentStreak,
    longestStreak,
    isPracticedToday
  }
}

/**
 * Computes active time (in ms) on a specific local date by splitting segments at local midnight
 * boundaries (checking 15-minute or exact binary-search boundaries around the local day).
 */
export function computeActiveTimeForLocalDate(
  segments: ReadonlyArray<{
    startedAt: string | number
    endedAt: string | number | null
    lastSeenAt: string | number
  }>,
  targetLocalDate: string,
  timeZone: string = getSystemTimeZone()
): number {
  let total = 0
  for (const segment of segments) {
    const startMs = parseUtcMs(segment.startedAt)
    const endMs =
      segment.endedAt !== null ? parseUtcMs(segment.endedAt) : parseUtcMs(segment.lastSeenAt)
    if (endMs <= startMs) continue

    const startDay = toLocalDateKey(startMs, timeZone)
    const endDay = toLocalDateKey(endMs - 1, timeZone)
    if (endDay < targetLocalDate || startDay > targetLocalDate) {
      continue
    }
    if (startDay === targetLocalDate && endDay === targetLocalDate) {
      total += endMs - startMs
      continue
    }

    // Segment crosses a local day boundary: find exact UTC bounds for targetLocalDate within [startMs, endMs].
    const dayStartMs =
      startDay === targetLocalDate
        ? startMs
        : findLocalDayTransitionMs(startMs, endMs, targetLocalDate, timeZone, 'start')
    const dayEndMs =
      endDay === targetLocalDate
        ? endMs
        : findLocalDayTransitionMs(dayStartMs, endMs, targetLocalDate, timeZone, 'end')
    if (dayEndMs > dayStartMs) {
      total += dayEndMs - dayStartMs
    }
  }
  return total
}

function findLocalDayTransitionMs(
  lowMs: number,
  highMs: number,
  targetDate: string,
  timeZone: string,
  edge: 'start' | 'end'
): number {
  let lo = lowMs
  let hi = highMs
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2)
    const key = toLocalDateKey(mid, timeZone)
    if (edge === 'start') {
      if (key < targetDate) {
        lo = mid + 1
      } else {
        hi = mid
      }
    } else {
      if (key <= targetDate) {
        lo = mid + 1
      } else {
        hi = mid
      }
    }
  }
  return lo
}

export interface RawProblemSessionRow {
  sessionId: number
  startedAt: string
  endedAt: string | null
  status: SessionStatus
  outcome: SessionOutcome
  outcomeAt: string | null
}

export function buildProblemAttemptHistory(
  problemId: number,
  solvedAt: string | null,
  sessionRows: readonly RawProblemSessionRow[],
  segments: readonly TimeSegmentRecord[]
): ProblemAttemptHistorySummary {
  const activeBySession = new Map<number, number>()
  let totalActiveTimeMs = 0
  for (const segment of segments) {
    if (segment.problemId !== problemId) continue
    const duration = computeSegmentDurationMs(segment)
    totalActiveTimeMs += duration
    activeBySession.set(segment.sessionId, (activeBySession.get(segment.sessionId) ?? 0) + duration)
  }

  let firstAttemptedAt: string | null = null
  let mostRecentAttemptAt: string | null = null
  let attemptCount = 0
  let derivedSolvedAt = solvedAt

  const sessionReferences: SessionReferenceSummary[] = sessionRows.map((row) => {
    const isAttempt = row.outcome === 'attempted' || row.outcome === 'solved'
    if (isAttempt) {
      attemptCount += 1
      const timestamp = row.outcomeAt ?? row.startedAt
      if (firstAttemptedAt === null || parseUtcMs(timestamp) < parseUtcMs(firstAttemptedAt)) {
        firstAttemptedAt = timestamp
      }
      if (mostRecentAttemptAt === null || parseUtcMs(timestamp) > parseUtcMs(mostRecentAttemptAt)) {
        mostRecentAttemptAt = timestamp
      }
    }
    if (row.outcome === 'solved' && row.outcomeAt !== null) {
      if (derivedSolvedAt === null || parseUtcMs(row.outcomeAt) < parseUtcMs(derivedSolvedAt)) {
        derivedSolvedAt = row.outcomeAt
      }
    }
    return {
      sessionId: row.sessionId,
      startedAt: row.startedAt,
      endedAt: row.endedAt,
      status: row.status,
      outcome: row.outcome,
      outcomeAt: row.outcomeAt,
      activeTimeMs: activeBySession.get(row.sessionId) ?? 0
    }
  })

  return {
    problemId,
    firstAttemptedAt,
    mostRecentAttemptAt,
    attemptCount,
    totalActiveTimeMs,
    solvedAt: derivedSolvedAt,
    sessionReferences
  }
}
