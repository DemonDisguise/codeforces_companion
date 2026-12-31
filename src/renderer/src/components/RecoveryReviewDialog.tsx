import { useMemo, useState } from 'react'
import type { PracticeSessionSnapshot } from '../../../shared/browserSafe'
import { formatShortDuration } from '../features/practice/practiceModel'
import { useDialogA11y } from '../hooks/useDialogA11y'
import {
  buildTimelineBlocks,
  groupSegmentsByProblem,
  type ProblemLabelInfo,
  type RecoveryIntervalItem
} from './recoveryReviewModel'

export type { ProblemLabelInfo }

export interface RecoveryReviewDialogProps {
  session: PracticeSessionSnapshot
  problemLabels: Record<number, ProblemLabelInfo>
  busy: boolean
  onSessionChange: (next: PracticeSessionSnapshot) => void
  onResume: () => void
  onEnd: () => void
  onClose: () => void
}

function formatSegmentTime(iso: string | null): string {
  if (!iso) return '—'
  const date = new Date(iso)
  if (!Number.isFinite(date.getTime())) return iso
  return date.toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  })
}

function toMinutesInput(ms: number): string {
  const mins = ms / 60_000
  if (Number.isInteger(mins)) return String(mins)
  return String(Math.round(mins * 10) / 10)
}

export function RecoveryReviewDialog({
  session,
  problemLabels,
  busy,
  onSessionChange,
  onResume,
  onEnd,
  onClose
}: RecoveryReviewDialogProps): React.JSX.Element {
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(() => new Set())
  const [shownShortGroups, setShownShortGroups] = useState<Set<string>>(() => new Set())
  const [editingSegmentId, setEditingSegmentId] = useState<number | null>(null)
  const [durationMinutesInput, setDurationMinutesInput] = useState('')
  const [segmentBusyId, setSegmentBusyId] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)

  const { groups, totalMs, problemCount } = useMemo(
    () => groupSegmentsByProblem(session.segments, problemLabels),
    [session.segments, problemLabels]
  )

  const timelineBlocks = useMemo(
    () =>
      buildTimelineBlocks(
        session.segments,
        problemLabels,
        session.session.startedAt,
        session.session.lastSeenAt
      ),
    [session.segments, problemLabels, session.session.startedAt, session.session.lastSeenAt]
  )

  const toggleGroup = (groupKey: string): void => {
    setExpandedGroups((prev) => {
      const next = new Set(prev)
      if (next.has(groupKey)) {
        next.delete(groupKey)
      } else {
        next.add(groupKey)
      }
      return next
    })
  }

  const toggleShortIntervals = (groupKey: string): void => {
    setShownShortGroups((prev) => {
      const next = new Set(prev)
      if (next.has(groupKey)) {
        next.delete(groupKey)
      } else {
        next.add(groupKey)
      }
      return next
    })
  }

  const startEdit = (segmentId: number, currentMs: number): void => {
    setError(null)
    setEditingSegmentId(segmentId)
    setDurationMinutesInput(toMinutesInput(currentMs))
  }

  const handleSaveDuration = async (segmentId: number): Promise<void> => {
    const parsed = Number(durationMinutesInput.trim())
    if (!Number.isFinite(parsed) || parsed < 0) {
      setError('Enter a valid non-negative duration in minutes.')
      return
    }
    setSegmentBusyId(segmentId)
    setError(null)
    try {
      const next = await window.companion.editSessionSegment({
        segmentId,
        action: 'update',
        durationMs: Math.round(parsed * 60_000)
      })
      onSessionChange(next)
      setEditingSegmentId(null)
      setDurationMinutesInput('')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update segment.')
    } finally {
      setSegmentBusyId(null)
    }
  }

  const handleDeleteSegment = async (segmentId: number): Promise<void> => {
    setSegmentBusyId(segmentId)
    setError(null)
    try {
      const next = await window.companion.editSessionSegment({
        segmentId,
        action: 'delete'
      })
      onSessionChange(next)
      if (editingSegmentId === segmentId) {
        setEditingSegmentId(null)
        setDurationMinutesInput('')
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete segment.')
    } finally {
      setSegmentBusyId(null)
    }
  }

  const actionsDisabled = busy || segmentBusyId !== null
  const dialogRef = useDialogA11y<HTMLDivElement>({
    onClose,
    disableEscape: actionsDisabled
  })

  const renderIntervalRow = (item: RecoveryIntervalItem): React.JSX.Element => {
    const { segment, durationMs } = item
    const isEditing = editingSegmentId === segment.id
    const isSegBusy = segmentBusyId === segment.id

    return (
      <div key={segment.id} className="recovery-interval-row">
        <span className="recovery-interval-time">
          {formatSegmentTime(segment.startedAt)} –{' '}
          {formatSegmentTime(segment.endedAt ?? segment.lastSeenAt)}
          {segment.edited ? <span className="pill recovery-edited-pill">edited</span> : null}
        </span>
        <span className="recovery-interval-duration">
          {isEditing ? (
            <span className="recovery-edit-inline">
              <input
                type="number"
                min="0"
                step="0.5"
                className="form-input recovery-duration-input"
                aria-label="Duration in minutes"
                value={durationMinutesInput}
                onChange={(e) => setDurationMinutesInput(e.target.value)}
              />
              <span className="recovery-unit">m</span>
            </span>
          ) : (
            formatShortDuration(durationMs)
          )}
        </span>
        <span className="recovery-segment-actions">
          {isEditing ? (
            <>
              <button
                type="button"
                className="btn btn--primary btn--small"
                disabled={actionsDisabled}
                onClick={() => void handleSaveDuration(segment.id)}
              >
                Save
              </button>
              <button
                type="button"
                className="btn btn--small"
                disabled={isSegBusy}
                onClick={() => setEditingSegmentId(null)}
              >
                Cancel
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="btn btn--small"
                disabled={actionsDisabled}
                onClick={() => startEdit(segment.id, durationMs)}
              >
                Edit
              </button>
              <button
                type="button"
                className="btn btn--small"
                disabled={actionsDisabled}
                onClick={() => void handleDeleteSegment(segment.id)}
              >
                Delete
              </button>
            </>
          )}
        </span>
      </div>
    )
  }

  return (
    <div className="modal-backdrop" role="presentation">
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="modal-dialog modal-dialog--wide recovery-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="recovery-review-title"
      >
        <div className="modal-header">
          <h2 id="recovery-review-title" className="modal-title">
            Review recorded segments · Session #{session.session.id}
          </h2>
          <div className="recovery-header-meta" aria-label="Session summary">
            <span>Started {formatSegmentTime(session.session.startedAt)}</span>
            <span>Paused {formatSegmentTime(session.session.lastSeenAt)}</span>
            <span>
              Total <strong>{formatShortDuration(totalMs)}</strong>
            </span>
            <span>
              {problemCount} {problemCount === 1 ? 'problem' : 'problems'}
            </span>
          </div>
          {timelineBlocks.length > 0 ? (
            <div className="recovery-timeline" aria-label="Session timeline">
              {timelineBlocks.map((block) => (
                <div
                  key={block.key}
                  className="recovery-timeline-block"
                  style={{ left: `${block.leftPct}%`, width: `${block.widthPct}%` }}
                  title={`${block.label}: ${formatSegmentTime(block.startedAt)} – ${formatSegmentTime(block.endedAt)} (${formatShortDuration(block.durationMs)})`}
                />
              ))}
            </div>
          ) : null}
        </div>

        <div className="modal-body recovery-dialog-body">
          {error ? (
            <p className="status-message status-message--error" role="alert">
              {error}
            </p>
          ) : null}

          {groups.length === 0 ? (
            <p className="page-subtitle">No time segments recorded for this session.</p>
          ) : (
            <div className="recovery-groups">
              {groups.map((group) => {
                const isExpanded = expandedGroups.has(group.groupKey)
                const shortShown = shownShortGroups.has(group.groupKey)
                const panelId = `recovery-group-${group.groupKey}`
                const countLabel =
                  group.intervalCount === 1 ? '1 interval' : `${group.intervalCount} intervals`

                return (
                  <div key={group.groupKey} className="recovery-group">
                    <button
                      type="button"
                      className="recovery-group-toggle"
                      aria-expanded={isExpanded}
                      aria-controls={panelId}
                      onClick={() => toggleGroup(group.groupKey)}
                    >
                      <span
                        className={`recovery-chevron${isExpanded ? ' recovery-chevron--open' : ''}`}
                        aria-hidden="true"
                      >
                        ▸
                      </span>
                      <span className="recovery-group-label">
                        <span className="recovery-group-name">{group.label}</span>
                        {group.editedCount > 0 ? (
                          <span className="pill recovery-edited-pill">edited</span>
                        ) : null}
                      </span>
                      <span className="recovery-group-meta">{countLabel}</span>
                      <span className="recovery-group-total">
                        ~{formatShortDuration(group.totalMs)}
                      </span>
                    </button>

                    {isExpanded ? (
                      <div id={panelId} className="recovery-group-panel">
                        {group.regularIntervals.map(renderIntervalRow)}

                        {group.shortIntervals.length > 0 ? (
                          <>
                            <button
                              type="button"
                              className="recovery-short-toggle"
                              aria-expanded={shortShown}
                              onClick={() => toggleShortIntervals(group.groupKey)}
                            >
                              {group.shortIntervals.length}{' '}
                              {group.shortIntervals.length === 1
                                ? 'very short interval'
                                : 'very short intervals'}{' '}
                              {shortShown ? 'shown' : 'hidden'} (total{' '}
                              {formatShortDuration(group.shortTotalMs)}) ·{' '}
                              {shortShown ? 'Hide' : 'Show'}
                            </button>
                            {shortShown ? group.shortIntervals.map(renderIntervalRow) : null}
                          </>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                )
              })}
            </div>
          )}

          <p className="recovery-approx-note">
            Per-problem times are approximate. Very short intervals still count toward all totals.
          </p>
        </div>

        <div className="modal-footer">
          <button type="button" className="btn" disabled={actionsDisabled} onClick={onClose}>
            Close
          </button>
          <div className="modal-footer-actions">
            <button type="button" className="btn" disabled={actionsDisabled} onClick={onEnd}>
              End session
            </button>
            <button
              type="button"
              className="btn btn--primary"
              disabled={actionsDisabled}
              onClick={onResume}
            >
              Resume session
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
