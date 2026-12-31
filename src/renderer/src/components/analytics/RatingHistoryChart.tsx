import { useState } from 'react'
import type { AnalyticsCfRankBand, AnalyticsCfRatingPoint } from '../../../../shared/analytics'

export interface RatingHistoryChartProps {
  points: AnalyticsCfRatingPoint[]
  rankBands: AnalyticsCfRankBand[]
}

const SVG_WIDTH = 620
const SVG_HEIGHT = 210
const PAD_LEFT = 44
const PAD_RIGHT = 132
const PAD_TOP = 14
const PAD_BOTTOM = 26

function formatShortDate(unixSeconds: number): string {
  const dt = new Date(unixSeconds * 1000)
  return dt.toLocaleDateString(undefined, { month: 'short', year: 'numeric' })
}

export function RatingHistoryChart({
  points,
  rankBands
}: RatingHistoryChartProps): React.JSX.Element {
  const [activeIndex, setActiveIndex] = useState<number | null>(null)

  if (points.length === 0) {
    return <p className="dashboard-empty-inline">No rated contests yet.</p>
  }

  const ratings = points.map((p) => p.newRating)
  const rawMin = Math.min(...ratings)
  const rawMax = Math.max(...ratings)
  const minY = Math.max(0, Math.floor((rawMin - 150) / 100) * 100)
  const maxY = Math.ceil((rawMax + 150) / 100) * 100
  const spanY = Math.max(200, maxY - minY)

  const plotWidth = SVG_WIDTH - PAD_LEFT - PAD_RIGHT
  const plotHeight = SVG_HEIGHT - PAD_TOP - PAD_BOTTOM

  const xForIndex = (idx: number): number => {
    if (points.length === 1) return PAD_LEFT + plotWidth / 2
    return PAD_LEFT + (idx / (points.length - 1)) * plotWidth
  }
  const yForRating = (r: number): number => PAD_TOP + plotHeight - ((r - minY) / spanY) * plotHeight

  const polylinePoints = points
    .map((p, idx) => `${xForIndex(idx).toFixed(1)},${yForRating(p.newRating).toFixed(1)}`)
    .join(' ')

  const visibleBands = rankBands.filter((b) => {
    const upper = b.maxRating ?? maxY
    return upper >= minY && b.minRating <= maxY
  })

  const activePoint = activeIndex !== null ? (points[activeIndex] ?? null) : null

  return (
    <div className="analytics-chart-wrap">
      <svg
        className="analytics-svg analytics-svg--fluid"
        viewBox={`0 0 ${SVG_WIDTH} ${SVG_HEIGHT}`}
        role="img"
        aria-label={`Codeforces rating history across ${points.length} rated contests, latest rating ${points[points.length - 1].newRating}.`}
      >
        {visibleBands.map((band, idx) => {
          const bandLow = Math.max(minY, band.minRating)
          const bandHigh = Math.min(maxY, band.maxRating ?? maxY)
          const yTop = yForRating(bandHigh)
          const yBot = yForRating(bandLow)
          const h = Math.max(0, yBot - yTop)
          return (
            <g key={band.name}>
              <rect
                x={PAD_LEFT}
                y={yTop}
                width={plotWidth}
                height={h}
                fill={idx % 2 === 0 ? 'var(--ghost)' : 'transparent'}
              />
              {band.minRating >= minY ? (
                <line
                  x1={PAD_LEFT}
                  y1={yBot}
                  x2={PAD_LEFT + plotWidth}
                  y2={yBot}
                  stroke="var(--border)"
                  strokeDasharray="3 3"
                  strokeWidth={1}
                />
              ) : null}
              {h >= 16 ? (
                <text
                  x={PAD_LEFT + plotWidth + 8}
                  y={yTop + h / 2 + 3}
                  className="analytics-axis-text"
                >
                  {band.name}
                </text>
              ) : null}
            </g>
          )
        })}

        <text x={PAD_LEFT - 6} y={PAD_TOP + 6} textAnchor="end" className="analytics-axis-text">
          {maxY}
        </text>
        <text
          x={PAD_LEFT - 6}
          y={PAD_TOP + plotHeight}
          textAnchor="end"
          className="analytics-axis-text"
        >
          {minY}
        </text>

        {points.length > 1 ? (
          <polyline
            fill="none"
            stroke="var(--accent)"
            strokeWidth={2}
            strokeLinejoin="round"
            strokeLinecap="round"
            points={polylinePoints}
          />
        ) : null}

        {points.map((p, idx) => {
          const cx = xForIndex(idx)
          const cy = yForRating(p.newRating)
          const delta = p.newRating - p.oldRating
          const deltaText = delta >= 0 ? `+${delta}` : String(delta)
          const label = `${p.contestName}: ${p.newRating} (${deltaText}, rank ${p.rank})`
          const isActive = activeIndex === idx
          return (
            <circle
              key={p.contestId}
              cx={cx}
              cy={cy}
              r={isActive ? 5.5 : 3.5}
              fill="var(--surface)"
              stroke="var(--accent)"
              strokeWidth={isActive ? 2.5 : 2}
              className="analytics-focus-dot"
              tabIndex={0}
              role="img"
              aria-label={label}
              onMouseEnter={() => setActiveIndex(idx)}
              onMouseLeave={() => setActiveIndex(null)}
              onFocus={() => setActiveIndex(idx)}
              onBlur={() => setActiveIndex(null)}
            />
          )
        })}

        <text x={PAD_LEFT} y={SVG_HEIGHT - 6} className="analytics-axis-text">
          {formatShortDate(points[0].ratingUpdateTime)}
        </text>
        {points.length > 1 ? (
          <text
            x={PAD_LEFT + plotWidth}
            y={SVG_HEIGHT - 6}
            textAnchor="end"
            className="analytics-axis-text"
          >
            {formatShortDate(points[points.length - 1].ratingUpdateTime)}
          </text>
        ) : null}
      </svg>

      <div className="analytics-tooltip-line" aria-live="polite">
        {activePoint
          ? `${activePoint.contestName} — ${activePoint.newRating} (${activePoint.newRating - activePoint.oldRating >= 0 ? '+' : ''}${activePoint.newRating - activePoint.oldRating}), rank ${activePoint.rank}`
          : `${points.length} rated ${points.length === 1 ? 'contest' : 'contests'} shown`}
      </div>

      <details className="analytics-table-disclosure">
        <summary>View rating history table</summary>
        <table className="analytics-sr-table">
          <thead>
            <tr>
              <th scope="col">Contest</th>
              <th scope="col">Rank</th>
              <th scope="col">Rating</th>
              <th scope="col">Change</th>
            </tr>
          </thead>
          <tbody>
            {[...points].reverse().map((p) => {
              const delta = p.newRating - p.oldRating
              return (
                <tr key={p.contestId}>
                  <td>{p.contestName}</td>
                  <td>{p.rank}</td>
                  <td>{p.newRating}</td>
                  <td>{delta >= 0 ? `+${delta}` : delta}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </details>
    </div>
  )
}
