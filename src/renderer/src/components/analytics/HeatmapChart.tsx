import { useMemo, useState } from 'react'
import type { AnalyticsHeatmapCell } from '../../../../shared/analytics'

const MONTH_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec'
]
const WEEKDAY_AXIS = [
  { index: 0, label: 'Mon' },
  { index: 2, label: 'Wed' },
  { index: 4, label: 'Fri' }
] as const

const CELL = 12
const GAP = 3
const STEP = CELL + GAP
const LEFT_PAD = 30
const TOP_PAD = 20

function getCellFillOpacity(level: 0 | 1 | 2 | 3 | 4): number {
  switch (level) {
    case 0:
      return 0
    case 1:
      return 0.28
    case 2:
      return 0.5
    case 3:
      return 0.75
    case 4:
      return 1
  }
}

export interface HeatmapChartProps {
  weeks: number
  cells: AnalyticsHeatmapCell[]
  startDate: string
  endDate: string
}

export function HeatmapChart({
  weeks,
  cells,
  startDate,
  endDate
}: HeatmapChartProps): React.JSX.Element {
  const [activeCell, setActiveCell] = useState<AnalyticsHeatmapCell | null>(null)

  const monthLabels = useMemo(() => {
    const labels: Array<{ weekIndex: number; label: string }> = []
    let lastMonth = -1
    for (let w = 0; w < weeks; w++) {
      const monday = cells.find((c) => c.weekIndex === w && c.dayOfWeek === 0)
      if (!monday) continue
      const m = Number.parseInt(monday.localDate.slice(5, 7), 10) - 1
      if (m !== lastMonth && m >= 0 && m < 12) {
        labels.push({ weekIndex: w, label: MONTH_NAMES[m] })
        lastMonth = m
      }
    }
    return labels
  }, [cells, weeks])

  const totalSolvedInWindow = useMemo(() => cells.reduce((sum, c) => sum + c.count, 0), [cells])
  const activeDaysInWindow = useMemo(() => cells.filter((c) => c.count > 0).length, [cells])

  const svgWidth = LEFT_PAD + weeks * STEP + 4
  const svgHeight = TOP_PAD + 7 * STEP + 4

  return (
    <div className="analytics-chart-wrap">
      <div className="analytics-heatmap-scroll">
        <svg
          className="analytics-svg"
          width={svgWidth}
          height={svgHeight}
          viewBox={`0 0 ${svgWidth} ${svgHeight}`}
          role="img"
          aria-label={`Practice heatmap from ${startDate} to ${endDate}. ${totalSolvedInWindow} solves across ${activeDaysInWindow} active days.`}
        >
          {monthLabels.map((m) => (
            <text
              key={`${m.weekIndex}-${m.label}`}
              x={LEFT_PAD + m.weekIndex * STEP}
              y={12}
              className="analytics-axis-text"
            >
              {m.label}
            </text>
          ))}
          {WEEKDAY_AXIS.map((d) => (
            <text
              key={d.label}
              x={0}
              y={TOP_PAD + d.index * STEP + CELL - 2}
              className="analytics-axis-text"
            >
              {d.label}
            </text>
          ))}
          {cells.map((cell) => {
            const x = LEFT_PAD + cell.weekIndex * STEP
            const y = TOP_PAD + cell.dayOfWeek * STEP
            const fillOpacity = getCellFillOpacity(cell.level)
            const isSelected = activeCell?.localDate === cell.localDate
            const label = `${cell.localDate}: ${cell.count} ${cell.count === 1 ? 'solve' : 'solves'}`
            return (
              <rect
                key={cell.localDate}
                x={x}
                y={y}
                width={CELL}
                height={CELL}
                rx={2.5}
                className={`analytics-heatmap-cell${isSelected ? ' is-active' : ''}`}
                fill={cell.level === 0 ? 'var(--ghost)' : 'var(--accent)'}
                fillOpacity={cell.level === 0 ? 1 : fillOpacity}
                stroke={isSelected ? 'var(--text)' : 'var(--border)'}
                strokeWidth={isSelected ? 1.5 : 0.75}
                tabIndex={0}
                role="img"
                aria-label={label}
                onMouseEnter={() => setActiveCell(cell)}
                onMouseLeave={() => setActiveCell(null)}
                onFocus={() => setActiveCell(cell)}
                onBlur={() => setActiveCell(null)}
              />
            )
          })}
        </svg>
      </div>

      <div className="analytics-heatmap-footer">
        <div className="analytics-tooltip-line" aria-live="polite">
          {activeCell
            ? `${activeCell.localDate} — ${activeCell.count} ${activeCell.count === 1 ? 'solve' : 'solves'}`
            : `${totalSolvedInWindow} ${totalSolvedInWindow === 1 ? 'solve' : 'solves'} across ${activeDaysInWindow} ${activeDaysInWindow === 1 ? 'day' : 'days'} (last ${weeks} weeks, weeks start Monday)`}
        </div>
        <div className="analytics-legend" aria-hidden="true">
          <span>Less</span>
          {([0, 1, 2, 3, 4] as const).map((level) => (
            <span
              key={level}
              className="analytics-legend-swatch"
              style={{
                background: level === 0 ? 'var(--ghost)' : 'var(--accent)',
                opacity: level === 0 ? 1 : getCellFillOpacity(level)
              }}
            />
          ))}
          <span>More</span>
        </div>
      </div>
    </div>
  )
}
