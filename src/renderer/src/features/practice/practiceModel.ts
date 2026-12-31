import type { PracticeSessionSnapshot, SessionOutcome } from '../../../../shared/browserSafe'

export type PracticeShortcutAction = 'solved' | 'attempted' | 'later' | 'skip'

/**
 * Formats milliseconds as mm:ss (or hh:mm:ss when >= 1 hour).
 */
export function formatElapsedTime(ms: number): string {
  const safeMs = Math.max(0, Math.floor(ms))
  const totalSeconds = Math.floor(safeMs / 1000)
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  const pad = (n: number): string => String(n).padStart(2, '0')
  if (hours > 0) {
    return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`
  }
  return `${pad(minutes)}:${pad(seconds)}`
}

/**
 * Formats milliseconds into a compact human summary like "1h 12m", "26m", or "45s".
 */
export function formatShortDuration(ms: number): string {
  const safeMs = Math.max(0, Math.floor(ms))
  const totalSeconds = Math.floor(safeMs / 1000)
  if (totalSeconds < 60) {
    return `${totalSeconds}s`
  }
  const totalMinutes = Math.floor(totalSeconds / 60)
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  if (hours > 0) {
    return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`
  }
  return `${totalMinutes}m`
}

/**
 * Computes the live display elapsed time for the session from persisted segments.
 * Only adds live delta (nowMs - lastSeenAt) for an open segment while session is active.
 * Main process and SQLite remain the source of truth; on reload this recomputes cleanly.
 */
export function computeDisplaySessionElapsedMs(
  snapshot: PracticeSessionSnapshot,
  nowMs: number
): number {
  let total = snapshot.totalActiveTimeMs
  if (snapshot.session.status === 'active') {
    for (const seg of snapshot.segments) {
      if (seg.endedAt === null) {
        const lastSeenMs = Date.parse(seg.lastSeenAt)
        if (Number.isFinite(lastSeenMs) && nowMs > lastSeenMs) {
          total += nowMs - lastSeenMs
        }
      }
    }
  }
  return Math.max(0, total)
}

/**
 * Computes the live display elapsed time for a specific problem from persisted segments.
 */
export function computeDisplayProblemElapsedMs(
  snapshot: PracticeSessionSnapshot,
  problemId: number,
  nowMs: number
): number {
  let total = snapshot.problemActiveTimeMs[problemId] ?? 0
  if (snapshot.session.status === 'active') {
    for (const seg of snapshot.segments) {
      if (seg.endedAt === null && seg.problemId === problemId) {
        const lastSeenMs = Date.parse(seg.lastSeenAt)
        if (Number.isFinite(lastSeenMs) && nowMs > lastSeenMs) {
          total += nowMs - lastSeenMs
        }
      }
    }
  }
  return Math.max(0, total)
}

/**
 * After an outcome is recorded, the session engine leaves currentProblemId = null.
 * Find the next pending problem in queue order to auto-advance to.
 */
export function getNextPendingProblemId(
  queue: ReadonlyArray<{ problemId: number; position: number; outcome: SessionOutcome }>,
  excludeProblemId?: number | null
): number | null {
  const ordered = [...queue].sort((a, b) => a.position - b.position)
  for (const item of ordered) {
    if (item.outcome === 'pending' && item.problemId !== excludeProblemId) {
      return item.problemId
    }
  }
  return null
}

/**
 * Returns whether tags should be visible for a problem during practice.
 * Spec 8.2: tags hidden until marked solved (unless Settings toggle is enabled).
 */
export function shouldShowProblemTags(params: {
  problemStatus: string
  sessionOutcome?: SessionOutcome
  showTagsDuringPractice: boolean
}): boolean {
  if (params.showTagsDuringPractice) {
    return true
  }
  return params.problemStatus === 'solved' || params.sessionOutcome === 'solved'
}

/**
 * Returns true if the event target is an editable field where single-letter shortcuts
 * (S, A, L, K) must NOT fire.
 */
export function isEditableEventTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') {
    return false
  }
  const el = target as {
    tagName?: unknown
    isContentEditable?: unknown
    getAttribute?: (name: string) => string | null
  }
  if (el.isContentEditable === true) {
    return true
  }
  if (typeof el.tagName === 'string') {
    const tag = el.tagName.toUpperCase()
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
      return true
    }
  }
  if (typeof el.getAttribute === 'function') {
    const contentEditable = el.getAttribute('contenteditable')
    if (contentEditable === '' || contentEditable === 'true') {
      return true
    }
  }
  return false
}

/**
 * Maps a keyboard event to a Practice outcome shortcut action.
 * Returns null if modifiers are held, target is editable, or key is unmapped.
 */
export function mapPracticeShortcutKey(event: {
  key: string
  ctrlKey?: boolean
  altKey?: boolean
  metaKey?: boolean
  shiftKey?: boolean
  target: EventTarget | null
}): PracticeShortcutAction | null {
  if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) {
    return null
  }
  if (isEditableEventTarget(event.target)) {
    return null
  }
  switch (event.key.toLowerCase()) {
    case 's':
      return 'solved'
    case 'a':
      return 'attempted'
    case 'l':
      return 'later'
    case 'k':
      return 'skip'
    default:
      return null
  }
}

export function getSessionProgressCounts(snapshot: PracticeSessionSnapshot): {
  doneCount: number
  totalCount: number
  solvedCount: number
  attemptedCount: number
  laterCount: number
  skippedCount: number
  pendingCount: number
} {
  let solvedCount = 0
  let attemptedCount = 0
  let laterCount = 0
  let skippedCount = 0
  let pendingCount = 0
  for (const item of snapshot.queue) {
    if (item.outcome === 'solved') solvedCount += 1
    else if (item.outcome === 'attempted') attemptedCount += 1
    else if (item.outcome === 'later') laterCount += 1
    else if (item.outcome === 'skipped') skippedCount += 1
    else pendingCount += 1
  }
  const doneCount = solvedCount + attemptedCount + laterCount
  return {
    doneCount,
    totalCount: snapshot.queue.length,
    solvedCount,
    attemptedCount,
    laterCount,
    skippedCount,
    pendingCount
  }
}
