import { useCallback, useEffect, useRef, useState } from 'react'
import {
  isValidCodeforcesProblemUrl,
  MAX_REFLECTION_LENGTH,
  MIN_SOLVED_FOR_AVERAGE_TIME,
  type DailyReportData,
  type SessionOutcome
} from '../../../shared/browserSafe'
import { SuggestedCommitMessage } from '../components/SuggestedCommitMessage'
import type { ReportDayListItemPayload, ReportDayPayload } from '../../../shared/ipc'

const AUTOSAVE_DELAY_MS = 1200

function formatReportDuration(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms) || ms < 0) {
    return 'not tracked'
  }
  const totalSeconds = Math.floor(ms / 1000)
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  if (hours > 0) {
    return `${hours}h ${minutes}m`
  }
  if (minutes > 0) {
    return `${minutes}m ${seconds}s`
  }
  return `${seconds}s`
}

function formatDaySummaryLine(day: ReportDayListItemPayload): string {
  const timeText = day.hasTrackedTime ? formatReportDuration(day.totalActiveTimeMs) : 'not tracked'
  return `${day.solved} solved · ${day.attempted} attempted · ${timeText}`
}

function formatLocalTime(utcIso: string | null, timeZone: string): string {
  if (!utcIso) return 'not tracked'
  const ms = Date.parse(utcIso)
  if (!Number.isFinite(ms)) return 'not tracked'
  return new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  }).format(new Date(ms))
}

function formatOutcomeLabel(outcome: SessionOutcome | 'not tracked'): string {
  if (outcome === 'later') return 'postponed'
  return outcome
}

export interface ReportsPageProps {
  refreshToken: number
}

export function ReportsPage({ refreshToken }: ReportsPageProps): React.JSX.Element {
  const [days, setDays] = useState<ReportDayListItemPayload[]>([])
  const [selectedDate, setSelectedDate] = useState<string | null>(null)
  const [dayPayload, setDayPayload] = useState<ReportDayPayload | null>(null)
  const [loadingList, setLoadingList] = useState(true)
  const [loadingDay, setLoadingDay] = useState(false)
  const [listError, setListError] = useState<string | null>(null)
  const [dayError, setDayError] = useState<string | null>(null)

  const [reflectionDraft, setReflectionDraft] = useState('')
  const [savedReflection, setSavedReflection] = useState('')
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'dirty' | 'error'>(
    'idle'
  )
  const [saveError, setSaveError] = useState<string | null>(null)

  const [rebuildBusy, setRebuildBusy] = useState(false)
  const [rebuildNotice, setRebuildNotice] = useState<string | null>(null)
  const [rebuildError, setRebuildError] = useState<string | null>(null)

  const [openError, setOpenError] = useState<string | null>(null)

  const autosaveTimerRef = useRef<number | null>(null)
  const activeDateRef = useRef<string | null>(null)
  const reflectionDraftRef = useRef('')
  const savedReflectionRef = useRef('')

  useEffect(() => {
    activeDateRef.current = selectedDate
  }, [selectedDate])

  useEffect(() => {
    reflectionDraftRef.current = reflectionDraft
  }, [reflectionDraft])

  useEffect(() => {
    savedReflectionRef.current = savedReflection
  }, [savedReflection])

  const clearAutosaveTimer = useCallback((): void => {
    if (autosaveTimerRef.current !== null) {
      window.clearTimeout(autosaveTimerRef.current)
      autosaveTimerRef.current = null
    }
  }, [])

  useEffect(() => () => clearAutosaveTimer(), [clearAutosaveTimer])

  const loadDaysList = useCallback(async (preferredDate?: string | null): Promise<void> => {
    setListError(null)
    try {
      const nextDays = await window.companion.listReportDays()
      setDays(nextDays)
      setSelectedDate((prev) => {
        const candidate = preferredDate !== undefined ? preferredDate : prev
        if (candidate && nextDays.some((d) => d.localDate === candidate)) {
          return candidate
        }
        return nextDays[0]?.localDate ?? null
      })
    } catch (err) {
      setListError(err instanceof Error ? err.message : 'Could not load report dates.')
    } finally {
      setLoadingList(false)
    }
  }, [])

  useEffect(() => {
    let active = true
    window.companion
      .listReportDays()
      .then((nextDays) => {
        if (!active) return
        setDays(nextDays)
        setListError(null)
        setSelectedDate((prev) => {
          if (prev && nextDays.some((d) => d.localDate === prev)) {
            return prev
          }
          return nextDays[0]?.localDate ?? null
        })
      })
      .catch((err) => {
        if (active) {
          setListError(err instanceof Error ? err.message : 'Could not load report dates.')
        }
      })
      .finally(() => {
        if (active) {
          setLoadingList(false)
        }
      })
    return () => {
      active = false
    }
  }, [refreshToken])

  const loadSelectedDay = useCallback(async (dateKey: string): Promise<void> => {
    setLoadingDay(true)
    setDayError(null)
    setOpenError(null)
    try {
      const payload = await window.companion.getReportDay({ localDate: dateKey })
      if (activeDateRef.current !== dateKey) return
      setDayPayload(payload)
      setReflectionDraft(payload.report.reflection)
      setSavedReflection(payload.report.reflection)
      setSaveState('saved')
      setSaveError(null)
    } catch (err) {
      if (activeDateRef.current !== dateKey) return
      setDayError(err instanceof Error ? err.message : 'Could not load report.')
      setDayPayload(null)
    } finally {
      if (activeDateRef.current === dateKey) {
        setLoadingDay(false)
      }
    }
  }, [])

  useEffect(() => {
    clearAutosaveTimer()
    if (!selectedDate) {
      return
    }
    let active = true
    const dateKey = selectedDate
    window.companion
      .getReportDay({ localDate: dateKey })
      .then((payload) => {
        if (!active || activeDateRef.current !== dateKey) return
        setDayPayload(payload)
        setReflectionDraft(payload.report.reflection)
        setSavedReflection(payload.report.reflection)
        setSaveState('saved')
        setSaveError(null)
        setDayError(null)
        setOpenError(null)
      })
      .catch((err) => {
        if (!active || activeDateRef.current !== dateKey) return
        setDayError(err instanceof Error ? err.message : 'Could not load report.')
        setDayPayload(null)
      })
      .finally(() => {
        if (active && activeDateRef.current === dateKey) {
          setLoadingDay(false)
        }
      })
    return () => {
      active = false
    }
  }, [selectedDate, clearAutosaveTimer])

  const saveReflection = useCallback(
    async (dateKey: string, text: string): Promise<void> => {
      clearAutosaveTimer()
      if (text.length > MAX_REFLECTION_LENGTH) {
        setSaveState('error')
        setSaveError(`Reflection must be at most ${MAX_REFLECTION_LENGTH} characters.`)
        return
      }
      setSaveState('saving')
      setSaveError(null)
      try {
        const res = await window.companion.setReportReflection({ localDate: dateKey, text })
        if (activeDateRef.current !== dateKey) return
        const persisted = res.note.reflection
        setSavedReflection(persisted)
        if (reflectionDraftRef.current === text) {
          setReflectionDraft(persisted)
          setSaveState(res.report.ok ? 'saved' : 'error')
        } else {
          setSaveState('dirty')
        }
        if (!res.report.ok && res.report.error) {
          setSaveError(`Saved to database, but writing file failed: ${res.report.error}`)
        }
        const refreshed = await window.companion.getReportDay({ localDate: dateKey })
        if (activeDateRef.current === dateKey) {
          setDayPayload(refreshed)
        }
        void loadDaysList(dateKey)
      } catch (err) {
        if (activeDateRef.current !== dateKey) return
        setSaveState('error')
        setSaveError(err instanceof Error ? err.message : 'Could not save reflection.')
      }
    },
    [clearAutosaveTimer, loadDaysList]
  )

  const handleReflectionChange = (value: string): void => {
    setReflectionDraft(value)
    setSaveError(null)
    if (value === savedReflectionRef.current) {
      clearAutosaveTimer()
      setSaveState('saved')
      return
    }
    setSaveState('dirty')
    clearAutosaveTimer()
    const targetDate = activeDateRef.current
    if (!targetDate) return
    autosaveTimerRef.current = window.setTimeout(() => {
      autosaveTimerRef.current = null
      if (
        activeDateRef.current === targetDate &&
        reflectionDraftRef.current !== savedReflectionRef.current
      ) {
        void saveReflection(targetDate, reflectionDraftRef.current)
      }
    }, AUTOSAVE_DELAY_MS)
  }

  const handleReflectionBlur = (): void => {
    const targetDate = activeDateRef.current
    if (!targetDate) return
    if (reflectionDraftRef.current !== savedReflectionRef.current) {
      void saveReflection(targetDate, reflectionDraftRef.current)
    }
  }

  const handleSelectDate = async (dateKey: string): Promise<void> => {
    if (dateKey === selectedDate) return
    clearAutosaveTimer()
    const prevDate = activeDateRef.current
    if (prevDate && reflectionDraftRef.current !== savedReflectionRef.current) {
      await saveReflection(prevDate, reflectionDraftRef.current)
    }
    setSelectedDate(dateKey)
  }

  const handleOpenFile = async (): Promise<void> => {
    if (!selectedDate) return
    setOpenError(null)
    try {
      const res = await window.companion.openReportFile({ localDate: selectedDate, mode: 'open' })
      if (!res.ok) {
        setOpenError(res.error ?? 'Could not open report file.')
      }
    } catch (err) {
      setOpenError(err instanceof Error ? err.message : 'Could not open report file.')
    }
  }

  const handleRebuildReports = async (): Promise<void> => {
    setRebuildBusy(true)
    setRebuildNotice(null)
    setRebuildError(null)
    try {
      const res = await window.companion.rebuildAllReports()
      if (res.skipped) {
        setRebuildNotice('Report export is disabled in Settings. No files were written.')
      } else if (res.ok) {
        const count = res.writtenDates.length
        setRebuildNotice(count === 1 ? 'Rebuilt 1 report file.' : `Rebuilt ${count} report files.`)
      } else {
        setRebuildError(res.error ?? 'Failed to rebuild reports.')
      }
      await loadDaysList(selectedDate)
      if (selectedDate) {
        await loadSelectedDay(selectedDate)
      }
    } catch (err) {
      setRebuildError(err instanceof Error ? err.message : 'Failed to rebuild reports.')
    } finally {
      setRebuildBusy(false)
    }
  }

  const handleOpenProblemUrl = async (url: string): Promise<void> => {
    if (!isValidCodeforcesProblemUrl(url)) return
    try {
      await window.companion.openExternal({ url })
    } catch (err) {
      setOpenError(err instanceof Error ? err.message : 'Could not open Codeforces link.')
    }
  }

  const openFileDisabledReason = !dayPayload
    ? 'Select a date first.'
    : !dayPayload.reportsEnabled
      ? 'Report export is disabled in Settings.'
      : !dayPayload.fileExists
        ? 'Report file has not been written yet. Use Rebuild reports to generate it.'
        : null

  const isDirty = reflectionDraft !== savedReflection
  const report: DailyReportData | null = dayPayload?.report ?? null

  return (
    <div className="page-container reports-page">
      <header className="page-header reports-header">
        <div>
          <h1 className="page-title">Reports</h1>
          <p className="page-subtitle">Daily practice summaries and reflections stored locally.</p>
        </div>
        <div className="reports-header-actions">
          <button
            type="button"
            className="btn"
            disabled={!selectedDate || openFileDisabledReason !== null}
            title={openFileDisabledReason ?? `Open ${selectedDate}.md in your default app`}
            onClick={() => void handleOpenFile()}
          >
            Open file
          </button>
          <button
            type="button"
            className="btn btn--primary"
            disabled={rebuildBusy}
            onClick={() => void handleRebuildReports()}
          >
            {rebuildBusy ? 'Rebuilding...' : 'Rebuild reports'}
          </button>
        </div>
      </header>

      {rebuildNotice ? (
        <p className="status-message" role="status">
          {rebuildNotice}
        </p>
      ) : null}
      {rebuildError ? (
        <p className="status-message status-message--error" role="alert">
          {rebuildError}
        </p>
      ) : null}
      {openError ? (
        <p className="status-message status-message--error" role="alert">
          {openError}
        </p>
      ) : null}

      {loadingList ? (
        <section className="empty-panel" aria-live="polite">
          <p className="empty-panel-body">Loading reports...</p>
        </section>
      ) : listError ? (
        <section className="empty-panel" role="alert">
          <h2 className="empty-panel-title">Could not load reports</h2>
          <p className="empty-panel-body">{listError}</p>
          <div className="settings-actions" style={{ marginTop: 12 }}>
            <button type="button" className="btn btn--primary" onClick={() => void loadDaysList()}>
              Retry
            </button>
          </div>
        </section>
      ) : days.length === 0 ? (
        <section className="empty-panel">
          <h2 className="empty-panel-title">No reports yet</h2>
          <p className="empty-panel-body">
            Start a practice session and record outcomes to generate your first daily report.
          </p>
        </section>
      ) : (
        <div className="reports-layout">
          <nav className="reports-date-list" aria-label="Report dates">
            {days.map((day) => {
              const isSelected = day.localDate === selectedDate
              return (
                <button
                  key={day.localDate}
                  type="button"
                  className={`reports-date-item${isSelected ? ' reports-date-item--selected' : ''}`}
                  aria-current={isSelected ? 'true' : undefined}
                  onClick={() => void handleSelectDate(day.localDate)}
                >
                  <span className="reports-date-title">{day.localDate}</span>
                  <span className="reports-date-summary">{formatDaySummaryLine(day)}</span>
                </button>
              )
            })}
          </nav>

          <section className="reports-detail" aria-live="polite">
            {loadingDay ? (
              <p className="page-subtitle">Loading report...</p>
            ) : dayError ? (
              <div className="empty-panel" role="alert">
                <h2 className="empty-panel-title">Could not load report</h2>
                <p className="empty-panel-body">{dayError}</p>
                {selectedDate ? (
                  <div className="settings-actions" style={{ marginTop: 12 }}>
                    <button
                      type="button"
                      className="btn btn--primary"
                      onClick={() => void loadSelectedDay(selectedDate)}
                    >
                      Retry
                    </button>
                  </div>
                ) : null}
              </div>
            ) : report ? (
              <>
                <div className="reports-detail-head">
                  <h2 className="reports-detail-title">
                    {report.localDate} ({report.weekday})
                  </h2>
                  {!report.hasActivity ? (
                    <p className="page-subtitle">No activity recorded on this date.</p>
                  ) : null}
                </div>

                <div className="reports-summary-stats" aria-label="Daily summary">
                  <div className="reports-stat">
                    <strong>{report.sessionCount}</strong>
                    <span className="reports-stat-label">
                      {report.sessionCount === 1 ? 'session' : 'sessions'}
                    </span>
                  </div>
                  <div className="reports-stat">
                    <strong>
                      {report.hasTrackedTime
                        ? formatReportDuration(report.totalActiveTimeMs)
                        : 'not tracked'}
                    </strong>
                    <span className="reports-stat-label">active time</span>
                  </div>
                  <div className="reports-stat">
                    <strong>{report.counts.solved}</strong>
                    <span className="reports-stat-label">solved</span>
                  </div>
                  <div className="reports-stat">
                    <strong>{report.counts.attempted}</strong>
                    <span className="reports-stat-label">attempted</span>
                  </div>
                  <div className="reports-stat">
                    <strong>{report.counts.postponed}</strong>
                    <span className="reports-stat-label">postponed</span>
                  </div>
                  <div className="reports-stat">
                    <strong>{report.counts.skipped}</strong>
                    <span className="reports-stat-label">skipped</span>
                  </div>
                </div>

                <div className="reports-section">
                  <h3 className="dashboard-section-label">Solved by rating</h3>
                  {report.solvedByRating.length === 0 ? (
                    <p className="reports-muted-line">None</p>
                  ) : (
                    <div className="reports-pill-row">
                      {report.solvedByRating.map((entry) => (
                        <span key={entry.rating ?? 'unknown'} className="pill">
                          {entry.rating !== null ? entry.rating : 'not tracked'}: {entry.count}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                <div className="reports-section">
                  <h3 className="dashboard-section-label">Average time per solved problem</h3>
                  {report.avgTimePerSolvedMs !== null ? (
                    <p className="reports-text-line">
                      {formatReportDuration(report.avgTimePerSolvedMs)} (across{' '}
                      {report.solvedWithTimeCount} solved problems with tracked time)
                    </p>
                  ) : (
                    <p className="reports-muted-line">
                      not tracked (requires at least {MIN_SOLVED_FOR_AVERAGE_TIME} solved problems
                      with tracked time; {report.solvedWithTimeCount} recorded)
                    </p>
                  )}
                </div>

                <div className="reports-section">
                  <h3 className="dashboard-section-label">Sessions</h3>
                  {report.sessions.length === 0 ? (
                    <p className="reports-muted-line">No sessions recorded.</p>
                  ) : (
                    <div className="reports-rows">
                      {report.sessions.map((session) => (
                        <div key={session.sessionId} className="reports-row">
                          <span className="reports-row-id">Session {session.sessionId}</span>
                          <span className="reports-row-sub">
                            {formatLocalTime(session.startedAt, report.timeZone)} –{' '}
                            {session.endedAt
                              ? formatLocalTime(session.endedAt, report.timeZone)
                              : 'ongoing'}{' '}
                            ({session.status})
                          </span>
                          <span className="reports-row-meta">
                            {session.hasTrackedTime
                              ? formatReportDuration(session.activeTimeMs)
                              : 'not tracked'}{' '}
                            · {session.counts.solved} solved, {session.counts.attempted} attempted,{' '}
                            {session.counts.postponed} postponed, {session.counts.skipped} skipped
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="reports-section">
                  <h3 className="dashboard-section-label">Problems</h3>
                  {report.problems.length === 0 ? (
                    <p className="reports-muted-line">No problems recorded.</p>
                  ) : (
                    <div className="reports-table-wrap">
                      <table className="reports-table">
                        <thead>
                          <tr>
                            <th scope="col">ID</th>
                            <th scope="col">Name</th>
                            <th scope="col">Rating</th>
                            <th scope="col">Outcome</th>
                            <th scope="col">Time</th>
                            <th scope="col">Link</th>
                          </tr>
                        </thead>
                        <tbody>
                          {report.problems.map((problem) => (
                            <tr key={problem.problemId}>
                              <td className="reports-td-id">{problem.displayId}</td>
                              <td>{problem.name ?? 'not tracked'}</td>
                              <td>{problem.rating !== null ? problem.rating : 'not tracked'}</td>
                              <td>{formatOutcomeLabel(problem.outcome)}</td>
                              <td className="reports-td-num">
                                {problem.activeTimeMs !== null
                                  ? formatReportDuration(problem.activeTimeMs)
                                  : 'not tracked'}
                              </td>
                              <td>
                                {problem.url && isValidCodeforcesProblemUrl(problem.url) ? (
                                  <button
                                    type="button"
                                    className="reports-link-btn"
                                    onClick={() => void handleOpenProblemUrl(problem.url!)}
                                  >
                                    Open
                                  </button>
                                ) : (
                                  'not tracked'
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>

                <div className="reports-section">
                  <SuggestedCommitMessage
                    selectedDate={selectedDate}
                    onSelectDate={(dateKey) => void handleSelectDate(dateKey)}
                    refreshToken={refreshToken}
                    showDatePicker={false}
                  />
                </div>

                <div className="reports-section reports-reflection">
                  <div className="reports-reflection-head">
                    <label htmlFor="report-reflection-input" className="dashboard-section-label">
                      Reflection
                    </label>
                    <span className="reports-reflection-status" role="status" aria-live="polite">
                      {saveState === 'saving'
                        ? 'Saving...'
                        : isDirty || saveState === 'dirty'
                          ? 'Unsaved changes'
                          : saveState === 'error'
                            ? 'Save failed'
                            : 'Saved'}
                    </span>
                  </div>
                  <textarea
                    id="report-reflection-input"
                    className="reports-reflection-textarea"
                    rows={5}
                    maxLength={MAX_REFLECTION_LENGTH}
                    value={reflectionDraft}
                    onChange={(e) => handleReflectionChange(e.target.value)}
                    onBlur={handleReflectionBlur}
                    placeholder="Write factual notes about what you practiced today..."
                  />
                  {saveError ? (
                    <p className="status-message status-message--error" role="alert">
                      {saveError}
                    </p>
                  ) : null}
                  <div className="reports-reflection-footer">
                    <span className="reports-char-count">
                      {reflectionDraft.length} / {MAX_REFLECTION_LENGTH} characters
                    </span>
                    <button
                      type="button"
                      className="btn btn--primary btn--small"
                      disabled={saveState === 'saving' || !selectedDate || !isDirty}
                      onClick={() =>
                        selectedDate
                          ? void saveReflection(selectedDate, reflectionDraft)
                          : undefined
                      }
                    >
                      {saveState === 'saving' ? 'Saving...' : 'Save'}
                    </button>
                  </div>
                </div>
              </>
            ) : null}
          </section>
        </div>
      )}
    </div>
  )
}
