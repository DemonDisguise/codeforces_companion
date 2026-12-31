import type { AnalyticsCfRankBand } from '../shared/analytics'

/**
 * Single source of truth for all Analytics v2 thresholds and Codeforces rank bands.
 */
export const ANALYTICS_CONFIG = {
  // Rating display & ladder bounds.
  minDisplayRating: 800,
  maxDisplayRating: 3500,
  defaultNextBandStep: 100,

  // Fixed display windows.
  heatmapWeeks: 26,
  practiceMinutesDays: 30,

  // Then vs Now requires non-overlapping first and latest windows.
  thenVsNowWindowDays: 30,
  thenVsNowMinHistoryDays: 60,
  thenVsNowMinSolvesPerWindow: 3,

  // Minimum samples for summary/chart metrics.
  minBandTimeSamples: 3,
  minTrackedOutcomesForSuccessRate: 10,

  // Next Move rule thresholds.
  waitingAttemptedCountThreshold: 5,
  waitingAttemptedAgeDays: 7,
  readyNextBandWindowDays: 30,
  readyNextBandMinOutcomes: 10,
  readyNextBandRecentWindow: 10,
  readyNextBandSolvedThreshold: 8,
  roughPatchWindowDays: 30,
  roughPatchRecentWindow: 8,
  roughPatchMaxSolved: 2,
  weakTagMinAttempts: 5,
  weakTagMaxSolveRate: 0.3,

  // UI list caps.
  maxRematchRecentItems: 5,
  maxStuckItems: 5,
  maxNextMoveSecondaryLines: 2,

  // Milestone thresholds.
  solveMilestones: [1, 10, 25, 50, 100, 250, 500] as const,

  // Heatmap intensity thresholds (count >= threshold maps to level 1..4).
  heatmapThresholds: [1, 2, 4, 6] as const
} as const

/**
 * Codeforces contest rank bands.
 * Maintainers: periodically verify these rating thresholds against https://codeforces.com/blog/entry/68288
 * (or the current Codeforces FAQ / ratings page) in case Codeforces adjusts rank cutoffs.
 */
export const CODEFORCES_RANK_BANDS: readonly AnalyticsCfRankBand[] = [
  { name: 'Newbie', minRating: 0, maxRating: 1199 },
  { name: 'Pupil', minRating: 1200, maxRating: 1399 },
  { name: 'Specialist', minRating: 1400, maxRating: 1599 },
  { name: 'Expert', minRating: 1600, maxRating: 1899 },
  { name: 'Candidate Master', minRating: 1900, maxRating: 2099 },
  { name: 'Master', minRating: 2100, maxRating: 2299 },
  { name: 'International Master', minRating: 2300, maxRating: 2399 },
  { name: 'Grandmaster', minRating: 2400, maxRating: 2599 },
  { name: 'International Grandmaster', minRating: 2600, maxRating: 2999 },
  { name: 'Legendary Grandmaster', minRating: 3000, maxRating: null }
] as const
