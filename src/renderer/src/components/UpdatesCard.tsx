import { useEffect, useState } from 'react'
import type { UpdateStatePayload } from '../../../shared/ipc'

function getStatusLabel(state: UpdateStatePayload): string {
  switch (state.status) {
    case 'checking':
      return 'Checking for updates...'
    case 'up-to-date':
      return 'Up to date'
    case 'available':
      return state.availableVersion
        ? `Update available: v${state.availableVersion}`
        : 'Update available'
    case 'downloading':
      return `Downloading update... ${state.progressPercent ?? 0}%`
    case 'ready':
      return state.availableVersion
        ? `Ready to install v${state.availableVersion}`
        : 'Ready to install'
    case 'error':
      return state.message ?? 'Could not check for updates.'
    case 'idle':
    default:
      return state.message ?? 'No update check run yet.'
  }
}

export function UpdatesCard(): React.JSX.Element {
  const [state, setState] = useState<UpdateStatePayload | null>(null)
  const [actionBusy, setActionBusy] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    window.companion
      .getUpdateState()
      .then((initial) => {
        if (active) {
          setState(initial)
        }
      })
      .catch(() => {
        // Non-fatal if update state fails to load.
      })
    const unsubscribe = window.companion.onUpdateStateChanged((next) => {
      if (active) {
        setState(next)
      }
    })
    return () => {
      active = false
      unsubscribe()
    }
  }, [])

  const handleCheck = async (): Promise<void> => {
    setActionBusy(true)
    setActionError(null)
    try {
      const next = await window.companion.checkForUpdates()
      setState(next)
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not check for updates.')
    } finally {
      setActionBusy(false)
    }
  }

  const handleDownload = async (): Promise<void> => {
    setActionBusy(true)
    setActionError(null)
    try {
      const res = await window.companion.downloadUpdate()
      setState(res.state)
      if (!res.ok && res.error) {
        setActionError(res.error)
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not download update.')
    } finally {
      setActionBusy(false)
    }
  }

  const handleInstall = async (): Promise<void> => {
    setActionBusy(true)
    setActionError(null)
    try {
      const res = await window.companion.installUpdate()
      setState(res.state)
      if (!res.ok && res.error) {
        setActionError(res.error)
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not install update.')
    } finally {
      setActionBusy(false)
    }
  }

  const handleToggleAutoCheck = async (nextValue: boolean): Promise<void> => {
    setActionError(null)
    try {
      const next = await window.companion.setAutoCheckUpdates({ autoCheck: nextValue })
      setState(next)
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not save update preference.')
    }
  }

  const isChecking = state?.status === 'checking'
  const isDownloading = state?.status === 'downloading'
  const isAvailable = state?.status === 'available'
  const isReady = state?.status === 'ready'
  const isError = state?.status === 'error'
  const statusLabel = state ? getStatusLabel(state) : 'Loading update status...'
  const showSeparateMessage =
    state !== null &&
    state.status !== 'idle' &&
    state.status !== 'error' &&
    state.message !== null &&
    state.message.length > 0 &&
    state.message !== statusLabel

  return (
    <div className="settings-card" aria-label="Updates">
      <div className="settings-row">
        <div>
          <div className="settings-row-label">Updates</div>
          <div className="settings-row-desc">
            {state ? `Current version: v${state.currentVersion}` : 'Loading version...'}
            {' · '}
            Last checked:{' '}
            {state?.lastCheckedAt ? new Date(state.lastCheckedAt).toLocaleString() : 'Never'}
          </div>
          <p
            className={isError ? 'status-message status-message--error' : 'settings-row-desc'}
            role={isError ? 'alert' : undefined}
          >
            {statusLabel}
          </p>
          {showSeparateMessage ? (
            <p className="status-message" role="status">
              {state.message}
            </p>
          ) : null}
          {actionError && actionError !== state?.message ? (
            <p className="status-message status-message--error" role="alert">
              {actionError}
            </p>
          ) : null}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn"
            disabled={!state || actionBusy || isChecking || isDownloading}
            onClick={() => void handleCheck()}
          >
            {isChecking ? 'Checking...' : 'Check for updates'}
          </button>

          {isAvailable ? (
            <button
              type="button"
              className="btn btn--primary"
              disabled={actionBusy}
              onClick={() => void handleDownload()}
            >
              Download
            </button>
          ) : null}

          {isReady ? (
            <button
              type="button"
              className="btn btn--primary"
              disabled={actionBusy}
              onClick={() => void handleInstall()}
            >
              Restart to install
            </button>
          ) : null}
        </div>
      </div>

      {isDownloading ? (
        <div className="settings-row">
          <div style={{ width: '100%' }}>
            <progress
              value={state.progressPercent ?? 0}
              max={100}
              aria-label="Update download progress"
              style={{ width: '100%' }}
            />
            <span className="settings-row-desc" role="status" aria-live="polite">
              {Math.round(state.progressPercent ?? 0)}% downloaded
            </span>
          </div>
        </div>
      ) : null}

      {state?.releaseNotes ? (
        <div className="settings-row">
          <div style={{ width: '100%' }}>
            <div className="settings-row-label">Release notes</div>
            <div
              className="settings-row-desc"
              style={{ whiteSpace: 'pre-wrap', marginTop: 4, userSelect: 'text' }}
            >
              {state.releaseNotes}
            </div>
          </div>
        </div>
      ) : null}

      <div className="settings-row">
        <div>
          <div className="settings-row-label">Check automatically</div>
          <div className="settings-row-desc">
            Check for updates on startup at most once every 24 hours. Fails silently when offline.
          </div>
        </div>

        <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <input
            type="checkbox"
            checked={state?.autoCheck ?? true}
            disabled={!state}
            onChange={(e) => void handleToggleAutoCheck(e.target.checked)}
          />
          <span>{state?.autoCheck === false ? 'Off' : 'On'}</span>
        </label>
      </div>
    </div>
  )
}
