import { useState } from 'react'
import type { AnalyticsCfVerdictBucket } from '../../../../shared/analytics'

// Colour-blind-safe muted palette referencing theme tokens + distinct opacity/dash cues.
const SLICE_STYLES = [
  { color: 'var(--accent)', dash: undefined },
  { color: 'var(--text)', dash: undefined },
  { color: 'var(--warn)', dash: '4 2' },
  { color: 'var(--muted)', dash: '2 2' },
  { color: 'var(--text2)', dash: '6 2' },
  { color: 'var(--ok)', dash: '3 3' }
] as const

export interface VerdictDonutChartProps {
  buckets: AnalyticsCfVerdictBucket[]
  totalSubmissions: number
}

export function VerdictDonutChart({
  buckets,
  totalSubmissions
}: VerdictDonutChartProps): React.JSX.Element {
  const [activeIndex, setActiveIndex] = useState<number | null>(null)

  if (totalSubmissions <= 0 || buckets.length === 0) {
    return <p className="dashboard-empty-inline">No submissions synced yet.</p>
  }

  const radius = 52
  const circumference = 2 * Math.PI * radius
  const slices = buckets.slice(0, 6)
  const otherCount = buckets.slice(6).reduce((sum, b) => sum + b.count, 0)
  const displayBuckets =
    otherCount > 0 ? [...slices, { verdict: 'OTHER', label: 'Other', count: otherCount }] : slices

  const arcs = displayBuckets.reduce<
    Array<{
      verdict: string
      label: string
      count: number
      pct: number
      strokeDasharray: string
      strokeDashoffset: number
      style: (typeof SLICE_STYLES)[number]
      endOffset: number
    }>
  >((acc, b, idx) => {
    const fraction = b.count / totalSubmissions
    const length = fraction * circumference
    const startOffset = acc.length > 0 ? acc[acc.length - 1].endOffset : 0
    acc.push({
      ...b,
      pct: Math.round(fraction * 100),
      strokeDasharray: `${length} ${circumference - length}`,
      strokeDashoffset: -startOffset,
      style: SLICE_STYLES[idx % SLICE_STYLES.length],
      endOffset: startOffset + length
    })
    return acc
  }, [])

  const activeArc = activeIndex !== null ? (arcs[activeIndex] ?? null) : null

  return (
    <div className="analytics-donut-layout">
      <div className="analytics-donut-svg-wrap">
        <svg
          width={140}
          height={140}
          viewBox="0 0 140 140"
          role="img"
          aria-label={`Verdict distribution across ${totalSubmissions} submissions: ${arcs
            .map((a) => `${a.label} ${a.count} (${a.pct}%)`)
            .join(', ')}`}
        >
          <g transform="rotate(-90 70 70)">
            {arcs.map((arc, idx) => (
              <circle
                key={arc.verdict}
                cx={70}
                cy={70}
                r={radius}
                fill="none"
                stroke={arc.style.color}
                strokeWidth={activeIndex === idx ? 20 : 16}
                strokeDasharray={arc.strokeDasharray}
                strokeDashoffset={arc.strokeDashoffset}
                opacity={activeIndex === null || activeIndex === idx ? 1 : 0.45}
                className="analytics-focus-dot"
                tabIndex={0}
                role="img"
                aria-label={`${arc.label}: ${arc.count} (${arc.pct}%)`}
                onMouseEnter={() => setActiveIndex(idx)}
                onMouseLeave={() => setActiveIndex(null)}
                onFocus={() => setActiveIndex(idx)}
                onBlur={() => setActiveIndex(null)}
              />
            ))}
          </g>
          <text x={70} y={66} textAnchor="middle" className="analytics-donut-value">
            {activeArc ? activeArc.count : totalSubmissions}
          </text>
          <text x={70} y={82} textAnchor="middle" className="analytics-axis-text">
            {activeArc ? `${activeArc.pct}%` : 'total'}
          </text>
        </svg>
      </div>

      <ul className="analytics-donut-legend">
        {arcs.map((arc, idx) => (
          <li
            key={arc.verdict}
            className={`analytics-donut-legend-item${activeIndex === idx ? ' is-active' : ''}`}
            tabIndex={0}
            onMouseEnter={() => setActiveIndex(idx)}
            onMouseLeave={() => setActiveIndex(null)}
            onFocus={() => setActiveIndex(idx)}
            onBlur={() => setActiveIndex(null)}
          >
            <span
              className="analytics-legend-dot"
              style={{ background: arc.style.color }}
              aria-hidden="true"
            />
            <span className="analytics-donut-label">{arc.label}</span>
            <span className="analytics-donut-count">
              {arc.count} ({arc.pct}%)
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}
