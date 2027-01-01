import { isValidLocalDateKey } from './reports'
import { getSystemTimeZone } from './session'

export const REMINDER_DEFAULT_TIME = '19:00'
export const REMINDER_GRACE_WINDOW_MINUTES = 15
export const REMINDER_CHECK_INTERVAL_MS = 60_000

const REMINDER_TIME_REGEX = /^([01]\d|2[0-3]):([0-5]\d)$/

export interface ReminderSettings {
  enabled: boolean
  /** 24-hour HH:MM in local time. */
  time: string
  skipIfPractised: boolean
  /** Local YYYY-MM-DD date when a reminder last fired. */
  lastFiredLocalDate: string | null
}

export interface LocalTimeParts {
  localDate: string
  minutesSinceMidnight: number
}

export interface ReminderNotificationCopy {
  title: string
  body: string
}

export function defaultReminderSettings(): ReminderSettings {
  return {
    enabled: false,
    time: REMINDER_DEFAULT_TIME,
    skipIfPractised: true,
    lastFiredLocalDate: null
  }
}

export function isValidReminderTime(value: unknown): value is string {
  return typeof value === 'string' && REMINDER_TIME_REGEX.test(value)
}

export function normalizeReminderSettings(raw: unknown): ReminderSettings {
  const defaults = defaultReminderSettings()
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return defaults
  }
  const rec = raw as Record<string, unknown>
  const enabled = typeof rec.enabled === 'boolean' ? rec.enabled : defaults.enabled
  const time = isValidReminderTime(rec.time) ? rec.time : defaults.time
  const skipIfPractised =
    typeof rec.skipIfPractised === 'boolean' ? rec.skipIfPractised : defaults.skipIfPractised
  const lastFiredLocalDate =
    typeof rec.lastFiredLocalDate === 'string' && isValidLocalDateKey(rec.lastFiredLocalDate)
      ? rec.lastFiredLocalDate
      : null
  return {
    enabled,
    time,
    skipIfPractised,
    lastFiredLocalDate
  }
}

/**
 * Extracts local calendar date (YYYY-MM-DD) and minutes since local midnight
 * using Intl.DateTimeFormat so DST transitions and time zone changes are handled cleanly.
 */
export function getLocalTimeParts(
  nowMs: number,
  timeZone: string = getSystemTimeZone()
): LocalTimeParts {
  const date = new Date(nowMs)
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  })
  const parts = formatter.formatToParts(date)
  const read = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((p) => p.type === type)?.value ?? '00'

  const year = read('year')
  const month = read('month')
  const day = read('day')
  const rawHour = Number(read('hour'))
  const hour = rawHour === 24 ? 0 : rawHour
  const minute = Number(read('minute'))

  return {
    localDate: `${year}-${month}-${day}`,
    minutesSinceMidnight: hour * 60 + minute
  }
}

function parseScheduledMinutes(time: string): number | null {
  const match = REMINDER_TIME_REGEX.exec(time)
  if (!match) {
    return null
  }
  return Number(match[1]) * 60 + Number(match[2])
}

/**
 * Pure decision function for the opt-in daily reminder.
 * Fires at most once per local date, only at or after the configured local time
 * and within the 15-minute grace window. Skips if already practised today when configured.
 */
export function shouldFireReminder(
  nowMs: number,
  settings: ReminderSettings,
  practisedToday: boolean,
  timeZone: string = getSystemTimeZone()
): boolean {
  if (!settings.enabled) {
    return false
  }
  const scheduledMinutes = parseScheduledMinutes(settings.time)
  if (scheduledMinutes === null) {
    return false
  }
  if (!Number.isFinite(nowMs)) {
    return false
  }

  const { localDate, minutesSinceMidnight } = getLocalTimeParts(nowMs, timeZone)
  if (settings.lastFiredLocalDate === localDate) {
    return false
  }
  if (settings.skipIfPractised && practisedToday) {
    return false
  }

  const elapsedMinutes = minutesSinceMidnight - scheduledMinutes
  return elapsedMinutes >= 0 && elapsedMinutes <= REMINDER_GRACE_WINDOW_MINUTES
}

/**
 * Neutral, kind notification copy with no guilt or streak pressure.
 */
export function buildReminderNotificationCopy(
  waitingAttemptedCount: number
): ReminderNotificationCopy {
  const count =
    Number.isFinite(waitingAttemptedCount) && waitingAttemptedCount > 0
      ? Math.floor(waitingAttemptedCount)
      : 0
  return {
    title: 'Codeforces Companion',
    body:
      count > 0
        ? `Time for a problem? ${count} attempted ${count === 1 ? 'problem is' : 'problems are'} waiting.`
        : 'A short practice session keeps the habit going.'
  }
}
