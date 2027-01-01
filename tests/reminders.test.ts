import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  buildReminderNotificationCopy,
  defaultReminderSettings,
  getLocalTimeParts,
  normalizeReminderSettings,
  shouldFireReminder,
  type ReminderSettings
} from '../src/core'
import { ReminderService, type ReminderNotificationAdapter } from '../src/main/reminderService'
import {
  getSettingsFilePath,
  readReminderSettings,
  readSettingsSafe,
  updateReminderSettings
} from '../src/main/settings'
import { validateReminderSettingsPatch } from '../src/shared/ipc'

const tempDirs: string[] = []

async function createTempUserDataDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cf-companion-reminders-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(
    tempDirs
      .splice(0)
      .map((dir) => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }))
  )
})

function enabledSettings(overrides: Partial<ReminderSettings> = {}): ReminderSettings {
  return {
    enabled: true,
    time: '19:00',
    skipIfPractised: true,
    lastFiredLocalDate: null,
    ...overrides
  }
}

function createFakeNotification(supported = true): {
  adapter: ReminderNotificationAdapter
  shown: Array<{ title: string; body: string; onClick: () => void }>
} {
  const shown: Array<{ title: string; body: string; onClick: () => void }> = []
  return {
    adapter: {
      isSupported: () => supported,
      show: (options) => {
        shown.push(options)
      }
    },
    shown
  }
}

describe('shouldFireReminder', () => {
  const tz = 'UTC'

  it('returns false when disabled', () => {
    const now = Date.parse('2027-01-01T19:00:00Z')
    expect(shouldFireReminder(now, enabledSettings({ enabled: false }), false, tz)).toBe(false)
  })

  it('respects exact time and 15-minute grace window boundaries', () => {
    const settings = enabledSettings({ time: '19:00' })
    expect(shouldFireReminder(Date.parse('2027-01-01T18:59:59Z'), settings, false, tz)).toBe(false)
    expect(shouldFireReminder(Date.parse('2027-01-01T19:00:00Z'), settings, false, tz)).toBe(true)
    expect(shouldFireReminder(Date.parse('2027-01-01T19:15:59Z'), settings, false, tz)).toBe(true)
    expect(shouldFireReminder(Date.parse('2027-01-01T19:16:00Z'), settings, false, tz)).toBe(false)
  })

  it('fires at most once per local date', () => {
    const now = Date.parse('2027-01-01T19:05:00Z')
    const settings = enabledSettings({ lastFiredLocalDate: '2027-01-01' })
    expect(shouldFireReminder(now, settings, false, tz)).toBe(false)

    const nextDay = Date.parse('2027-01-02T19:05:00Z')
    expect(shouldFireReminder(nextDay, settings, false, tz)).toBe(true)
  })

  it('respects skipIfPractised when on and off', () => {
    const now = Date.parse('2027-01-01T19:05:00Z')
    expect(shouldFireReminder(now, enabledSettings({ skipIfPractised: true }), true, tz)).toBe(
      false
    )
    expect(shouldFireReminder(now, enabledSettings({ skipIfPractised: true }), false, tz)).toBe(
      true
    )
    expect(shouldFireReminder(now, enabledSettings({ skipIfPractised: false }), true, tz)).toBe(
      true
    )
  })

  it('does not fire late across local midnight', () => {
    const settings = enabledSettings({ time: '23:50' })
    expect(shouldFireReminder(Date.parse('2027-01-01T23:55:00Z'), settings, false, tz)).toBe(true)
    // 00:05 the next day is a new local date before 23:50 — must skip yesterday's reminder.
    expect(shouldFireReminder(Date.parse('2027-01-02T00:05:00Z'), settings, false, tz)).toBe(false)
  })

  it('handles DST spring-forward and fall-back days cleanly', () => {
    const nyTz = 'America/New_York'
    // Spring forward: 2027-03-14 (EDT starts at 02:00 EST -> 03:00 EDT).
    // 19:00 EDT is 23:00 UTC.
    const springSettings = enabledSettings({ time: '19:00' })
    expect(
      shouldFireReminder(Date.parse('2027-03-14T22:59:00Z'), springSettings, false, nyTz)
    ).toBe(false)
    expect(
      shouldFireReminder(Date.parse('2027-03-14T23:00:00Z'), springSettings, false, nyTz)
    ).toBe(true)

    // Fall back: 2027-11-07 (01:30 occurs twice: 05:30 UTC EDT and 06:30 UTC EST).
    const fallSettings = enabledSettings({ time: '01:30' })
    const firstOccurrence = Date.parse('2027-11-07T05:30:00Z')
    const secondOccurrence = Date.parse('2027-11-07T06:30:00Z')
    expect(getLocalTimeParts(firstOccurrence, nyTz).localDate).toBe('2027-11-07')
    expect(shouldFireReminder(firstOccurrence, fallSettings, false, nyTz)).toBe(true)
    // After first occurrence records lastFiredLocalDate, second occurrence must not fire again.
    expect(
      shouldFireReminder(
        secondOccurrence,
        { ...fallSettings, lastFiredLocalDate: '2027-11-07' },
        false,
        nyTz
      )
    ).toBe(false)
  })

  it('evaluates against the active time zone when changed', () => {
    const settings = enabledSettings({ time: '19:00' })
    // 2027-01-01T13:30:00Z is 19:00 in Asia/Kolkata (+05:30) and 13:30 in UTC.
    const instant = Date.parse('2027-01-01T13:30:00Z')
    expect(shouldFireReminder(instant, settings, false, 'Asia/Kolkata')).toBe(true)
    expect(shouldFireReminder(instant, settings, false, 'UTC')).toBe(false)
  })
})

describe('buildReminderNotificationCopy', () => {
  it('uses waiting count when greater than zero and gentle default otherwise', () => {
    expect(buildReminderNotificationCopy(0)).toEqual({
      title: 'Codeforces Companion',
      body: 'A short practice session keeps the habit going.'
    })
    expect(buildReminderNotificationCopy(1)).toEqual({
      title: 'Codeforces Companion',
      body: 'Time for a problem? 1 attempted problem is waiting.'
    })
    expect(buildReminderNotificationCopy(4)).toEqual({
      title: 'Codeforces Companion',
      body: 'Time for a problem? 4 attempted problems are waiting.'
    })
  })
})

describe('reminder settings validation and persistence', () => {
  it('loads defaults from an old settings file without reminders key', async () => {
    const userDataDir = await createTempUserDataDir()
    await writeFile(
      getSettingsFilePath(userDataDir),
      JSON.stringify({
        version: 2,
        activeId: null,
        cfHandle: null,
        workspaces: []
      }),
      'utf8'
    )

    const result = await readSettingsSafe(userDataDir)
    expect(result.status).toBe('ok')
    expect(result.settings.reminders).toEqual(defaultReminderSettings())
    expect(await readReminderSettings(userDataDir)).toEqual(defaultReminderSettings())
  })

  it('normalizes invalid persisted reminder fields back to defaults', () => {
    expect(
      normalizeReminderSettings({
        enabled: 'yes',
        time: '25:99',
        skipIfPractised: 1,
        lastFiredLocalDate: 'not-a-date'
      })
    ).toEqual(defaultReminderSettings())
  })

  it('persists valid reminder updates atomically', async () => {
    const userDataDir = await createTempUserDataDir()
    await updateReminderSettings(userDataDir, {
      enabled: true,
      time: '08:30',
      skipIfPractised: false,
      lastFiredLocalDate: '2027-01-01'
    })

    const saved = await readReminderSettings(userDataDir)
    expect(saved).toEqual({
      enabled: true,
      time: '08:30',
      skipIfPractised: false,
      lastFiredLocalDate: '2027-01-01'
    })

    const raw = JSON.parse(await readFile(getSettingsFilePath(userDataDir), 'utf8')) as {
      reminders: ReminderSettings
    }
    expect(raw.reminders).toEqual(saved)
  })
})

describe('validateReminderSettingsPatch IPC validation', () => {
  it('accepts valid partial patches and ignores unknown fields', () => {
    expect(
      validateReminderSettingsPatch({
        enabled: true,
        time: '00:00',
        skipIfPractised: false,
        lastFiredLocalDate: '2027-01-01'
      })
    ).toEqual({
      enabled: true,
      time: '00:00',
      skipIfPractised: false
    })
  })

  it('rejects malformed payloads, bad booleans, and invalid times', () => {
    expect(() => validateReminderSettingsPatch(null)).toThrow()
    expect(() => validateReminderSettingsPatch([])).toThrow()
    expect(() => validateReminderSettingsPatch('19:00')).toThrow()
    expect(() => validateReminderSettingsPatch({ enabled: 'true' })).toThrow()
    expect(() => validateReminderSettingsPatch({ skipIfPractised: 0 })).toThrow()
    expect(() => validateReminderSettingsPatch({ time: '9:00' })).toThrow()
    expect(() => validateReminderSettingsPatch({ time: '24:00' })).toThrow()
    expect(() => validateReminderSettingsPatch({ time: '19:60' })).toThrow()
    expect(() => validateReminderSettingsPatch({ time: 1900 })).toThrow()
  })
})

describe('ReminderService', () => {
  it('fires once per local date, handles click navigation, and checks on resume from sleep', async () => {
    const userDataDir = await createTempUserDataDir()
    await updateReminderSettings(userDataDir, {
      enabled: true,
      time: '19:00',
      skipIfPractised: true,
      lastFiredLocalDate: null
    })

    let nowMs = Date.parse('2027-01-01T18:55:00Z')
    const fake = createFakeNotification(true)
    const onOpenDashboard = vi.fn()

    const service = new ReminderService({
      userDataDir,
      getPracticeStatus: () => ({ practisedToday: false, waitingAttemptedCount: 3 }),
      onOpenDashboard,
      notification: fake.adapter,
      clock: () => nowMs,
      getTimeZone: () => 'UTC'
    })

    // Before set time: does not fire.
    expect((await service.checkNow()).fired).toBe(false)
    expect(fake.shown).toHaveLength(0)

    // System wakes from sleep inside the grace window.
    nowMs = Date.parse('2027-01-01T19:10:00Z')
    expect((await service.onSystemResume()).fired).toBe(true)
    expect(fake.shown).toHaveLength(1)
    expect(fake.shown[0].title).toBe('Codeforces Companion')
    expect(fake.shown[0].body).toBe('Time for a problem? 3 attempted problems are waiting.')

    // Clicking notification opens Dashboard.
    fake.shown[0].onClick()
    expect(onOpenDashboard).toHaveBeenCalledTimes(1)

    // Second check on the same local date does not fire again.
    expect((await service.checkNow()).fired).toBe(false)
    expect(fake.shown).toHaveLength(1)
    expect((await readReminderSettings(userDataDir)).lastFiredLocalDate).toBe('2027-01-01')

    service.dispose()
  })

  it('skips when waking from sleep outside the 15-minute grace window', async () => {
    const userDataDir = await createTempUserDataDir()
    await updateReminderSettings(userDataDir, {
      enabled: true,
      time: '19:00',
      skipIfPractised: true,
      lastFiredLocalDate: null
    })

    const fake = createFakeNotification(true)
    const service = new ReminderService({
      userDataDir,
      getPracticeStatus: () => ({ practisedToday: false, waitingAttemptedCount: 0 }),
      onOpenDashboard: vi.fn(),
      notification: fake.adapter,
      clock: () => Date.parse('2027-01-01T19:20:00Z'),
      getTimeZone: () => 'UTC'
    })

    expect((await service.onSystemResume()).fired).toBe(false)
    expect(fake.shown).toHaveLength(0)
    expect((await readReminderSettings(userDataDir)).lastFiredLocalDate).toBeNull()

    service.dispose()
  })

  it('handles unsupported notification environments gracefully', () => {
    const fake = createFakeNotification(false)
    const service = new ReminderService({
      userDataDir: path.join(os.tmpdir(), 'unused-cf-reminder-dir'),
      getPracticeStatus: () => ({ practisedToday: false, waitingAttemptedCount: 0 }),
      onOpenDashboard: vi.fn(),
      notification: fake.adapter,
      clock: () => Date.parse('2027-01-01T19:00:00Z'),
      getTimeZone: () => 'UTC'
    })

    expect(service.isSupported()).toBe(false)
    expect(service.sendTestNotification()).toEqual({
      ok: false,
      supported: false,
      error: 'Notifications are not supported on this system.'
    })
    service.dispose()
  })
})
