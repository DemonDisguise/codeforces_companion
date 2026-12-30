import { describe, expect, it } from 'vitest'
import {
  buildTimelineBlocks,
  groupSegmentsByProblem,
  SHORT_INTERVAL_THRESHOLD_MS,
  type SessionTimeSegment
} from '../src/renderer/src/components/recoveryReviewModel'

function seg(
  id: number,
  problemId: number | null,
  startedAt: string,
  endedAt: string,
  edited = false
): SessionTimeSegment {
  return {
    id,
    sessionId: 1,
    problemId,
    startedAt,
    endedAt,
    lastSeenAt: endedAt,
    edited
  }
}

const LABELS = {
  10: { displayId: '1367B', name: 'Even Array' },
  20: { displayId: '977C', name: null }
}

describe('recoveryReviewModel', () => {
  it('groups segments by problem and matches the ungrouped total', () => {
    const segments: SessionTimeSegment[] = [
      seg(1, 10, '2026-12-28T08:00:00.000Z', '2026-12-28T08:03:00.000Z'), // 180s
      seg(2, 20, '2026-12-28T08:03:00.000Z', '2026-12-28T08:05:00.000Z'), // 120s
      seg(3, 10, '2026-12-28T08:06:00.000Z', '2026-12-28T08:07:30.000Z') // 90s
    ]

    const result = groupSegmentsByProblem(segments, LABELS)
    expect(result.problemCount).toBe(2)
    expect(result.totalMs).toBe(390_000)

    expect(result.groups[0].label).toBe('1367B · Even Array')
    expect(result.groups[0].intervalCount).toBe(2)
    expect(result.groups[0].totalMs).toBe(270_000)

    expect(result.groups[1].label).toBe('977C')
    expect(result.groups[1].intervalCount).toBe(1)
    expect(result.groups[1].totalMs).toBe(120_000)

    const groupedSum = result.groups.reduce((acc, g) => acc + g.totalMs, 0)
    expect(groupedSum).toBe(result.totalMs)
  })

  it('collapses intervals strictly shorter than 5s while keeping them in all totals', () => {
    expect(SHORT_INTERVAL_THRESHOLD_MS).toBe(5_000)
    const segments: SessionTimeSegment[] = [
      seg(1, 10, '2026-12-28T08:00:00.000Z', '2026-12-28T08:00:02.000Z'), // 2s short
      seg(2, 10, '2026-12-28T08:00:05.000Z', '2026-12-28T08:00:08.000Z'), // 3s short
      seg(3, 10, '2026-12-28T08:00:10.000Z', '2026-12-28T08:00:15.000Z'), // 5s NOT short
      seg(4, 10, '2026-12-28T08:01:00.000Z', '2026-12-28T08:03:00.000Z') // 120s regular
    ]

    const result = groupSegmentsByProblem(segments, LABELS)
    const group = result.groups[0]
    expect(group.intervalCount).toBe(4)
    expect(group.regularIntervals.map((i) => i.segment.id)).toEqual([3, 4])
    expect(group.shortIntervals.map((i) => i.segment.id)).toEqual([1, 2])
    expect(group.shortTotalMs).toBe(5_000)
    expect(group.totalMs).toBe(130_000)
    expect(result.totalMs).toBe(130_000)
  })

  it('updates per-problem totals and editedCount after an edit and after a delete', () => {
    const initial: SessionTimeSegment[] = [
      seg(1, 10, '2026-12-28T08:00:00.000Z', '2026-12-28T08:05:00.000Z'), // 300s
      seg(2, 10, '2026-12-28T08:05:00.000Z', '2026-12-28T08:07:00.000Z'), // 120s
      seg(3, 20, '2026-12-28T08:07:00.000Z', '2026-12-28T08:10:00.000Z') // 180s
    ]

    // Edit seg 1 from 5m (300s) to 2m (120s), marked edited=true.
    const afterEdit: SessionTimeSegment[] = [
      seg(1, 10, '2026-12-28T08:00:00.000Z', '2026-12-28T08:02:00.000Z', true),
      initial[1],
      initial[2]
    ]
    const editedRes = groupSegmentsByProblem(afterEdit, LABELS)
    expect(editedRes.groups[0].totalMs).toBe(240_000)
    expect(editedRes.groups[0].editedCount).toBe(1)
    expect(editedRes.groups[1].totalMs).toBe(180_000)
    expect(editedRes.totalMs).toBe(420_000)

    // Delete seg 2 (120s).
    const afterDelete = afterEdit.filter((s) => s.id !== 2)
    const deletedRes = groupSegmentsByProblem(afterDelete, LABELS)
    expect(deletedRes.groups[0].intervalCount).toBe(1)
    expect(deletedRes.groups[0].totalMs).toBe(120_000)
    expect(deletedRes.groups[1].totalMs).toBe(180_000)
    expect(deletedRes.totalMs).toBe(300_000)
  })

  it('builds percentage-positioned timeline blocks across the session span', () => {
    const segments: SessionTimeSegment[] = [
      seg(1, 10, '2026-12-28T08:00:00.000Z', '2026-12-28T08:05:00.000Z'),
      seg(2, 20, '2026-12-28T08:10:00.000Z', '2026-12-28T08:20:00.000Z')
    ]
    const blocks = buildTimelineBlocks(
      segments,
      LABELS,
      '2026-12-28T08:00:00.000Z',
      '2026-12-28T08:20:00.000Z'
    )
    expect(blocks).toHaveLength(2)
    expect(blocks[0].leftPct).toBeCloseTo(0)
    expect(blocks[0].widthPct).toBeCloseTo(25)
    expect(blocks[1].leftPct).toBeCloseTo(50)
    expect(blocks[1].widthPct).toBeCloseTo(50)
  })
})
