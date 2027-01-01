export const GITIGNORE_MANAGED_ENTRIES = [
  '**/todo/',
  '**/attempted/',
  '**/later/',
  'reports/'
] as const

export type GitignoreManagedEntry = (typeof GITIGNORE_MANAGED_ENTRIES)[number]

/**
 * Builds the canonical Codeforces problemset URL for a problem.
 * Returns null if contestId or idx is missing/invalid.
 */
export function buildCodeforcesProblemUrl(
  contestId: number | null,
  idx: string | null
): string | null {
  if (
    contestId === null ||
    !Number.isInteger(contestId) ||
    contestId <= 0 ||
    typeof idx !== 'string'
  ) {
    return null
  }
  const cleanIdx = idx.trim().toUpperCase()
  if (!/^[A-Z0-9]+$/.test(cleanIdx)) {
    return null
  }
  return `https://codeforces.com/problemset/problem/${contestId}/${cleanIdx}`
}

/**
 * Strictly validates that a URL is an HTTPS Codeforces problem URL.
 */
export function isValidCodeforcesProblemUrl(rawUrl: string): boolean {
  if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0) {
    return false
  }
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'https:') {
      return false
    }
    const host = parsed.hostname.toLowerCase()
    if (host !== 'codeforces.com') {
      return false
    }
    return /^\/problemset\/problem\/\d+\/[A-Za-z0-9]+\/?$/.test(parsed.pathname)
  } catch {
    return false
  }
}

export const MAX_REFLECTION_LENGTH = 10_000
export const MIN_SOLVED_FOR_AVERAGE_TIME = 3

export {
  formatIgnoredFoldersNotice,
  getIgnoredFoldersSignature,
  getValidRatingsList,
  isIgnoredRatingLikeFolder,
  isValidRating,
  MAX_RATING,
  MIN_RATING,
  parseRatingFolder,
  RATING_STEP
} from './ratingFolder'

export {
  KEYBOARD_SHORTCUTS,
  PRACTICE_OUTCOME_SHORTCUT_HINT,
  type KeyboardShortcutEntry
} from './shortcuts'

export type {
  DailyProblemRow,
  DailyReportCounts,
  DailyReportData,
  DailySessionSummary,
  DailySolvedByRatingEntry,
  MoveTargetStatus,
  OverlaySettings,
  OverlayTimerMode,
  OverlayTimerPayload,
  PracticeSessionSnapshot,
  ProblemAttemptHistorySummary,
  ReconcileItem,
  ReconcileMovedItem,
  ReconcileNewFileItem,
  ScannedFile,
  SessionOutcome,
  WorkspaceScanResult
} from '../core'
