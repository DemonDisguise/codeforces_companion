import { useEffect, useState } from 'react'
import type { ReminderSettingsPatch, ReminderSettingsPayload } from '../../../shared/ipc'

const TIME_FORMAT_REGEX = /^([01]\d|2[0-3]):([0-5]\d)$/

export function RemindersCard(): React.JSX.Element {
  const [settings, setSettings] = useState<ReminderSettingsPayload | null>(null)
  const [timeInput, setTimeInput] = useState('19:00')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    window.companion
      .getRemindersSettings()
      .then((initial) => {
        if (!active) return
        setSettings(initial)
        setTimeInput(initial.time)
      })
      .catch(() => {
        // Non-fatal if reminder settings fail to load.
      })
    return () => {
      active = false
    }
  }, [])

  const applyPatch = async (patch: ReminderSettingsPatch, okMessage?: string): Promise<void> => {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const updated = await window.companion.setRemindersSettings(patch)
      setSettings(updated)
      setTimeInput(updated.time)
      if (okMessage) {
        setNotice(okMessage)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save reminder setting.')
    } finally {
      setBusy(false)
    }
  }

  const handleTimeChange = (nextValue: string): void => {
    setTimeInput(nextValue)
    setError(null)
    setNotice(null)
    if (TIME_FORMAT_REGEX.test(nextValue)) {
      void applyPatch({ time: nextValue }, `Reminder time saved: ${nextValue}`)
    }
  }

  const handleSendTest = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const result = await window.companion.sendTestReminder()
      if (!result.ok) {
        setError(result.error ?? 'Could not send test notification.')
      } else {
        setNotice('Test notification sent.')
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not send test notification.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="settings-card" aria-label="Reminders">
      <div className="settings-row">
        <div>
          <div className="settings-row-label">Reminders</div>
          <div className="settings-row-desc">
            Reminders appear only while Codeforces Companion is open or minimized. Windows Focus
            Assist can hide them.
          </div>
          {settings && !settings.supported ? (
            <p className="status-message status-message--error" role="alert">
              System notifications are not supported on this device.
            </p>
          ) : null}
          {error ? (
            <p className="status-message status-message--error" role="alert">
              {error}
            </p>
          ) : null}
          {notice && !error ? (
            <p className="status-message" role="status">
              {notice}
            </p>
          ) : null}
        </div>

        <label className="classify-checkbox-label">
          <input
            type="checkbox"
            checked={settings?.enabled ?? false}
            disabled={!settings || busy}
            onChange={(e) => void applyPatch({ enabled: e.target.checked })}
          />
          <span>{settings?.enabled ? 'Daily reminder on' : 'Daily reminder off'}</span>
        </label>
      </div>

      <div className="settings-row">
        <div>
          <label htmlFor="reminder-time-input" className="settings-row-label">
            Reminder time
          </label>
          <div className="settings-row-desc">
            Local time (24-hour HH:MM). Skips for the day if opened more than 15 minutes late.
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <input
            id="reminder-time-input"
            type="time"
            className="settings-input"
            value={timeInput}
            disabled={!settings || busy}
            onChange={(e) => handleTimeChange(e.target.value)}
          />
          <button
            type="button"
            className="btn"
            disabled={!settings || busy || !settings.supported}
            onClick={() => void handleSendTest()}
          >
            Send test notification
          </button>
        </div>
      </div>

      <div className="settings-row">
        <div>
          <div className="settings-row-label">Skip if I already practised today</div>
          <div className="settings-row-desc">
            Uses the same check as Dashboard solved today and active practice time.
          </div>
        </div>

        <label className="classify-checkbox-label">
          <input
            type="checkbox"
            checked={settings?.skipIfPractised ?? true}
            disabled={!settings || busy}
            onChange={(e) => void applyPatch({ skipIfPractised: e.target.checked })}
          />
          <span>{settings?.skipIfPractised === false ? 'Off' : 'On'}</span>
        </label>
      </div>
    </div>
  )
}
