import { useState } from 'react'

interface ReconnectScreenProps {
  missingPath: string
  reason: string
  onRetry: () => Promise<void>
  onChooseNewFolder: () => Promise<void>
}

export function ReconnectScreen({
  missingPath,
  reason,
  onRetry,
  onChooseNewFolder
}: ReconnectScreenProps): React.JSX.Element {
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)

  const handleRetry = async (): Promise<void> => {
    setBusy(true)
    setActionError(null)
    try {
      await onRetry()
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to check workspace.')
    } finally {
      setBusy(false)
    }
  }

  const handleChoose = async (): Promise<void> => {
    setBusy(true)
    setActionError(null)
    try {
      await onChooseNewFolder()
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to switch workspace.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="wizard-shell">
      <div className="wizard-container wizard-container--narrow">
        <section className="wizard-panel" aria-labelledby="reconnect-title">
          <div className="wizard-brand" style={{ marginBottom: 12 }}>
            Codeforces Companion
          </div>
          <h1 id="reconnect-title" className="page-title">
            Workspace unavailable
          </h1>
          <p className="page-subtitle">
            Your saved workspace folder could not be opened. The app will not switch folders
            automatically.
          </p>

          <div className="summary-list" style={{ marginTop: 18 }}>
            <div className="summary-row">
              <span className="summary-label">Saved path</span>
              <span className="mono-path">{missingPath}</span>
            </div>
            <div className="summary-row">
              <span className="summary-label">Status</span>
              <span className="status-message--error">{reason}</span>
            </div>
          </div>

          {actionError ? (
            <p className="status-message status-message--error" role="alert">
              {actionError}
            </p>
          ) : null}

          <div className="wizard-actions">
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => void handleRetry()}
            >
              Check again
            </button>
            <button
              type="button"
              className="btn btn--primary"
              disabled={busy}
              onClick={() => void handleChoose()}
            >
              Choose another folder
            </button>
          </div>
        </section>
      </div>
    </div>
  )
}
