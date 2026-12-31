import { useCallback, useEffect, useState } from 'react'
import type { AnalyticsOverview, AnalyticsRange } from '../../../shared/analytics'
import { HeatmapChart } from '../components/analytics/HeatmapChart'
import { RatingHistoryChart } from '../components/analytics/RatingHistoryChart'
import { SimpleBarChart } from '../components/analytics/SimpleBarChart'
import { VerdictDonutChart } from '../components/analytics/VerdictDonutChart'

const RANGE_OPTIONS: ReadonlyArray<{ value: AnalyticsRange; label: string }> = [
  { value: 7, label: '7d' },
  { value: 30, label: '30d' },
  { value: 90, label: '90d' },
  { value: 'all', label: 'All' }
]

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0m'
  const totalMinutes = Math.floor(ms / 60_000)
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  if (hours > 0) return `${hours}h ${minutes}m`
  if (minutes > 0) return `${minutes}m`
  return `${Math.floor(ms / 1000)}s`
}

function formatShortDate(iso: string): string {
  const dt = new Date(iso)
  if (Number.isNaN(dt.getTime())) return iso.slice(0, 10)
  return dt.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
}

function formatDays(days: number): string {
  if (days === 0) return 'same day'
  return `${days} ${days === 1 ? 'day' : 'days'}`
}

export interface AnalyticsPageProps {
  refreshToken: number
}

export function AnalyticsPage({ refreshToken }: AnalyticsPageProps): React.JSX.Element {
  const [range, setRange] = useState<AnalyticsRange>(30)
  const [data, setData] = useState<AnalyticsOverview | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const loadAnalytics = useCallback(async (selectedRange: AnalyticsRange): Promise<void> => {
    setError(null)
    setLoading(true)
    try {
      const next = await window.companion.getAnalyticsOverview(selectedRange)
      setData(next)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load analytics.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    let active = true
    window.companion
      .getAnalyticsOverview(range)
      .then((next) => {
        if (active) {
          setData(next)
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
  }, [range, refreshToken])

  const rangeSwitcher = (
    <div className="analytics-range-switch" role="group" aria-label="Analytics time range">
      {RANGE_OPTIONS.map((opt) => (
        <button
          key={String(opt.value)}
          type="button"
          className={`analytics-range-btn${range === opt.value ? ' is-active' : ''}`}
          aria-pressed={range === opt.value}
          onClick={() => setRange(opt.value)}
        >
          {opt.label}
        </button>
      ))}
    </div>
  )

  if (loading && !data) {
    return (
      <div className="page-container analytics-page">
        <header className="analytics-header">
          <div>
            <h1 className="page-title">Analytics</h1>
            <p className="page-subtitle">Local practice progress and next-step guidance.</p>
          </div>
          {rangeSwitcher}
        </header>
        <section className="empty-panel" aria-live="polite">
          <p className="empty-panel-body">Loading analytics...</p>
        </section>
      </div>
    )
  }

  if (error || !data) {
    return (
      <div className="page-container analytics-page">
        <header className="analytics-header">
          <div>
            <h1 className="page-title">Analytics</h1>
            <p className="page-subtitle">Local practice progress and next-step guidance.</p>
          </div>
          {rangeSwitcher}
        </header>
        <section className="empty-panel" role="alert">
          <h2 className="empty-panel-title">Could not load analytics</h2>
          <p className="empty-panel-body">{error ?? 'Unexpected error loading analytics.'}</p>
          <div className="settings-actions" style={{ marginTop: 12 }}>
            <button
              type="button"
              className="btn btn--primary"
              onClick={() => void loadAnalytics(range)}
            >
              Retry
            </button>
          </div>
        </section>
      </div>
    )
  }

  const rangeLabel = range === 'all' ? 'all time' : `last ${range} days`
  const {
    nextMove,
    trackedSuccessRate,
    consistency,
    rematchesWon,
    thenVsNow,
    ratingBands,
    milestones,
    personalRecords,
    whereToFocus,
    codeforces
  } = data

  const weekdayBars = consistency.weekdayPattern.map((d) => ({
    key: d.label,
    label: d.label,
    value: d.totalCount,
    valueText: `${d.solvedCount} solved / ${d.attemptedCount} attempted`,
    tooltipText: `${d.label}: ${d.solvedCount} solved, ${d.attemptedCount} attempted`
  }))
  const weekdayTotal = consistency.weekdayPattern.reduce((sum, d) => sum + d.totalCount, 0)

  const hourBars = whereToFocus.hourOfDay.map((h) => ({
    key: String(h.hour),
    label: String(h.hour).padStart(2, '0'),
    value: h.count,
    valueText: `${h.count}`,
    tooltipText: `${String(h.hour).padStart(2, '0')}:00 — ${h.count} tracked ${h.count === 1 ? 'outcome' : 'outcomes'}`
  }))
  const hourTotal = whereToFocus.hourOfDay.reduce((sum, h) => sum + h.count, 0)

  const minutesBars = whereToFocus.practiceMinutesLast30d.map((d) => ({
    key: d.localDate,
    label: d.localDate.slice(5),
    value: d.minutes,
    valueText: `${d.minutes}m`,
    tooltipText: `${d.localDate}: ${d.minutes} min`
  }))
  const totalMinutes30d = whereToFocus.practiceMinutesLast30d.reduce((sum, d) => sum + d.minutes, 0)

  const medianBandBars = whereToFocus.medianTimeByBand
    .filter((b) => b.hasEnoughData && b.medianMs !== null)
    .map((b) => ({
      key: String(b.rating),
      label: String(b.rating),
      value: Math.round((b.medianMs ?? 0) / 60_000),
      valueText: `${formatDuration(b.medianMs ?? 0)} (n=${b.sampleCount})`,
      tooltipText: `${b.rating}: median ${formatDuration(b.medianMs ?? 0)} across ${b.sampleCount} solves`
    }))

  return (
    <div className="page-container analytics-page">
      <header className="analytics-header">
        <div>
          <h1 className="page-title">Analytics</h1>
          <p className="page-subtitle">
            Local practice progress and next-step guidance ({data.timeZone}).
          </p>
        </div>
        {rangeSwitcher}
      </header>

      {/* 1. NEXT MOVE */}
      <section className="analytics-card analytics-next-move" aria-labelledby="next-move-heading">
        <h2 id="next-move-heading" className="dashboard-section-label">
          Next move
        </h2>
        <p className="analytics-next-move-primary">{nextMove.primary.text}</p>
        {nextMove.secondary.length > 0 ? (
          <ul className="analytics-next-move-secondary">
            {nextMove.secondary.map((item) => (
              <li key={item.ruleId}>{item.text}</li>
            ))}
          </ul>
        ) : null}
      </section>

      {/* Summary Strip (including fixed tracked-only success rate) */}
      <section className="analytics-stats" aria-label="Practice summary">
        <div className="analytics-stat">
          <strong>{data.totalSolved}</strong>
          <span className="analytics-stat-label">total solved</span>
        </div>
        <div className="analytics-stat">
          <strong>
            {trackedSuccessRate.percent !== null ? `${trackedSuccessRate.percent}%` : '—'}
          </strong>
          <span className="analytics-stat-label">
            {trackedSuccessRate.percent !== null
              ? `tracked success (${trackedSuccessRate.solvedCount}/${trackedSuccessRate.totalTrackedOutcomes}, ${rangeLabel})`
              : `not enough data yet (${trackedSuccessRate.totalTrackedOutcomes}/${trackedSuccessRate.minSampleSize} tracked, ${rangeLabel})`}
          </span>
        </div>
        <div className="analytics-stat">
          <strong>{formatDuration(data.totalTrackedTimeMs)}</strong>
          <span className="analytics-stat-label">total tracked time</span>
        </div>
        <div className="analytics-stat">
          <strong>{data.solvedToday}</strong>
          <span className="analytics-stat-label">
            solved today
            {data.unratedCount > 0 ? ` · ${data.unratedCount} unrated` : ''}
          </span>
        </div>
      </section>

      {/* 2. CONSISTENCY */}
      <section className="analytics-section" aria-labelledby="consistency-heading">
        <h2 id="consistency-heading" className="analytics-section-title">
          Consistency
        </h2>
        <p className="analytics-streak-line">
          {consistency.isStreakBroken ? (
            <strong>
              Best streak: {consistency.bestStreak} {consistency.bestStreak === 1 ? 'day' : 'days'}
            </strong>
          ) : (
            <>
              <strong>
                {consistency.currentStreak} {consistency.currentStreak === 1 ? 'day' : 'days'}
              </strong>{' '}
              current streak · Best streak: {consistency.bestStreak}{' '}
              {consistency.bestStreak === 1 ? 'day' : 'days'}
            </>
          )}
        </p>
        <p className="analytics-muted-note">
          Streak definition: a day with at least one tracked solved or attempted outcome.
        </p>

        <div className="analytics-card">
          <h3 className="dashboard-section-label">Solved heatmap (last 26 weeks)</h3>
          <HeatmapChart
            weeks={consistency.heatmapWeeks}
            cells={consistency.heatmapCells}
            startDate={consistency.heatmapStartDate}
            endDate={consistency.heatmapEndDate}
          />
        </div>

        <div className="analytics-card">
          <h3 className="dashboard-section-label">Weekday pattern ({rangeLabel}, Mon–Sun)</h3>
          {weekdayTotal === 0 ? (
            <p className="dashboard-empty-inline">No tracked outcomes in the {rangeLabel} yet.</p>
          ) : (
            <SimpleBarChart
              ariaLabel={`Weekday pattern for ${rangeLabel}`}
              summaryText={`${weekdayTotal} tracked outcomes in ${rangeLabel}`}
              data={weekdayBars}
              tableHeaders={['Weekday', 'Outcomes']}
            />
          )}
        </div>
      </section>

      {/* 3. REMATCHES WON */}
      <section className="analytics-section" aria-labelledby="rematches-heading">
        <h2 id="rematches-heading" className="analytics-section-title">
          Rematches won
        </h2>
        <div className="analytics-card">
          {rematchesWon.totalCount === 0 ? (
            <p className="dashboard-empty-inline">
              No problems have moved from attempted to solved yet.
            </p>
          ) : (
            <>
              <p className="analytics-summary-line">
                <strong>{rematchesWon.totalCount}</strong>{' '}
                {rematchesWon.totalCount === 1 ? 'rematch' : 'rematches'} won ·{' '}
                {rematchesWon.medianDays !== null
                  ? `median ${formatDays(rematchesWon.medianDays)} (${rematchesWon.realAttemptCount} with real attempt time)`
                  : 'median days unknown (imported attempts excluded)'}
              </p>
              <ul className="analytics-list">
                {rematchesWon.recent.map((item) => (
                  <li key={`${item.problemId}-${item.solvedAt}`} className="analytics-list-row">
                    <span>
                      <strong>{item.key}</strong>
                      {item.name ? ` — ${item.name}` : ''}
                    </span>
                    <span className="analytics-muted-note">
                      {item.daysToSolve !== null ? formatDays(item.daysToSolve) : 'days unknown'}
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      </section>

      {/* 4. THEN VS NOW */}
      <section className="analytics-section" aria-labelledby="then-vs-now-heading">
        <h2 id="then-vs-now-heading" className="analytics-section-title">
          Then vs Now
        </h2>
        <div className="analytics-card">
          {!thenVsNow.hasEnoughHistory ? (
            <p className="dashboard-empty-inline">
              Not enough history yet ({thenVsNow.trackedHistoryDays} of{' '}
              {thenVsNow.requiredHistoryDays} days tracked). Comparing non-overlapping 30-day
              windows avoids misleading overlap.
            </p>
          ) : thenVsNow.rows.length === 0 ? (
            <p className="dashboard-empty-inline">
              Not enough data yet. Needs at least {thenVsNow.minSolvesPerWindow} timed solves in
              both the first and latest 30 days.
            </p>
          ) : (
            <table className="analytics-sr-table">
              <thead>
                <tr>
                  <th scope="col">Band</th>
                  <th scope="col">First 30d</th>
                  <th scope="col">Latest 30d</th>
                </tr>
              </thead>
              <tbody>
                {thenVsNow.rows.map((row) => (
                  <tr key={row.rating}>
                    <td>{row.rating}</td>
                    <td>
                      {row.hasEnoughData && row.firstWindowMedianMs !== null
                        ? `${formatDuration(row.firstWindowMedianMs)} (n=${row.firstWindowCount})`
                        : `not enough data yet (n=${row.firstWindowCount})`}
                    </td>
                    <td>
                      {row.hasEnoughData && row.latestWindowMedianMs !== null
                        ? `${formatDuration(row.latestWindowMedianMs)} (n=${row.latestWindowCount})`
                        : `not enough data yet (n=${row.latestWindowCount})`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>

      {/* 5. RATING BANDS */}
      <section className="analytics-section" aria-labelledby="rating-bands-heading">
        <h2 id="rating-bands-heading" className="analytics-section-title">
          Rating bands
        </h2>
        <div className="analytics-card">
          {ratingBands.length === 0 ? (
            <p className="dashboard-empty-inline">
              No rating folders found yet.
              {data.unratedCount > 0 ? ` (${data.unratedCount} unrated problems excluded.)` : ''}
            </p>
          ) : (
            <>
              <div className="analytics-band-list">
                {ratingBands.map((band) => (
                  <div key={band.rating} className="analytics-band-row">
                    <span className="analytics-band-label">{band.rating}</span>
                    <div
                      className="analytics-progress-track"
                      role="progressbar"
                      aria-valuenow={band.solved}
                      aria-valuemin={0}
                      aria-valuemax={band.total}
                      aria-label={`${band.rating}: ${band.solved} of ${band.total} solved`}
                    >
                      <div
                        className="analytics-progress-fill"
                        style={{ width: `${band.percent}%` }}
                      />
                    </div>
                    <span className="analytics-band-count">
                      {band.solved} / {band.total} ({band.percent}%)
                    </span>
                  </div>
                ))}
              </div>
              {data.unratedCount > 0 ? (
                <p className="analytics-muted-note" style={{ marginTop: 10 }}>
                  {data.unratedCount} unrated{' '}
                  {data.unratedCount === 1 ? 'problem is' : 'problems are'} excluded from rating
                  charts and band rules.
                </p>
              ) : null}
            </>
          )}
        </div>
      </section>

      {/* 6. MILESTONES & 7. PERSONAL RECORDS */}
      <div className="analytics-grid-2">
        <section className="analytics-section" aria-labelledby="milestones-heading">
          <h2 id="milestones-heading" className="analytics-section-title">
            Milestones
          </h2>
          <div className="analytics-card">
            {milestones.length === 0 ? (
              <p className="dashboard-empty-inline">
                Solve your first problem to start your milestone timeline.
              </p>
            ) : (
              <ul className="analytics-timeline">
                {milestones.map((m) => (
                  <li key={m.id} className="analytics-timeline-item">
                    <span className="analytics-timeline-date">{formatShortDate(m.at)}</span>
                    <span className="analytics-timeline-text">
                      <strong>{m.label}</strong> · {m.detail}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>

        <section className="analytics-section" aria-labelledby="records-heading">
          <h2 id="records-heading" className="analytics-section-title">
            Personal records
          </h2>
          <div className="analytics-card analytics-records-grid">
            <div>
              <span className="analytics-stat-label">Fastest solve</span>
              <strong className="analytics-record-value">
                {personalRecords.fastestSolve
                  ? `${formatDuration(personalRecords.fastestSolve.activeTimeMs)} (${personalRecords.fastestSolve.key})`
                  : '—'}
              </strong>
            </div>
            <div>
              <span className="analytics-stat-label">Longest session</span>
              <strong className="analytics-record-value">
                {personalRecords.longestSession
                  ? formatDuration(personalRecords.longestSession.activeTimeMs)
                  : '—'}
              </strong>
            </div>
            <div>
              <span className="analytics-stat-label">Most solved in a day</span>
              <strong className="analytics-record-value">
                {personalRecords.mostSolvedInDay
                  ? `${personalRecords.mostSolvedInDay.count} (${personalRecords.mostSolvedInDay.localDate})`
                  : '—'}
              </strong>
            </div>
            <div>
              <span className="analytics-stat-label">Best streak</span>
              <strong className="analytics-record-value">
                {personalRecords.bestStreak} {personalRecords.bestStreak === 1 ? 'day' : 'days'}
              </strong>
            </div>
          </div>
        </section>
      </div>

      {/* 8. WHERE TO FOCUS */}
      <section className="analytics-section" aria-labelledby="focus-heading">
        <h2 id="focus-heading" className="analytics-section-title">
          Where to focus
        </h2>

        <div className="analytics-grid-2">
          <div className="analytics-card">
            <h3 className="dashboard-section-label">Attempted age</h3>
            <div className="analytics-bucket-row">
              {whereToFocus.ageBuckets.map((b) => (
                <div key={b.label} className="analytics-bucket-cell">
                  <strong>{b.count}</strong>
                  <span className="analytics-stat-label">{b.label}</span>
                </div>
              ))}
            </div>
          </div>

          <div className="analytics-card">
            <h3 className="dashboard-section-label">Stuck list (top 5 unsolved by time)</h3>
            {whereToFocus.stuckList.length === 0 ? (
              <p className="dashboard-empty-inline">No timed unsolved problems yet.</p>
            ) : (
              <ul className="analytics-list">
                {whereToFocus.stuckList.map((item) => (
                  <li key={item.problemId} className="analytics-list-row">
                    <span>
                      <strong>{item.key}</strong>
                      {item.name ? ` — ${item.name}` : ''}
                    </span>
                    <span className="analytics-muted-note">
                      {formatDuration(item.activeTimeMs)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        <div className="analytics-grid-2">
          <div className="analytics-card">
            <h3 className="dashboard-section-label">
              Median solve time by band ({rangeLabel}, min 3 solves)
            </h3>
            {medianBandBars.length === 0 ? (
              <p className="dashboard-empty-inline">Not enough timed solves in this range yet.</p>
            ) : (
              <SimpleBarChart
                ariaLabel={`Median solve time by band for ${rangeLabel}`}
                summaryText="Hover or focus a bar to see exact median time"
                data={medianBandBars}
                tableHeaders={['Band', 'Median time']}
              />
            )}
          </div>

          <div className="analytics-card">
            <h3 className="dashboard-section-label">Tags ({rangeLabel}, tracked outcomes)</h3>
            {!whereToFocus.hasCachedTags ? (
              <p className="dashboard-empty-inline">
                No cached tags yet. Sync the Codeforces problem catalogue in Settings to see tag
                analytics.
              </p>
            ) : whereToFocus.tagStats.length === 0 ? (
              <p className="dashboard-empty-inline">
                No tracked outcomes with tags in the {rangeLabel}.
              </p>
            ) : (
              <>
                {whereToFocus.weakTags.length > 0 ? (
                  <p className="analytics-muted-note" style={{ marginBottom: 8 }}>
                    Weak tags:{' '}
                    {whereToFocus.weakTags
                      .map((t) => `${t.tag} (${t.solved}/${t.tried})`)
                      .join(', ')}
                  </p>
                ) : null}
                <table className="analytics-sr-table">
                  <thead>
                    <tr>
                      <th scope="col">Tag</th>
                      <th scope="col">Solved / Tried</th>
                      <th scope="col">Rate</th>
                    </tr>
                  </thead>
                  <tbody>
                    {whereToFocus.tagStats.slice(0, 10).map((t) => (
                      <tr key={t.tag}>
                        <td>{t.tag}</td>
                        <td>
                          {t.solved} / {t.tried}
                        </td>
                        <td>{Math.round(t.solveRate * 100)}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}
          </div>
        </div>

        <div className="analytics-grid-2">
          <div className="analytics-card">
            <h3 className="dashboard-section-label">Hour of day ({rangeLabel}, local time)</h3>
            {hourTotal === 0 ? (
              <p className="dashboard-empty-inline">No tracked outcomes in the {rangeLabel} yet.</p>
            ) : (
              <SimpleBarChart
                ariaLabel={`Outcomes by hour of day for ${rangeLabel}`}
                summaryText={`${hourTotal} tracked outcomes across local hours`}
                data={hourBars}
                labelEvery={4}
                tableHeaders={['Hour', 'Outcomes']}
              />
            )}
          </div>

          <div className="analytics-card">
            <h3 className="dashboard-section-label">Practice minutes (last 30 days)</h3>
            {totalMinutes30d === 0 ? (
              <p className="dashboard-empty-inline">No tracked session time in the last 30 days.</p>
            ) : (
              <SimpleBarChart
                ariaLabel="Practice minutes per day for the last 30 days"
                summaryText={`${totalMinutes30d} total minutes in the last 30 days`}
                data={minutesBars}
                labelEvery={6}
                tableHeaders={['Date', 'Minutes']}
              />
            )}
          </div>
        </div>
      </section>

      {/* 9. CODEFORCES */}
      <section className="analytics-section" aria-labelledby="cf-section-heading">
        <h2 id="cf-section-heading" className="analytics-section-title">
          Codeforces
        </h2>
        {!codeforces.linked ? (
          <div className="analytics-card">
            <p className="dashboard-empty-inline">
              No Codeforces handle linked. Linking a handle in Settings adds your contest rating
              history with rank bands and a submission verdict breakdown.
            </p>
          </div>
        ) : (
          <div className="analytics-card">
            <div className="analytics-cf-header">
              <span>
                Handle <strong>{codeforces.handle}</strong>
                {codeforces.currentRating !== null ? (
                  <>
                    {' '}
                    · Contest rating <strong>{codeforces.currentRating}</strong> (
                    {codeforces.currentRank})
                  </>
                ) : null}
              </span>
              {codeforces.nextRank !== null && codeforces.distanceToNextRank !== null ? (
                <span className="analytics-muted-note">
                  {codeforces.distanceToNextRank} points to {codeforces.nextRank}
                </span>
              ) : null}
            </div>

            <div className="analytics-grid-2" style={{ marginTop: 12 }}>
              <div>
                <h3 className="dashboard-section-label">Rating history (separate from practice)</h3>
                <RatingHistoryChart
                  points={codeforces.ratingHistory}
                  rankBands={codeforces.rankBands}
                />
              </div>
              <div>
                <h3 className="dashboard-section-label">Submission verdicts</h3>
                <VerdictDonutChart
                  buckets={codeforces.verdictBuckets}
                  totalSubmissions={codeforces.totalSubmissions}
                />
              </div>
            </div>
          </div>
        )}
      </section>
    </div>
  )
}
