import { useEffect, useState } from 'react'
import type { MoveTargetStatus } from '../../../shared/browserSafe'
import type { ClassifyPreviewResult, ProblemListItem, ProblemStatus } from '../../../shared/ipc'
import { useDialogA11y } from '../hooks/useDialogA11y'

const TARGET_STATUS_OPTIONS: readonly { value: MoveTargetStatus; label: string }[] = [
  { value: 'todo', label: 'Todo' },
  { value: 'attempted', label: 'Attempted' },
  { value: 'later', label: 'Later' },
  { value: 'solved', label: 'Solved' }
]

const STATUS_LABELS: Record<ProblemStatus, string> = {
  unreviewed: 'Unreviewed',
  todo: 'Todo',
  attempted: 'Attempted',
  later: 'Later',
  solved: 'Solved'
}

function getDefaultTargetStatus(current: ProblemStatus): MoveTargetStatus {
  if (current === 'unreviewed') return 'todo'
  if (current === 'todo') return 'attempted'
  if (current === 'attempted') return 'solved'
  if (current === 'later') return 'todo'
  return 'attempted'
}

export interface ClassifyDialogProps {
  problem: ProblemListItem
  lockedToStatus?: MoveTargetStatus
  sessionId?: number | null
  title?: string
  subtitle?: string
  onClose: () => void
  onClassified: (updated: ProblemListItem, message: string) => void
}

export function ClassifyDialog({
  problem,
  lockedToStatus,
  sessionId = null,
  title,
  subtitle,
  onClose,
  onClassified
}: ClassifyDialogProps): React.JSX.Element {
  const [toStatus, setToStatus] = useState<MoveTargetStatus>(
    () => lockedToStatus ?? getDefaultTargetStatus(problem.status)
  )
  const [preview, setPreview] = useState<ClassifyPreviewResult | null>(null)
  const [loadingPreview, setLoadingPreview] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [confirmDemotion, setConfirmDemotion] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [collisionOverride, setCollisionOverride] = useState<{
    sourceAbsPath: string | null
    destinationAbsPath: string | null
    collidingPath: string | null
  } | null>(null)

  useEffect(() => {
    let active = true

    window.companion
      .previewClassify({ problemId: problem.id, toStatus })
      .then((res) => {
        if (active) {
          setPreview(res)
        }
      })
      .catch((err) => {
        if (active) {
          setPreview(null)
          setActionError(err instanceof Error ? err.message : 'Could not preview move.')
        }
      })
      .finally(() => {
        if (active) {
          setLoadingPreview(false)
        }
      })

    return () => {
      active = false
    }
  }, [problem.id, toStatus])

  const isCollision = Boolean(collisionOverride || preview?.collision)
  const collisionSource = collisionOverride?.sourceAbsPath ?? preview?.sourceAbsPath ?? null
  const collisionDest =
    collisionOverride?.collidingPath ??
    collisionOverride?.destinationAbsPath ??
    preview?.collidingPath ??
    preview?.destinationAbsPath ??
    null

  const canConfirm =
    !loadingPreview &&
    !submitting &&
    !isCollision &&
    Boolean(preview?.ok) &&
    (!preview?.requiresSolvedDemotionWarning || confirmDemotion)

  const handleConfirm = async (): Promise<void> => {
    if (!canConfirm) return
    setSubmitting(true)
    setActionError(null)
    try {
      const result = await window.companion.classifyProblem({
        problemId: problem.id,
        toStatus,
        confirmSolvedDemotion: confirmDemotion,
        sessionId
      })
      if (result.collision) {
        setCollisionOverride({
          sourceAbsPath: result.sourceAbsPath,
          destinationAbsPath: result.destinationAbsPath,
          collidingPath: result.collidingPath
        })
        setActionError(result.error ?? 'Destination file already exists.')
        return
      }
      if (!result.ok || !result.problem) {
        setActionError(result.error ?? 'Could not classify problem.')
        return
      }
      const moveNote = preview?.needsFileMove ? ' and moved file' : ''
      onClassified(
        result.problem,
        `Updated ${result.problem.displayId} to ${STATUS_LABELS[toStatus]}${moveNote}.`
      )
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not classify problem.')
    } finally {
      setSubmitting(false)
    }
  }

  const handleReveal = async (targetPath: string | null): Promise<void> => {
    if (!targetPath) return
    try {
      await window.companion.revealFile({ path: targetPath })
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not reveal file in Explorer.')
    }
  }

  const availableTargets = TARGET_STATUS_OPTIONS.filter((opt) => opt.value !== problem.status)

  const dialogRef = useDialogA11y<HTMLDivElement>({
    onClose,
    disableEscape: submitting
  })

  return (
    <div className="modal-backdrop" role="presentation">
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="modal-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="classify-dialog-title"
      >
        <div className="modal-header">
          <h2 id="classify-dialog-title" className="modal-title">
            {title ?? `Classify ${problem.displayId}`}
          </h2>
          <p className="modal-subtitle">
            {subtitle ?? 'Review the status transition and exact file paths before confirming.'}
          </p>
        </div>

        <div className="modal-body">
          {!lockedToStatus ? (
            <div className="classify-field">
              <label htmlFor="classify-target-status" className="settings-row-label">
                Target status
              </label>
              <select
                id="classify-target-status"
                className="select-control"
                value={toStatus}
                disabled={submitting}
                onChange={(e) => {
                  setLoadingPreview(true)
                  setActionError(null)
                  setCollisionOverride(null)
                  setConfirmDemotion(false)
                  setToStatus(e.target.value as MoveTargetStatus)
                }}
              >
                {availableTargets.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          ) : null}

          <div className="classify-summary">
            <div className="classify-summary-row">
              <span className="classify-summary-label">Status change</span>
              <span className="classify-summary-value">
                <span className={`chip chip--${problem.status}`}>
                  {STATUS_LABELS[problem.status]}
                </span>
                <span className="classify-arrow" aria-hidden="true">
                  →
                </span>
                <span className={`chip chip--${toStatus}`}>{STATUS_LABELS[toStatus]}</span>
              </span>
            </div>

            {loadingPreview ? (
              <p className="settings-row-desc">Checking paths...</p>
            ) : preview ? (
              <>
                <div className="classify-summary-row classify-summary-row--stack">
                  <span className="classify-summary-label">Source path</span>
                  <code className="mono-path classify-path-box">
                    {collisionSource ??
                      preview.sourceAbsPath ??
                      'No file yet (database-only status update)'}
                  </code>
                </div>

                {preview.needsFileMove || isCollision ? (
                  <div className="classify-summary-row classify-summary-row--stack">
                    <span className="classify-summary-label">Destination path</span>
                    <code className="mono-path classify-path-box">
                      {collisionDest ?? preview.destinationAbsPath ?? '—'}
                    </code>
                  </div>
                ) : preview.sourceAbsPath ? (
                  <p className="settings-row-desc">
                    File is already in the target folder. Only the database status will be updated.
                  </p>
                ) : null}
              </>
            ) : null}
          </div>

          {isCollision ? (
            <div className="classify-alert classify-alert--collision" role="alert">
              <strong>File collision detected</strong>
              <p>
                A file already exists at the destination path. Codeforces Companion never overwrites
                files. Inspect both files in Explorer and resolve the duplicate manually.
              </p>
            </div>
          ) : null}

          {!isCollision && preview?.requiresSolvedDemotionWarning ? (
            <div className="classify-alert classify-alert--warning" role="alert">
              <strong>Correction warning</strong>
              <p>{preview.warningMessage}</p>
              <label className="classify-checkbox-label">
                <input
                  type="checkbox"
                  checked={confirmDemotion}
                  disabled={submitting}
                  onChange={(e) => setConfirmDemotion(e.target.checked)}
                />
                <span>Confirm demotion from Solved as an explicit correction</span>
              </label>
            </div>
          ) : null}

          {!isCollision && (actionError || preview?.error) ? (
            <p className="status-message status-message--error" role="alert">
              {actionError ?? preview?.error}
            </p>
          ) : null}
        </div>

        <div className="modal-footer">
          {isCollision ? (
            <>
              <button type="button" className="btn" onClick={onClose}>
                Cancel
              </button>
              <div className="modal-footer-actions">
                {collisionSource ? (
                  <button
                    type="button"
                    className="btn"
                    onClick={() => void handleReveal(collisionSource)}
                  >
                    Reveal source
                  </button>
                ) : null}
                <button
                  type="button"
                  className="btn btn--primary"
                  disabled={!collisionDest}
                  onClick={() => void handleReveal(collisionDest)}
                >
                  Reveal in Explorer
                </button>
              </div>
            </>
          ) : (
            <>
              <button type="button" className="btn" disabled={submitting} onClick={onClose}>
                Cancel
              </button>
              <button
                type="button"
                className="btn btn--primary"
                disabled={!canConfirm}
                onClick={() => void handleConfirm()}
              >
                {submitting
                  ? 'Applying...'
                  : preview?.needsFileMove
                    ? 'Confirm & Move'
                    : 'Confirm status'}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
