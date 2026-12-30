import { useCallback, useEffect, useState } from 'react'
import type { AnalyticsSummaryPayload } from '../../../shared/ipc'

function formatTotalTrackedTime(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) {
    return '0m'
  }
  const totalMinutes = Math.floor(ms / 60_000)
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  if (hours > 0) {
    return `${hours}h ${minutes}m`
  }
  if (minutes > 0) {
    return `${minutes}m`
  }
  const seconds = Math.floor(ms / 1000)
  return `${seconds}s`
}

export interface AnalyticsPageProps {
  refreshToken: number
}

export function AnalyticsPage({ refreshToken }: AnalyticsPageProps): React.JSX.Element {
  const [summary, setSummary] = useState<AnalyticsSummaryPayload | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const loadAnalytics = useCallback(async (): Promise<void> => {
    setError(null)
    setLoading(true)
    try {
      const next = await window.companion.getAnalyticsSummary()
      setSummary(next)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load analytics.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    let active = true
    window.companion
      .getAnalyticsSummary()
      .then((next) => {
        if (active) {
          setSummary(next)
          setError(null)
        }
      })
      .catch((err) => {
        if (active) {
          setError(err instanceof Error ? err.message : 'Could not load analytics.')
        }
      })
      .finally(() => {
        if (active) {
          setLoading(false)
        }
      })
    return () => {
      active = false
    }
  }, [refreshToken])

  if (loading) {
    return (
      <div className="page-container">
        <header className="page-header">
          <h1 className="page-title">Analytics</h1>
          <p className="page-subtitle">Minimal local practice summary.</p>
        </header>
        <section className="empty-panel" aria-live="polite">
          <p className="empty-panel-body">Loading analytics...</p>
        </section>
      </div>
    )
  }

  if (error || !summary) {
    return (
      <div className="page-container">
        <header className="page-header">
          <h1 className="page-title">Analytics</h1>
          <p className="page-subtitle">Minimal local practice summary.</p>
        </header>
        <section className="empty-panel" role="alert">
          <h2 className="empty-panel-title">Could not load analytics</h2>
          <p className="empty-panel-body">{error ?? 'Unexpected error loading analytics.'}</p>
          <div className="settings-actions" style={{ marginTop: 12 }}>
            <button type="button" className="btn btn--primary" onClick={() => void loadAnalytics()}>
              Retry
            </button>
          </div>
        </section>
      </div>
    )
  }

  if (!summary.hasAnyData) {
    return (
      <div className="page-container analytics-page">
        <header className="page-header">
          <h1 className="page-title">Analytics</h1>
          <p className="page-subtitle">Minimal local practice summary.</p>
        </header>

        <section className="empty-panel">
          <h2 className="empty-panel-title">No practice data yet</h2>
          <p className="empty-panel-body">
            Once you import, solve, or track practice sessions, your totals, streak, and solved by
            rating chart will appear here.
          </p>
        </section>

        {summary.cfHandle ? (
          <section className="analytics-contest-note" aria-label="Codeforces contest rating">
            <span className="dashboard-section-label">
              Codeforces contest rating, separate from problem ratings
            </span>
            <p className="reports-text-line">
              {summary.cfHandle}:{' '}
              <strong>
                {summary.cfContestRating !== null ? summary.cfContestRating : 'not synced yet'}
              </strong>
            </p>
          </section>
        ) : null}
      </div>
    )
  }

  const maxBucketCount = Math.max(1, ...summary.solvedByRating.map((bucket) => bucket.count))

  return (
    <div className="page-container analytics-page">
      <header className="page-header">
        <h1 className="page-title">Analytics</h1>
        <p className="page-subtitle">Minimal local practice summary.</p>
      </header>

      <section className="analytics-stats" aria-label="Practice totals">
        <div className="analytics-stat">
          <strong>{summary.totalSolved}</strong>
          <span className="analytics-stat-label">total solved</span>
        </div>
        <div className="analytics-stat">
          <strong>
            {summary.solvedOfAttemptedPercent !== null
              ? `${summary.solvedOfAttemptedPercent}%`
              : '—'}
          </strong>
          <span className="analytics-stat-label">
            {summary.solvedOfAttemptedPercent !== null
              ? `solved of attempted (${summary.totalAttemptedProblems} attempted)`
              : `shown after ${summary.minAttemptedForPercentage} attempted (${summary.totalAttemptedProblems} so far)`}
          </span>
        </div>
        <div className="analytics-stat">
          <strong>{formatTotalTrackedTime(summary.totalTrackedTimeMs)}</strong>
          <span className="analytics-stat-label">total tracked time</span>
        </div>
        <div className="analytics-stat">
          <strong>
            {summary.currentStreak} {summary.currentStreak === 1 ? 'day' : 'days'}
          </strong>
          <span className="analytics-stat-label">
            current streak · longest {summary.longestStreak}{' '}
            {summary.longestStreak === 1 ? 'day' : 'days'}
          </span>
        </div>
      </section>

      <p className="analytics-streak-def">
        Streak definition: a day with at least one solved or attempted outcome.
      </p>

      <section className="analytics-chart-section" aria-labelledby="analytics-rating-chart-heading">
        <h2 id="analytics-rating-chart-heading" className="dashboard-section-label">
          Solved by rating (folder rating, falling back to catalogue rating)
        </h2>

        {summary.solvedByRating.length === 0 ? (
          <div className="dashboard-empty-inline">
            No solved problems yet. Solved problems will be grouped by rating here.
          </div>
        ) : (
          <>
            <div
              className="analytics-bar-chart"
              role="img"
              aria-label={`Bar chart of solved problems by rating: ${summary.solvedByRating
                .map((b) => `${b.rating !== null ? b.rating : 'Unrated'} ${b.count}`)
                .join(', ')}`}
            >
              {summary.solvedByRating.map((bucket) => {
                const label = bucket.rating !== null ? String(bucket.rating) : 'Unrated'
                const heightPct = Math.round((bucket.count / maxBucketCount) * 100)
                return (
                  <div key={label} className="analytics-bar-col">
                    <span className="analytics-bar-value">{bucket.count}</span>
                    <div className="analytics-bar-track">
                      <div className="analytics-bar-fill" style={{ height: `${heightPct}%` }} />
                    </div>
                    <span className="analytics-bar-label">{label}</span>
                  </div>
                )
              })}
            </div>

            <table className="analytics-sr-table" aria-label="Solved by rating data table">
              <thead>
                <tr>
                  <th scope="col">Problem rating</th>
                  <th scope="col">Solved count</th>
                </tr>
              </thead>
              <tbody>
                {summary.solvedByRating.map((bucket) => {
                  const label = bucket.rating !== null ? String(bucket.rating) : 'Unrated'
                  return (
                    <tr key={label}>
                      <td>{label}</td>
                      <td>{bucket.count}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </>
        )}
      </section>

      {summary.cfHandle ? (
        <section className="analytics-contest-note" aria-label="Codeforces contest rating">
          <h2 className="dashboard-section-label">
            Codeforces contest rating, separate from problem ratings
          </h2>
          <p className="reports-text-line">
            Handle <strong>{summary.cfHandle}</strong>:{' '}
            {summary.cfContestRating !== null ? (
              <strong>{summary.cfContestRating}</strong>
            ) : (
              'not synced yet'
            )}
          </p>
        </section>
      ) : null}
    </div>
  )
}
