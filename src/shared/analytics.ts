export type AnalyticsRange = 7 | 30 | 90 | 'all'

export const ANALYTICS_RANGES: readonly AnalyticsRange[] = [7, 30, 90, 'all']

export type NextMoveRuleId =
  | 'paused_session'
  | 'waiting_problems'
  | 'ready_next_band'
  | 'rough_patch'
  | 'weak_tag'
  | 'nothing_today'
  | 'new_user'

export interface NextMoveMessage {
  ruleId: NextMoveRuleId
  text: string
  tone: 'neutral' | 'action' | 'positive'
}

export interface AnalyticsNextMove {
  primary: NextMoveMessage
  secondary: NextMoveMessage[]
}

export interface AnalyticsTrackedSuccessRate {
  solvedCount: number
  attemptedCount: number
  totalTrackedOutcomes: number
  /** Percentage 0-100, or null when totalTrackedOutcomes < minSampleSize. */
  percent: number | null
  minSampleSize: number
}

export interface AnalyticsHeatmapCell {
  /** Local date key YYYY-MM-DD in the workspace/system time zone. */
  localDate: string
  count: number
  level: 0 | 1 | 2 | 3 | 4
  /** Day of week 0 = Monday ... 6 = Sunday. */
  dayOfWeek: number
  /** Week column index 0 .. weeks-1 (Monday-based weeks). */
  weekIndex: number
}

export interface AnalyticsWeekdayBucket {
  /** 0 = Monday ... 6 = Sunday. */
  dayIndex: number
  label: string
  solvedCount: number
  attemptedCount: number
  totalCount: number
}

export interface AnalyticsConsistency {
  heatmapWeeks: number
  heatmapStartDate: string
  heatmapEndDate: string
  heatmapCells: AnalyticsHeatmapCell[]
  currentStreak: number
  bestStreak: number
  isPracticedToday: boolean
  isStreakBroken: boolean
  weekdayPattern: AnalyticsWeekdayBucket[]
}

export interface AnalyticsRematchItem {
  problemId: number
  key: string
  name: string | null
  /** Null when the prior attempt was an imported timestamp (no real attempt time). */
  daysToSolve: number | null
  solvedAt: string
  isRealAttemptTime: boolean
}

export interface AnalyticsRematchesWon {
  totalCount: number
  realAttemptCount: number
  medianDays: number | null
  recent: AnalyticsRematchItem[]
}

export interface AnalyticsThenVsNowRow {
  rating: number
  firstWindowCount: number
  firstWindowMedianMs: number | null
  latestWindowCount: number
  latestWindowMedianMs: number | null
  hasEnoughData: boolean
}

export interface AnalyticsThenVsNow {
  hasEnoughHistory: boolean
  trackedHistoryDays: number
  requiredHistoryDays: number
  windowDays: number
  minSolvesPerWindow: number
  firstWindowRange: { start: string; end: string } | null
  latestWindowRange: { start: string; end: string } | null
  rows: AnalyticsThenVsNowRow[]
}

export interface AnalyticsRatingBandRow {
  rating: number
  solved: number
  total: number
  percent: number
}

export interface AnalyticsMilestone {
  id: string
  label: string
  detail: string
  at: string
  kind: 'solve_count' | 'new_band' | 'best_streak'
}

export interface AnalyticsFastestSolveRecord {
  problemId: number
  key: string
  name: string | null
  rating: number | null
  activeTimeMs: number
  solvedAt: string | null
}

export interface AnalyticsLongestSessionRecord {
  sessionId: number
  startedAt: string
  activeTimeMs: number
}

export interface AnalyticsMostSolvedDayRecord {
  localDate: string
  count: number
}

export interface AnalyticsPersonalRecords {
  fastestSolve: AnalyticsFastestSolveRecord | null
  longestSession: AnalyticsLongestSessionRecord | null
  mostSolvedInDay: AnalyticsMostSolvedDayRecord | null
  bestStreak: number
}

export interface AnalyticsAgeBucket {
  label: '0-3d' | '4-7d' | '8-30d' | '30+d'
  count: number
}

export interface AnalyticsStuckItem {
  problemId: number
  key: string
  name: string | null
  rating: number | null
  activeTimeMs: number
  status: string
}

export interface AnalyticsMedianTimeByBand {
  rating: number
  sampleCount: number
  medianMs: number | null
  hasEnoughData: boolean
}

export interface AnalyticsTagStat {
  tag: string
  solved: number
  tried: number
  solveRate: number
  isWeak: boolean
}

export interface AnalyticsHourBucket {
  hour: number
  count: number
}

export interface AnalyticsDailyMinutes {
  localDate: string
  minutes: number
}

export interface AnalyticsWhereToFocus {
  ageBuckets: AnalyticsAgeBucket[]
  stuckList: AnalyticsStuckItem[]
  medianTimeByBand: AnalyticsMedianTimeByBand[]
  hasCachedTags: boolean
  tagStats: AnalyticsTagStat[]
  weakTags: AnalyticsTagStat[]
  hourOfDay: AnalyticsHourBucket[]
  practiceMinutesLast30d: AnalyticsDailyMinutes[]
}

export interface AnalyticsCfRatingPoint {
  contestId: number
  contestName: string
  rank: number
  oldRating: number
  newRating: number
  ratingUpdateTime: number
}

export interface AnalyticsCfVerdictBucket {
  verdict: string
  label: string
  count: number
}

export interface AnalyticsCfRankBand {
  name: string
  minRating: number
  maxRating: number | null
}

export interface AnalyticsCfSection {
  linked: boolean
  handle: string | null
  lastSyncedAt: string | null
  currentRating: number | null
  currentRank: string | null
  nextRank: string | null
  distanceToNextRank: number | null
  rankBands: AnalyticsCfRankBand[]
  ratingHistory: AnalyticsCfRatingPoint[]
  verdictBuckets: AnalyticsCfVerdictBucket[]
  totalSubmissions: number
}

export interface AnalyticsOverview {
  range: AnalyticsRange
  timeZone: string
  todayLocalDate: string
  totalSolved: number
  solvedToday: number
  totalTrackedTimeMs: number
  unratedCount: number
  bandLadder: number[]
  trackedSuccessRate: AnalyticsTrackedSuccessRate
  nextMove: AnalyticsNextMove
  consistency: AnalyticsConsistency
  rematchesWon: AnalyticsRematchesWon
  thenVsNow: AnalyticsThenVsNow
  ratingBands: AnalyticsRatingBandRow[]
  milestones: AnalyticsMilestone[]
  personalRecords: AnalyticsPersonalRecords
  whereToFocus: AnalyticsWhereToFocus
  codeforces: AnalyticsCfSection
  hasAnyData: boolean
}
