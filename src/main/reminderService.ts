import { Notification } from 'electron'
import {
  buildReminderNotificationCopy,
  getLocalTimeParts,
  getSystemTimeZone,
  REMINDER_CHECK_INTERVAL_MS,
  shouldFireReminder,
  type Clock,
  type ReminderSettings
} from '../core'
import { readReminderSettings, updateReminderSettings } from './settings'

export interface ReminderNotificationOptions {
  title: string
  body: string
  onClick: () => void
}

export interface ReminderNotificationAdapter {
  isSupported: () => boolean
  show: (options: ReminderNotificationOptions) => void
}

export interface ReminderPracticeSnapshot {
  practisedToday: boolean
  waitingAttemptedCount: number
}

export interface ReminderServiceOptions {
  userDataDir: string
  getPracticeStatus: () => ReminderPracticeSnapshot
  onOpenDashboard: () => void
  notification?: ReminderNotificationAdapter
  clock?: Clock
  getTimeZone?: () => string
  checkIntervalMs?: number
}

export interface SendTestReminderResult {
  ok: boolean
  supported: boolean
  error: string | null
}

function createElectronNotificationAdapter(): ReminderNotificationAdapter {
  return {
    isSupported: () => Notification.isSupported(),
    show: ({ title, body, onClick }) => {
      const notification = new Notification({
        title,
        body
      })
      notification.on('click', () => {
        onClick()
      })
      notification.show()
    }
  }
}

export class ReminderService {
  private readonly userDataDir: string
  private readonly getPracticeStatus: () => ReminderPracticeSnapshot
  private readonly onOpenDashboard: () => void
  private readonly notification: ReminderNotificationAdapter
  private readonly clock: Clock
  private readonly getTimeZone: () => string
  private readonly checkIntervalMs: number
  private intervalTimer: ReturnType<typeof setInterval> | null = null
  private checking = false
  private disposed = false

  constructor(options: ReminderServiceOptions) {
    this.userDataDir = options.userDataDir
    this.getPracticeStatus = options.getPracticeStatus
    this.onOpenDashboard = options.onOpenDashboard
    this.notification = options.notification ?? createElectronNotificationAdapter()
    this.clock = options.clock ?? (() => Date.now())
    this.getTimeZone = options.getTimeZone ?? getSystemTimeZone
    this.checkIntervalMs = options.checkIntervalMs ?? REMINDER_CHECK_INTERVAL_MS
  }

  public isSupported(): boolean {
    try {
      return this.notification.isSupported()
    } catch {
      return false
    }
  }

  public start(): void {
    if (this.disposed || this.intervalTimer !== null) {
      return
    }
    this.intervalTimer = setInterval(() => {
      void this.checkNow()
    }, this.checkIntervalMs)
    // Never keep the process alive solely for reminders.
    this.intervalTimer.unref?.()
    void this.checkNow()
  }

  public onSystemResume(): Promise<{ fired: boolean }> {
    if (this.disposed) {
      return Promise.resolve({ fired: false })
    }
    return this.checkNow()
  }

  public dispose(): void {
    this.disposed = true
    if (this.intervalTimer !== null) {
      clearInterval(this.intervalTimer)
      this.intervalTimer = null
    }
  }

  public async getSettings(): Promise<ReminderSettings> {
    return readReminderSettings(this.userDataDir)
  }

  public async setSettings(
    patch: Partial<Pick<ReminderSettings, 'enabled' | 'time' | 'skipIfPractised'>>
  ): Promise<ReminderSettings> {
    const updated = await updateReminderSettings(this.userDataDir, patch)
    if (updated.enabled && !this.disposed) {
      void this.checkNow()
    }
    return updated
  }

  public async checkNow(): Promise<{ fired: boolean }> {
    if (this.disposed || this.checking) {
      return { fired: false }
    }
    this.checking = true
    try {
      const settings = await readReminderSettings(this.userDataDir)
      if (!settings.enabled) {
        return { fired: false }
      }
      const nowMs = this.clock()
      const timeZone = this.getTimeZone()
      const status = this.getPracticeStatus()

      if (!shouldFireReminder(nowMs, settings, status.practisedToday, timeZone)) {
        return { fired: false }
      }

      if (!this.isSupported()) {
        return { fired: false }
      }

      const { localDate } = getLocalTimeParts(nowMs, timeZone)
      // Persist lastFiredLocalDate before displaying so a crash or concurrent tick cannot double-fire.
      await updateReminderSettings(this.userDataDir, { lastFiredLocalDate: localDate })

      const copy = buildReminderNotificationCopy(status.waitingAttemptedCount)
      this.notification.show({
        title: copy.title,
        body: copy.body,
        onClick: () => {
          this.onOpenDashboard()
        }
      })
      return { fired: true }
    } catch {
      return { fired: false }
    } finally {
      this.checking = false
    }
  }

  public sendTestNotification(): SendTestReminderResult {
    if (!this.isSupported()) {
      return {
        ok: false,
        supported: false,
        error: 'Notifications are not supported on this system.'
      }
    }
    try {
      const status = this.getPracticeStatus()
      const copy = buildReminderNotificationCopy(status.waitingAttemptedCount)
      this.notification.show({
        title: copy.title,
        body: copy.body,
        onClick: () => {
          this.onOpenDashboard()
        }
      })
      return { ok: true, supported: true, error: null }
    } catch (err) {
      return {
        ok: false,
        supported: true,
        error: err instanceof Error ? err.message : 'Could not display test notification.'
      }
    }
  }
}
