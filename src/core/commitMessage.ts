import { isValidLocalDateKey, type DailyReportData } from './reports'

export const MAX_COMMIT_MESSAGE_SOLVED_LIST = 8

/**
 * Builds a suggested Git commit message for one local date from the same
 * `DailyReportData` produced by `aggregateDailyReport`.
 *
 * Pure and deterministic: reads no clock. Returns `null` when there are no
 * solved or attempted outcomes on that date (skipped, later, and pending
 * outcomes are not counted).
 */
export function formatSuggestedCommitMessage(
  localDate: string,
  report: DailyReportData
): string | null {
  if (!isValidLocalDateKey(localDate)) {
    throw new Error(`Invalid local date key: "${localDate}"`)
  }
  if (report.localDate !== localDate) {
    return null
  }

  const solvedCount = report.counts.solved
  const attemptedCount = report.counts.attempted

  if (solvedCount <= 0 && attemptedCount <= 0) {
    return null
  }

  const parts: string[] = []

  if (solvedCount > 0) {
    const orderedKeys: string[] = []
    const seen = new Set<number>()
    for (const ref of report.solvedProblems) {
      if (seen.has(ref.problemId)) continue
      seen.add(ref.problemId)
      orderedKeys.push(ref.displayId)
    }

    if (orderedKeys.length > 0) {
      const visible = orderedKeys.slice(0, MAX_COMMIT_MESSAGE_SOLVED_LIST)
      const remaining = orderedKeys.length - visible.length
      const inside =
        remaining > 0 ? `${visible.join(', ')}, +${remaining} more` : visible.join(', ')
      parts.push(`solved ${solvedCount} (${inside})`)
    } else {
      parts.push(`solved ${solvedCount}`)
    }
  }

  if (attemptedCount > 0) {
    parts.push(`attempted ${attemptedCount}`)
  }

  return `Practice ${localDate}: ${parts.join(', ')}`
}
