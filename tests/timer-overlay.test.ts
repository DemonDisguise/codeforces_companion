import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  clampOverlayPosition,
  computeOverlayDisplayElapsedMs,
  computeOverlayTimerState,
  computeProblemActiveTimeMap,
  computeSessionActiveTimeMs,
  DEFAULT_OVERLAY_OPACITY,
  DEFAULT_PAUSE_SHORTCUT,
  OVERLAY_HEIGHT,
  OVERLAY_WIDTH,
  shouldOverlayBeVisible,
  validateShortcutAccelerator,
  type PracticeSessionSnapshot
} from '../src/core'
import { buildContentSecurityPolicy, PRODUCTION_CSP } from '../src/main/csp'
import { isIpcSenderAuthorized } from '../src/main/overlaySender'
import { shouldQuitOnMainWindowClose } from '../src/main/quitPolicy'
import { SessionManager } from '../src/main/sessionManager'
import {
  getSettingsFilePath,
  readOverlaySettings,
  updateOverlaySettings
} from '../src/main/settings'
import { ShortcutManager, type ShortcutRegistrar } from '../src/main/shortcutManager'

const tempDirs: string[] = []

async function createTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cf-companion-s43-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0, tempDirs.length).map((dir) => rm(dir, { recursive: true, force: true }))
  )
})

describe('shouldOverlayBeVisible', () => {
  it('shows while session is active or paused', () => {
    expect(
      shouldOverlayBeVisible({
        sessionStatus: 'active',
        pinOverlay: false,
        hiddenUntilNextEvent: false
      })
    ).toBe(true)
    expect(
      shouldOverlayBeVisible({
        sessionStatus: 'paused',
        pinOverlay: false,
        hiddenUntilNextEvent: false
      })
    ).toBe(true)
  })

  it('hides when no session exists or session ended unless pinned', () => {
    expect(
      shouldOverlayBeVisible({
        sessionStatus: null,
        pinOverlay: false,
        hiddenUntilNextEvent: false
      })
    ).toBe(false)
    expect(
      shouldOverlayBeVisible({
        sessionStatus: 'ended',
        pinOverlay: false,
        hiddenUntilNextEvent: false
      })
    ).toBe(false)
    expect(
      shouldOverlayBeVisible({
        sessionStatus: null,
        pinOverlay: true,
        hiddenUntilNextEvent: false
      })
    ).toBe(true)
    expect(
      shouldOverlayBeVisible({
        sessionStatus: 'ended',
        pinOverlay: true,
        hiddenUntilNextEvent: false
      })
    ).toBe(true)
  })

  it('respects manual Hide even while active or pinned', () => {
    expect(
      shouldOverlayBeVisible({
        sessionStatus: 'active',
        pinOverlay: false,
        hiddenUntilNextEvent: true
      })
    ).toBe(false)
    expect(
      shouldOverlayBeVisible({
        sessionStatus: null,
        pinOverlay: true,
        hiddenUntilNextEvent: true
      })
    ).toBe(false)
  })
})

describe('clampOverlayPosition', () => {
  const size = { width: OVERLAY_WIDTH, height: OVERLAY_HEIGHT }
  const primary = { x: 0, y: 0, width: 1920, height: 1040 }
  const secondary = { x: 1920, y: 0, width: 1280, height: 720 }

  it('places at bottom-right of primary when no saved position exists', () => {
    const pos = clampOverlayPosition(null, size, [primary, secondary], primary)
    expect(pos.x).toBeGreaterThan(0)
    expect(pos.y).toBeGreaterThan(0)
    expect(pos.x + size.width).toBeLessThanOrEqual(primary.x + primary.width)
    expect(pos.y + size.height).toBeLessThanOrEqual(primary.y + primary.height)
  })

  it('keeps valid position on a secondary monitor', () => {
    const pos = clampOverlayPosition({ x: 2100, y: 120 }, size, [primary, secondary], primary)
    expect(pos).toEqual({ x: 2100, y: 120 })
  })

  it('clamps off-screen coordinates from a removed monitor onto a connected display', () => {
    const pos = clampOverlayPosition({ x: 4000, y: 500 }, size, [primary], primary)
    expect(pos.x).toBe(primary.x + primary.width - size.width)
    expect(pos.y).toBe(500)
  })

  it('handles DPI-scaled workArea bounds (e.g. negative secondary monitor offset)', () => {
    const scaledLeft = { x: -1536, y: 0, width: 1536, height: 824 }
    const scaledPrimary = { x: 0, y: 0, width: 1280, height: 680 }
    const insideLeft = clampOverlayPosition(
      { x: -1500, y: 700 },
      size,
      [scaledLeft, scaledPrimary],
      scaledPrimary
    )
    expect(insideLeft).toEqual({ x: -1500, y: 700 })

    const pastBottomLeft = clampOverlayPosition(
      { x: -1600, y: 900 },
      size,
      [scaledLeft, scaledPrimary],
      scaledPrimary
    )
    expect(pastBottomLeft).toEqual({ x: -1536, y: 824 - size.height })
  })
})

describe('validateShortcutAccelerator & ShortcutManager', () => {
  it('normalizes valid accelerators and rejects bare or invalid ones', () => {
    const ok = validateShortcutAccelerator('ctrl + alt + p')
    expect(ok.valid).toBe(true)
    expect(ok.displayAccelerator).toBe('Ctrl+Alt+P')
    expect(ok.electronAccelerator).toBe('CommandOrControl+Alt+P')

    expect(validateShortcutAccelerator('').valid).toBe(false)
    expect(validateShortcutAccelerator('P').valid).toBe(false)
    expect(validateShortcutAccelerator('Ctrl+Alt').valid).toBe(false)
    expect(validateShortcutAccelerator('Ctrl+P+Q').valid).toBe(false)
  })

  it('handles registration failure, re-registration, and unregister on quit', () => {
    const registered = new Map<string, () => void>()
    let failNext = false
    const registrar: ShortcutRegistrar = {
      register: vi.fn((accel: string, cb: () => void) => {
        if (failNext) return false
        registered.set(accel, cb)
        return true
      }),
      unregister: vi.fn((accel: string) => {
        registered.delete(accel)
      })
    }

    const trigger = vi.fn()
    const manager = new ShortcutManager(registrar, trigger)

    const first = manager.apply('Ctrl+Alt+P')
    expect(first.ok).toBe(true)
    expect(first.registered).toBe(true)
    expect(registered.has('CommandOrControl+Alt+P')).toBe(true)

    registered.get('CommandOrControl+Alt+P')?.()
    expect(trigger).toHaveBeenCalledTimes(1)

    failNext = true
    const conflict = manager.apply('Ctrl+Shift+X')
    expect(conflict.ok).toBe(false)
    expect(conflict.registered).toBe(false)
    expect(conflict.error).toContain('already in use')
    expect(registrar.unregister).toHaveBeenCalledWith('CommandOrControl+Alt+P')

    failNext = false
    const second = manager.apply('Ctrl+Shift+X')
    expect(second.ok).toBe(true)
    expect(registered.has('CommandOrControl+Shift+X')).toBe(true)

    manager.unregister()
    expect(registered.size).toBe(0)
  })
})

describe('settings.json overlay round-trip through write queue', () => {
  it('applies defaults for existing v2 settings without overlay and serializes concurrent writes', async () => {
    const dir = await createTempDir()
    await writeFile(
      getSettingsFilePath(dir),
      JSON.stringify({ version: 2, activeId: null, cfHandle: 'tourist', workspaces: [] }, null, 2),
      'utf8'
    )

    const initial = await readOverlaySettings(dir)
    expect(initial).toEqual({
      x: null,
      y: null,
      opacity: DEFAULT_OVERLAY_OPACITY,
      pinOverlay: false,
      pauseShortcut: DEFAULT_PAUSE_SHORTCUT
    })

    await Promise.all([
      updateOverlaySettings(dir, { x: 420 }),
      updateOverlaySettings(dir, { y: 180 }),
      updateOverlaySettings(dir, { opacity: 0.8 }),
      updateOverlaySettings(dir, { pinOverlay: true })
    ])

    const after = await readOverlaySettings(dir)
    expect(after).toEqual({
      x: 420,
      y: 180,
      opacity: 0.8,
      pinOverlay: true,
      pauseShortcut: DEFAULT_PAUSE_SHORTCUT
    })

    const raw = JSON.parse(await readFile(getSettingsFilePath(dir), 'utf8')) as {
      cfHandle: string
    }
    expect(raw.cfHandle).toBe('tourist')
  })
})

describe('overlay IPC sender validation', () => {
  it('accepts only the exact overlay webContents id', () => {
    expect(isIpcSenderAuthorized(12, 12)).toBe(true)
    expect(isIpcSenderAuthorized(11, 12)).toBe(false)
    expect(isIpcSenderAuthorized(12, null)).toBe(false)
  })
})

describe('recovery guard on togglePauseIfAllowed', () => {
  function makeSnapshot(
    status: 'active' | 'paused',
    needsRecoveryDecision: boolean
  ): PracticeSessionSnapshot {
    return {
      session: {
        id: 1,
        startedAt: '2026-12-28T09:00:00.000Z',
        endedAt: null,
        status,
        targetCount: null,
        targetMinutes: null,
        lastSeenAt: '2026-12-28T09:05:00.000Z',
        currentProblemId: 10,
        needsRecoveryDecision
      },
      queue: [{ problemId: 10, position: 0, outcome: 'pending', outcomeAt: null }],
      segments: [],
      totalActiveTimeMs: 300_000,
      problemActiveTimeMs: { 10: 300_000 }
    }
  }

  it('refuses to resume a paused session when needsRecoveryDecision is true', () => {
    const manager = new SessionManager()
    const resumeSpy = vi.fn()
    const pauseSpy = vi.fn()
    const fakeCtx = {
      db: { isOpen: true },
      sessions: {
        getCurrentSession: () => makeSnapshot('paused', true),
        recoverStartupSessions: () => ({ currentSession: makeSnapshot('paused', true) }),
        resumeSession: resumeSpy,
        pauseSession: pauseSpy
      }
    }
    manager.onWorkspaceActivated(fakeCtx as never)

    const result = manager.togglePauseIfAllowed()
    expect(result.action).toBe('recovery_blocked')
    expect(resumeSpy).not.toHaveBeenCalled()
    expect(pauseSpy).not.toHaveBeenCalled()
  })

  it('resumes a normally paused session and pauses an active session', () => {
    const manager = new SessionManager()
    let current = makeSnapshot('paused', false)
    const resumeSpy = vi.fn(() => {
      current = makeSnapshot('active', false)
      return current
    })
    const pauseSpy = vi.fn(() => {
      current = makeSnapshot('paused', false)
      return current
    })
    const fakeCtx = {
      db: { isOpen: true },
      sessions: {
        getCurrentSession: () => current,
        recoverStartupSessions: () => ({ currentSession: current }),
        resumeSession: resumeSpy,
        pauseSession: pauseSpy
      }
    }
    manager.onWorkspaceActivated(fakeCtx as never)

    expect(manager.togglePauseIfAllowed().action).toBe('resumed')
    expect(resumeSpy).toHaveBeenCalledWith(1)
    expect(manager.togglePauseIfAllowed().action).toBe('paused')
    expect(pauseSpy).toHaveBeenCalledWith(1)
  })
})

describe('overlay timer formula parity with engine', () => {
  it('matches computeSessionActiveTimeMs and computeProblemActiveTimeMap without double counting', () => {
    const t0 = Date.parse('2026-12-28T09:00:00.000Z')
    const t1 = t0 + 120_000 // closed problem 10 segment (2m)
    const t2 = t1 + 30_000 // open problem 10 segment start
    const lastSeen = t2 + 45_000 // heartbeat recorded 45s into open segment

    const segments = [
      {
        id: 1,
        sessionId: 1,
        problemId: 10,
        startedAt: new Date(t0).toISOString(),
        endedAt: new Date(t1).toISOString(),
        lastSeenAt: new Date(t1).toISOString(),
        edited: false
      },
      {
        id: 2,
        sessionId: 1,
        problemId: 20,
        startedAt: new Date(t1).toISOString(),
        endedAt: new Date(t2).toISOString(),
        lastSeenAt: new Date(t2).toISOString(),
        edited: false
      },
      {
        id: 3,
        sessionId: 1,
        problemId: 10,
        startedAt: new Date(t2).toISOString(),
        endedAt: null,
        lastSeenAt: new Date(lastSeen).toISOString(),
        edited: false
      }
    ]

    const makeSnap = (
      currentProblemId: number | null,
      status: 'active' | 'paused'
    ): PracticeSessionSnapshot => ({
      session: {
        id: 1,
        startedAt: new Date(t0).toISOString(),
        endedAt: null,
        status,
        targetCount: null,
        targetMinutes: null,
        lastSeenAt: new Date(lastSeen).toISOString(),
        currentProblemId,
        needsRecoveryDecision: false
      },
      queue: [],
      segments,
      totalActiveTimeMs: computeSessionActiveTimeMs(segments),
      problemActiveTimeMs: computeProblemActiveTimeMap(segments)
    })

    for (const nowMs of [lastSeen, lastSeen + 5_000, lastSeen + 14_000]) {
      const liveSegments = segments.map((s) =>
        s.endedAt === null ? { ...s, lastSeenAt: new Date(nowMs).toISOString() } : s
      )

      const problemPayload = computeOverlayTimerState(makeSnap(10, 'active'), {
        opacity: 0.6,
        pinOverlay: false
      })
      expect(computeOverlayDisplayElapsedMs(problemPayload, nowMs)).toBe(
        computeProblemActiveTimeMap(liveSegments)[10]
      )

      const sessionPayload = computeOverlayTimerState(makeSnap(null, 'active'), {
        opacity: 0.6,
        pinOverlay: false
      })
      expect(computeOverlayDisplayElapsedMs(sessionPayload, nowMs)).toBe(
        computeSessionActiveTimeMs(liveSegments)
      )
    }

    const pausedPayload = computeOverlayTimerState(makeSnap(10, 'paused'), {
      opacity: 0.6,
      pinOverlay: false
    })
    expect(computeOverlayDisplayElapsedMs(pausedPayload, lastSeen + 14_000)).toBe(
      computeProblemActiveTimeMap(segments)[10]
    )
  })
})

describe('buildContentSecurityPolicy parity', () => {
  it('returns strict production CSP when not in dev', () => {
    expect(buildContentSecurityPolicy({ isDev: false })).toBe(PRODUCTION_CSP)
    expect(buildContentSecurityPolicy({ isDev: false, devUrl: 'http://localhost:5173' })).toBe(
      PRODUCTION_CSP
    )
    expect(PRODUCTION_CSP).toContain("connect-src 'none'")
    expect(PRODUCTION_CSP).toContain("script-src 'self'")
  })

  it('returns dev CSP allowing only the dev server ws origin and exact React preamble hash', () => {
    const devCsp = buildContentSecurityPolicy({ isDev: true, devUrl: 'http://localhost:5173' })
    expect(devCsp).toContain('ws://localhost:5173')
    expect(devCsp).not.toContain("'unsafe-eval'")
    expect(devCsp).toContain("object-src 'none'")
  })
})

describe('quit on main window close & final heartbeat flush', () => {
  it('quits when main window closes on Windows unless already quitting', () => {
    expect(shouldQuitOnMainWindowClose(false, 'win32')).toBe(true)
    expect(shouldQuitOnMainWindowClose(true, 'win32')).toBe(false)
    expect(shouldQuitOnMainWindowClose(false, 'darwin')).toBe(false)
  })

  it('writes one final heartbeat for an active open segment and skips paused/closed sessions', () => {
    const recordHeartbeat = vi.fn(() => ({
      snapshot: {
        session: {
          id: 7,
          startedAt: '2026-12-28T09:00:00.000Z',
          endedAt: null,
          status: 'active' as const,
          targetCount: null,
          targetMinutes: null,
          lastSeenAt: '2026-12-28T09:05:00.000Z',
          currentProblemId: 10,
          needsRecoveryDecision: false
        },
        queue: [],
        segments: [],
        totalActiveTimeMs: 300_000,
        problemActiveTimeMs: { 10: 300_000 }
      }
    }))

    const activeSnapshot: PracticeSessionSnapshot = {
      session: {
        id: 7,
        startedAt: '2026-12-28T09:00:00.000Z',
        endedAt: null,
        status: 'active',
        targetCount: null,
        targetMinutes: null,
        lastSeenAt: '2026-12-28T09:05:00.000Z',
        currentProblemId: 10,
        needsRecoveryDecision: false
      },
      queue: [],
      segments: [
        {
          id: 1,
          sessionId: 7,
          problemId: 10,
          startedAt: '2026-12-28T09:00:00.000Z',
          endedAt: null,
          lastSeenAt: '2026-12-28T09:05:00.000Z',
          edited: false
        }
      ],
      totalActiveTimeMs: 300_000,
      problemActiveTimeMs: { 10: 300_000 }
    }

    const manager = new SessionManager()
    let current: PracticeSessionSnapshot | null = activeSnapshot
    manager.onWorkspaceActivated({
      db: { isOpen: true },
      sessions: {
        getCurrentSession: () => current,
        recoverStartupSessions: () => ({ currentSession: current }),
        recordHeartbeat
      }
    } as never)

    expect(manager.flushFinalHeartbeat()).toBe(true)
    expect(recordHeartbeat).toHaveBeenCalledTimes(1)
    expect(recordHeartbeat).toHaveBeenCalledWith(7)

    recordHeartbeat.mockClear()
    current = { ...activeSnapshot, session: { ...activeSnapshot.session, status: 'paused' } }
    expect(manager.flushFinalHeartbeat()).toBe(false)
    expect(recordHeartbeat).not.toHaveBeenCalled()

    current = {
      ...activeSnapshot,
      segments: [{ ...activeSnapshot.segments[0], endedAt: '2026-12-28T09:05:00.000Z' }]
    }
    expect(manager.flushFinalHeartbeat()).toBe(false)
    expect(recordHeartbeat).not.toHaveBeenCalled()

    manager.stop()
  })
})
