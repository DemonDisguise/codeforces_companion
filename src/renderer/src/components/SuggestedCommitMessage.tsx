import { useEffect, useId, useRef, useState } from 'react'
import type { CommitMessagePayload } from '../../../shared/ipc'

export interface SuggestedCommitMessageProps {
  /** When provided (e.g. Reports screen), locks/syncs the message to this local date. */
  selectedDate?: string | null
  /** Optional callback when the user picks a different date inside the component. */
  onSelectDate?: (localDate: string) => void
  /** Incremented by parent screens to reload when workspace data changes. */
  refreshToken?: number
  /** Shown plainly when Git is missing or the workspace is not a repository. */
  gitUnavailableNote?: string | null
  /** Whether to show the activity-limited date picker. Defaults to true. */
  showDatePicker?: boolean
}

export function SuggestedCommitMessage({
  selectedDate,
  onSelectDate,
  refreshToken = 0,
  gitUnavailableNote = null,
  showDatePicker = true
}: SuggestedCommitMessageProps): React.JSX.Element {
  const selectId = useId()
  const [internalDate, setInternalDate] = useState<string | undefined>(undefined)
  const [payload, setPayload] = useState<CommitMessagePayload | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [copyError, setCopyError] = useState<string | null>(null)
  const copiedTimerRef = useRef<number | null>(null)

  const effectiveDate = selectedDate !== undefined ? (selectedDate ?? undefined) : internalDate

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current)
      }
    }
  }, [])

  useEffect(() => {
    let active = true
    window.companion
      .getSuggestedCommitMessage(effectiveDate ? { localDate: effectiveDate } : undefined)
      .then((result) => {
        if (!active) return
        setPayload(result)
        setError(null)
      })
      .catch((err) => {
        if (!active) return
        setError(err instanceof Error ? err.message : 'Unable to build suggested commit message.')
      })
      .finally(() => {
        if (active) {
          setLoading(false)
        }
      })
    return () => {
      active = false
    }
  }, [effectiveDate, refreshToken])

  const handleDateChange = (nextDate: string): void => {
    setCopied(false)
    setCopyError(null)
    if (onSelectDate) {
      onSelectDate(nextDate)
    }
    if (selectedDate === undefined) {
      setInternalDate(nextDate)
    }
  }

  const handleCopy = async (): Promise<void> => {
    if (!payload?.message) return
    setCopyError(null)
    try {
      await window.companion.copyCommitMessage({ text: payload.message })
      setCopied(true)
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current)
      }
      copiedTimerRef.current = window.setTimeout(() => {
        setCopied(false)
        copiedTimerRef.current = null
      }, 2000)
    } catch (err) {
      setCopyError(err instanceof Error ? err.message : 'Unable to copy commit message.')
    }
  }

  const activityDates = payload?.activityDates ?? []
  const currentDate = payload?.localDate ?? effectiveDate ?? ''
  const showQuickRecentChoice =
    Boolean(payload && !payload.message && payload.mostRecentActivityDate) &&
    payload?.mostRecentActivityDate !== currentDate

  return (
    <div className="commit-message-box" aria-label="Suggested commit message">
      <div className="commit-message-header">
        <div>
          <div className="settings-row-label">Suggested commit message</div>
          <div className="settings-row-desc">
            Copy and commit manually — this app never commits for you.
          </div>
        </div>

        {showDatePicker && activityDates.length > 0 ? (
          <div className="commit-message-date-control">
            <label htmlFor={selectId} className="commit-message-date-label">
              Date
            </label>
            <select
              id={selectId}
              className="commit-message-select"
              value={activityDates.includes(currentDate) ? currentDate : ''}
              onChange={(e) => {
                if (e.target.value) {
                  handleDateChange(e.target.value)
                }
              }}
            >
              {!activityDates.includes(currentDate) ? (
                <option value="">
                  {currentDate ? `${currentDate} (no activity)` : 'Select date'}
                </option>
              ) : null}
              {activityDates.map((date) => (
                <option key={date} value={date}>
                  {date}
                </option>
              ))}
            </select>
          </div>
        ) : null}
      </div>

      {gitUnavailableNote ? <p className="git-notice">{gitUnavailableNote}</p> : null}

      {error ? (
        <p className="status-message status-message--error" role="alert">
          {error}
        </p>
      ) : null}

      {loading && !payload ? (
        <p className="git-notice">Loading commit message...</p>
      ) : payload?.message ? (
        <div className="commit-message-row">
          <input
            type="text"
            readOnly
            className="commit-message-input mono-path"
            value={payload.message}
            aria-label="Suggested commit message text"
            onFocus={(e) => e.currentTarget.select()}
          />
          <button type="button" className="btn btn--small" onClick={() => void handleCopy()}>
            {copied ? 'Copied' : 'Copy'}
          </button>
        </div>
      ) : (
        <div className="commit-message-empty">
          <span className="git-notice">No practice recorded for this date</span>
          {showQuickRecentChoice && payload?.mostRecentActivityDate ? (
            <button
              type="button"
              className="btn btn--small"
              onClick={() => handleDateChange(payload.mostRecentActivityDate!)}
            >
              Use most recent ({payload.mostRecentActivityDate})
            </button>
          ) : null}
        </div>
      )}

      {copied ? (
        <p className="status-message status-message--ok commit-message-status" role="status">
          Copied
        </p>
      ) : null}
      {copyError ? (
        <p className="status-message status-message--error" role="alert">
          {copyError}
        </p>
      ) : null}
    </div>
  )
}
