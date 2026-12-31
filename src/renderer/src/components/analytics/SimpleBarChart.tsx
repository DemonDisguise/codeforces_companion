import { useState } from 'react'

export interface BarDatum {
  key: string
  label: string
  value: number
  valueText: string
  tooltipText: string
}

export interface SimpleBarChartProps {
  ariaLabel: string
  summaryText: string
  data: BarDatum[]
  height?: number
  labelEvery?: number
  tableHeaders?: [string, string]
}

export function SimpleBarChart({
  ariaLabel,
  summaryText,
  data,
  height = 140,
  labelEvery = 1,
  tableHeaders = ['Category', 'Value']
}: SimpleBarChartProps): React.JSX.Element {
  const [activeIndex, setActiveIndex] = useState<number | null>(null)
  const maxVal = Math.max(1, ...data.map((d) => d.value))
  const svgWidth = Math.max(240, data.length * 26)
  const topPad = 14
  const bottomPad = 24
  const plotHeight = height - topPad - bottomPad
  const barStep = svgWidth / Math.max(1, data.length)
  const barWidth = Math.max(4, Math.min(28, barStep * 0.66))

  const activeDatum = activeIndex !== null ? (data[activeIndex] ?? null) : null

  return (
    <div className="analytics-chart-wrap">
      <svg
        className="analytics-svg analytics-svg--fluid"
        viewBox={`0 0 ${svgWidth} ${height}`}
        role="img"
        aria-label={ariaLabel}
      >
        <line
          x1={0}
          y1={topPad + plotHeight}
          x2={svgWidth}
          y2={topPad + plotHeight}
          stroke="var(--border)"
          strokeWidth={1}
        />
        {data.map((d, idx) => {
          const barHeight = d.value > 0 ? Math.max(3, (d.value / maxVal) * plotHeight) : 0
          const x = idx * barStep + (barStep - barWidth) / 2
          const y = topPad + plotHeight - barHeight
          const isActive = activeIndex === idx
          return (
            <g
              key={d.key}
              className="analytics-bar-group"
              tabIndex={0}
              role="img"
              aria-label={d.tooltipText}
              onMouseEnter={() => setActiveIndex(idx)}
              onMouseLeave={() => setActiveIndex(null)}
              onFocus={() => setActiveIndex(idx)}
              onBlur={() => setActiveIndex(null)}
            >
              <rect
                x={idx * barStep}
                y={topPad}
                width={barStep}
                height={plotHeight}
                fill="transparent"
              />
              {barHeight > 0 ? (
                <rect
                  x={x}
                  y={y}
                  width={barWidth}
                  height={barHeight}
                  rx={2}
                  fill="var(--accent)"
                  fillOpacity={isActive ? 1 : 0.8}
                  stroke={isActive ? 'var(--text)' : 'none'}
                  strokeWidth={isActive ? 1.5 : 0}
                />
              ) : (
                <rect
                  x={x}
                  y={topPad + plotHeight - 2}
                  width={barWidth}
                  height={2}
                  rx={1}
                  fill="var(--border)"
                />
              )}
              {idx % labelEvery === 0 ? (
                <text
                  x={idx * barStep + barStep / 2}
                  y={height - 6}
                  textAnchor="middle"
                  className="analytics-axis-text"
                >
                  {d.label}
                </text>
              ) : null}
            </g>
          )
        })}
      </svg>

      <div className="analytics-tooltip-line" aria-live="polite">
        {activeDatum ? activeDatum.tooltipText : summaryText}
      </div>

      <details className="analytics-table-disclosure">
        <summary>View data table</summary>
        <table className="analytics-sr-table">
          <thead>
            <tr>
              <th scope="col">{tableHeaders[0]}</th>
              <th scope="col">{tableHeaders[1]}</th>
            </tr>
          </thead>
          <tbody>
            {data.map((d) => (
              <tr key={d.key}>
                <td>{d.label}</td>
                <td>{d.valueText}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </div>
  )
}
