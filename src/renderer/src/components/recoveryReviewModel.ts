import type { PracticeSessionSnapshot } from '../../../shared/browserSafe'

export const SHORT_INTERVAL_THRESHOLD_MS = 5_000

export type SessionTimeSegment = PracticeSessionSnapshot['segments'][number]

export interface ProblemLabelInfo {
  displayId: string
  name: string | null
}

export interface RecoveryIntervalItem {
  segment: SessionTimeSegment
  durationMs: number
  isShort: boolean
}

export interface RecoveryProblemGroup {
  groupKey: string
  problemId: number | null
  label: string
  totalMs: number
  intervalCount: number
  editedCount: number
  intervals: RecoveryIntervalItem[]
  regularIntervals: RecoveryIntervalItem[]
  shortIntervals: RecoveryIntervalItem[]
  shortTotalMs: number
  firstStartedAtMs: number
}

export interface TimelineBlock {
  key: string
  leftPct: number
  widthPct: number
  startedAt: string
  endedAt: string
  durationMs: number
  label: string
}

export function computeSegmentDurationMs(segment: {
  startedAt: string
  endedAt: string | null
  lastSeenAt: string
}): number {
  const startMs = Date.parse(segment.startedAt)
  const endMs =
    segment.endedAt !== null ? Date.parse(segment.endedAt) : Date.parse(segment.lastSeenAt)
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return 0
  return Math.max(0, endMs - startMs)
}

/**
 * Groups session segments by problem and separates intervals strictly shorter than
 * SHORT_INTERVAL_THRESHOLD_MS (5s) for optional collapsing in the UI.
 * All intervals (including short ones) are preserved and counted in every total.
 */
export function groupSegmentsByProblem(
  segments: readonly SessionTimeSegment[],
  problemLabels: Record<number, ProblemLabelInfo>,
  shortThresholdMs: number = SHORT_INTERVAL_THRESHOLD_MS
): {
  groups: RecoveryProblemGroup[]
  totalMs: number
  problemCount: number
} {
  const map = new Map<string, RecoveryProblemGroup>()
  let totalMs = 0

  for (const segment of segments) {
    const durationMs = computeSegmentDurationMs(segment)
    const isShort = durationMs < shortThresholdMs
    totalMs += durationMs

    const groupKey = segment.problemId === null ? 'session' : `p:${segment.problemId}`
    const startMs = Date.parse(segment.startedAt)
    const safeStartMs = Number.isFinite(startMs) ? startMs : Number.MAX_SAFE_INTEGER
    const info = segment.problemId !== null ? problemLabels[segment.problemId] : undefined
    const label =
      segment.problemId === null
        ? 'Session'
        : info
          ? `${info.displayId}${info.name ? ` · ${info.name}` : ''}`
          : `#${segment.problemId}`

    const item: RecoveryIntervalItem = { segment, durationMs, isShort }

    let group = map.get(groupKey)
    if (!group) {
      group = {
        groupKey,
        problemId: segment.problemId,
        label,
        totalMs: 0,
        intervalCount: 0,
        editedCount: 0,
        intervals: [],
        regularIntervals: [],
        shortIntervals: [],
        shortTotalMs: 0,
        firstStartedAtMs: safeStartMs
      }
      map.set(groupKey, group)
    }

    group.totalMs += durationMs
    group.intervalCount += 1
    if (segment.edited) {
      group.editedCount += 1
    }
    group.intervals.push(item)
    if (isShort) {
      group.shortIntervals.push(item)
      group.shortTotalMs += durationMs
    } else {
      group.regularIntervals.push(item)
    }
    if (safeStartMs < group.firstStartedAtMs) {
      group.firstStartedAtMs = safeStartMs
    }
  }

  const groups = Array.from(map.values()).sort((a, b) => a.firstStartedAtMs - b.firstStartedAtMs)
  return {
    groups,
    totalMs,
    problemCount: groups.length
  }
}

/**
 * Builds percentage-positioned blocks for a CSS-only timeline strip across the session span.
 */
export function buildTimelineBlocks(
  segments: readonly SessionTimeSegment[],
  problemLabels: Record<number, ProblemLabelInfo>,
  sessionStartedAt: string,
  sessionLastSeenAt: string
): TimelineBlock[] {
  const spanStart = Date.parse(sessionStartedAt)
  let spanEnd = Date.parse(sessionLastSeenAt)

  for (const seg of segments) {
    const endMs = Date.parse(seg.endedAt ?? seg.lastSeenAt)
    if (Number.isFinite(endMs) && endMs > spanEnd) {
      spanEnd = endMs
    }
  }

  if (!Number.isFinite(spanStart) || !Number.isFinite(spanEnd) || spanEnd <= spanStart) {
    return []
  }

  const spanMs = spanEnd - spanStart
  const blocks: TimelineBlock[] = []

  for (const seg of segments) {
    const segStart = Date.parse(seg.startedAt)
    const endedIso = seg.endedAt ?? seg.lastSeenAt
    const segEnd = Date.parse(endedIso)
    if (!Number.isFinite(segStart) || !Number.isFinite(segEnd)) continue
    const clampedStart = Math.max(spanStart, Math.min(spanEnd, segStart))
    const clampedEnd = Math.max(clampedStart, Math.min(spanEnd, segEnd))
    const durationMs = Math.max(0, clampedEnd - clampedStart)
    if (durationMs === 0) continue

    const leftPct = ((clampedStart - spanStart) / spanMs) * 100
    const widthPct = Math.max(0.6, (durationMs / spanMs) * 100)
    const info = seg.problemId !== null ? problemLabels[seg.problemId] : undefined
    const label = seg.problemId === null ? 'Session' : info ? info.displayId : `#${seg.problemId}`

    blocks.push({
      key: String(seg.id),
      leftPct,
      widthPct: Math.min(widthPct, 100 - leftPct),
      startedAt: seg.startedAt,
      endedAt: endedIso,
      durationMs,
      label
    })
  }

  return blocks
}
