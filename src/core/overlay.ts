import type { PracticeSessionSnapshot, SessionStatus } from './session'

export const OVERLAY_WIDTH = 124
export const OVERLAY_HEIGHT = 40
export const OVERLAY_DEFAULT_MARGIN = 24
export const OVERLAY_MIN_OPACITY = 0.25
export const OVERLAY_MAX_OPACITY = 1
export const DEFAULT_OVERLAY_OPACITY = 0.6
export const DEFAULT_PAUSE_SHORTCUT = 'Ctrl+Alt+P'
export const OVERLAY_OPACITY_PRESETS: readonly number[] = [0.4, 0.6, 0.8, 1]

export interface OverlaySize {
  width: number
  height: number
}

export interface OverlayPoint {
  x: number
  y: number
}

export interface OverlayDisplayBounds {
  x: number
  y: number
  width: number
  height: number
}

export interface OverlaySettings {
  x: number | null
  y: number | null
  opacity: number
  pinOverlay: boolean
  pauseShortcut: string
}

export interface OverlayVisibilityInput {
  sessionStatus: SessionStatus | null
  pinOverlay: boolean
  hiddenUntilNextEvent: boolean
}

export type OverlayTimerMode = 'problem' | 'session' | 'none'

export interface OverlayTimerPayload {
  hasSession: boolean
  status: SessionStatus | null
  needsRecoveryDecision: boolean
  mode: OverlayTimerMode
  /**
   * Exact sum of closed segments plus the open segment up to its lastSeenAt.
   * For active sessions with an open segment, live display computes:
   *   baseActiveTimeMs + max(0, nowMs - openSegmentLastSeenAtMs)
   * which never double counts because base stops at openSegmentLastSeenAtMs.
   */
  baseActiveTimeMs: number
  openSegmentLastSeenAt: string | null
  opacity: number
  pinOverlay: boolean
}

export interface AcceleratorValidationResult {
  valid: boolean
  /** Normalized human-friendly display form (e.g. Ctrl+Alt+P). */
  displayAccelerator: string
  /** Electron globalShortcut form (e.g. CommandOrControl+Alt+P). */
  electronAccelerator: string
  error: string | null
}

export function defaultOverlaySettings(): OverlaySettings {
  return {
    x: null,
    y: null,
    opacity: DEFAULT_OVERLAY_OPACITY,
    pinOverlay: false,
    pauseShortcut: DEFAULT_PAUSE_SHORTCUT
  }
}

export function clampOverlayOpacity(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return DEFAULT_OVERLAY_OPACITY
  }
  const clamped = Math.min(OVERLAY_MAX_OPACITY, Math.max(OVERLAY_MIN_OPACITY, raw))
  return Math.round(clamped * 100) / 100
}

/**
 * Visibility rule (spec 8.4):
 * - Hidden when user clicked Hide until next session start or Pin overlay toggle.
 * - Visible while a session is active or paused, or when Pin overlay is on.
 * - Hidden when no session exists (or ended) and not pinned.
 */
export function shouldOverlayBeVisible(input: OverlayVisibilityInput): boolean {
  if (input.hiddenUntilNextEvent) {
    return false
  }
  if (input.pinOverlay) {
    return true
  }
  return input.sessionStatus === 'active' || input.sessionStatus === 'paused'
}

function clampAxis(value: number, min: number, length: number, size: number): number {
  const max = Math.max(min, min + length - size)
  return Math.min(max, Math.max(min, Math.round(value)))
}

function distanceToRectSquared(x: number, y: number, rect: OverlayDisplayBounds): number {
  const clampedX = Math.min(rect.x + rect.width, Math.max(rect.x, x))
  const clampedY = Math.min(rect.y + rect.height, Math.max(rect.y, y))
  const dx = x - clampedX
  const dy = y - clampedY
  return dx * dx + dy * dy
}

function isRectIntersecting(
  pos: OverlayPoint,
  size: OverlaySize,
  bounds: OverlayDisplayBounds
): boolean {
  return (
    pos.x < bounds.x + bounds.width &&
    pos.x + size.width > bounds.x &&
    pos.y < bounds.y + bounds.height &&
    pos.y + size.height > bounds.y
  )
}

/**
 * Clamps an overlay window position to a currently connected display's workArea (in DIP coords).
 * Handles multiple monitors, removed monitors, DPI-scaled workAreas, and null saved position.
 */
export function clampOverlayPosition(
  pos: { x: number | null; y: number | null } | null,
  size: OverlaySize,
  displays: readonly OverlayDisplayBounds[],
  primaryDisplay?: OverlayDisplayBounds | null
): OverlayPoint {
  const safeSize: OverlaySize = {
    width: Math.max(1, Math.round(size.width)),
    height: Math.max(1, Math.round(size.height))
  }

  const validDisplays = displays.filter(
    (d) =>
      Number.isFinite(d.x) &&
      Number.isFinite(d.y) &&
      Number.isFinite(d.width) &&
      Number.isFinite(d.height) &&
      d.width > 0 &&
      d.height > 0
  )

  const fallbackDisplay: OverlayDisplayBounds =
    primaryDisplay &&
    Number.isFinite(primaryDisplay.x) &&
    Number.isFinite(primaryDisplay.y) &&
    primaryDisplay.width > 0 &&
    primaryDisplay.height > 0
      ? primaryDisplay
      : (validDisplays[0] ?? { x: 0, y: 0, width: 1280, height: 720 })

  const hasSavedPos =
    pos !== null &&
    typeof pos.x === 'number' &&
    Number.isFinite(pos.x) &&
    typeof pos.y === 'number' &&
    Number.isFinite(pos.y)

  if (!hasSavedPos) {
    return {
      x: clampAxis(
        fallbackDisplay.x + fallbackDisplay.width - safeSize.width - OVERLAY_DEFAULT_MARGIN,
        fallbackDisplay.x,
        fallbackDisplay.width,
        safeSize.width
      ),
      y: clampAxis(
        fallbackDisplay.y + fallbackDisplay.height - safeSize.height - OVERLAY_DEFAULT_MARGIN,
        fallbackDisplay.y,
        fallbackDisplay.height,
        safeSize.height
      )
    }
  }

  const saved: OverlayPoint = { x: pos.x as number, y: pos.y as number }

  // Prefer a display whose workArea actually contains the saved window center.
  const centerX = saved.x + safeSize.width / 2
  const centerY = saved.y + safeSize.height / 2
  let target = validDisplays.find(
    (d) => centerX >= d.x && centerX < d.x + d.width && centerY >= d.y && centerY < d.y + d.height
  )

  if (!target) {
    target = validDisplays.find((d) => isRectIntersecting(saved, safeSize, d))
  }

  if (!target && validDisplays.length > 0) {
    let best = validDisplays[0]
    let bestDist = distanceToRectSquared(centerX, centerY, best)
    for (let i = 1; i < validDisplays.length; i += 1) {
      const dist = distanceToRectSquared(centerX, centerY, validDisplays[i])
      if (dist < bestDist) {
        bestDist = dist
        best = validDisplays[i]
      }
    }
    target = best
  }

  const chosen = target ?? fallbackDisplay
  return {
    x: clampAxis(saved.x, chosen.x, chosen.width, safeSize.width),
    y: clampAxis(saved.y, chosen.y, chosen.height, safeSize.height)
  }
}

const MODIFIER_CANONICAL: Record<string, { display: string; electron: string }> = {
  ctrl: { display: 'Ctrl', electron: 'CommandOrControl' },
  control: { display: 'Ctrl', electron: 'CommandOrControl' },
  cmdorctrl: { display: 'Ctrl', electron: 'CommandOrControl' },
  commandorcontrol: { display: 'Ctrl', electron: 'CommandOrControl' },
  alt: { display: 'Alt', electron: 'Alt' },
  shift: { display: 'Shift', electron: 'Shift' },
  super: { display: 'Super', electron: 'Super' },
  meta: { display: 'Meta', electron: 'Super' }
}

const NAMED_KEYS: Record<string, string> = {
  space: 'Space',
  tab: 'Tab',
  enter: 'Enter',
  return: 'Enter',
  esc: 'Escape',
  escape: 'Escape',
  backspace: 'Backspace',
  delete: 'Delete',
  insert: 'Insert',
  home: 'Home',
  end: 'End',
  pageup: 'PageUp',
  pagedown: 'PageDown',
  up: 'Up',
  down: 'Down',
  left: 'Left',
  right: 'Right',
  plus: 'Plus',
  minus: '-',
  comma: ',',
  period: '.',
  slash: '/'
}

function normalizeKeyToken(raw: string): string | null {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return null
  const lower = trimmed.toLowerCase()
  if (NAMED_KEYS[lower]) {
    return NAMED_KEYS[lower]
  }
  if (/^f([1-9]|1[0-9]|2[0-4])$/.test(lower)) {
    return lower.toUpperCase()
  }
  if (/^[a-z0-9]$/.test(lower)) {
    return lower.toUpperCase()
  }
  if (/^[[\]\\;',./`\-=]$/.test(trimmed)) {
    return trimmed
  }
  return null
}

/**
 * Validates and normalizes an Electron global shortcut accelerator string.
 * Requires at least one modifier key plus exactly one non-modifier key.
 */
export function validateShortcutAccelerator(raw: unknown): AcceleratorValidationResult {
  if (typeof raw !== 'string') {
    return {
      valid: false,
      displayAccelerator: '',
      electronAccelerator: '',
      error: 'Shortcut must be a string such as Ctrl+Alt+P.'
    }
  }

  const trimmed = raw.trim()
  if (trimmed.length === 0) {
    return {
      valid: false,
      displayAccelerator: '',
      electronAccelerator: '',
      error: 'Enter a shortcut such as Ctrl+Alt+P.'
    }
  }

  const parts = trimmed
    .split('+')
    .map((p) => p.trim())
    .filter((p) => p.length > 0)

  if (parts.length < 2) {
    return {
      valid: false,
      displayAccelerator: trimmed,
      electronAccelerator: '',
      error: 'Include at least one modifier key (Ctrl, Alt, Shift) and a key, e.g. Ctrl+Alt+P.'
    }
  }

  const modifiersDisplay: string[] = []
  const modifiersElectron: string[] = []
  const seenModifiers = new Set<string>()
  let keyToken: string | null = null

  for (const part of parts) {
    const mod = MODIFIER_CANONICAL[part.toLowerCase()]
    if (mod) {
      if (!seenModifiers.has(mod.display)) {
        seenModifiers.add(mod.display)
        modifiersDisplay.push(mod.display)
        modifiersElectron.push(mod.electron)
      }
      continue
    }

    if (keyToken !== null) {
      return {
        valid: false,
        displayAccelerator: trimmed,
        electronAccelerator: '',
        error: `Only one main key is allowed (found "${keyToken}" and "${part}").`
      }
    }

    const normalizedKey = normalizeKeyToken(part)
    if (!normalizedKey) {
      return {
        valid: false,
        displayAccelerator: trimmed,
        electronAccelerator: '',
        error: `Unsupported key "${part}". Try letters, numbers, F1-F24, or Space.`
      }
    }
    keyToken = normalizedKey
  }

  if (modifiersDisplay.length === 0) {
    return {
      valid: false,
      displayAccelerator: trimmed,
      electronAccelerator: '',
      error: 'Include at least one modifier key (Ctrl, Alt, Shift).'
    }
  }

  if (keyToken === null) {
    return {
      valid: false,
      displayAccelerator: trimmed,
      electronAccelerator: '',
      error: 'Include a main key after the modifier (for example, Ctrl+Alt+P).'
    }
  }

  return {
    valid: true,
    displayAccelerator: [...modifiersDisplay, keyToken].join('+'),
    electronAccelerator: [...modifiersElectron, keyToken].join('+'),
    error: null
  }
}

/**
 * Pure helper computing the overlay timer payload from a session snapshot.
 *
 * When a problem is current (`currentProblemId !== null`), displays that problem's active time;
 * otherwise displays the session total active time.
 *
 * `baseActiveTimeMs` is the exact sum of closed segments plus the open segment up to its
 * `lastSeenAt` (matching `computeSessionActiveTimeMs` / `computeProblemActiveTimeMap`), so
 * `baseActiveTimeMs + max(0, nowMs - openSegmentLastSeenAtMs)` never double counts.
 */
export function computeOverlayTimerState(
  snapshot: PracticeSessionSnapshot | null,
  options: { opacity: number; pinOverlay: boolean }
): OverlayTimerPayload {
  const opacity = clampOverlayOpacity(options.opacity)
  const pinOverlay = Boolean(options.pinOverlay)

  if (!snapshot || snapshot.session.status === 'ended') {
    return {
      hasSession: false,
      status: null,
      needsRecoveryDecision: false,
      mode: 'none',
      baseActiveTimeMs: 0,
      openSegmentLastSeenAt: null,
      opacity,
      pinOverlay
    }
  }

  const currentProblemId = snapshot.session.currentProblemId
  const mode: OverlayTimerMode = currentProblemId !== null ? 'problem' : 'session'
  const baseActiveTimeMs =
    currentProblemId !== null
      ? (snapshot.problemActiveTimeMs[currentProblemId] ?? 0)
      : snapshot.totalActiveTimeMs

  let openSegmentLastSeenAt: string | null = null
  if (snapshot.session.status === 'active') {
    const openSegment = snapshot.segments.find(
      (seg) =>
        seg.endedAt === null && (currentProblemId === null || seg.problemId === currentProblemId)
    )
    openSegmentLastSeenAt = openSegment?.lastSeenAt ?? null
  }

  return {
    hasSession: true,
    status: snapshot.session.status,
    needsRecoveryDecision: snapshot.session.needsRecoveryDecision,
    mode,
    baseActiveTimeMs,
    openSegmentLastSeenAt,
    opacity,
    pinOverlay
  }
}

/**
 * Computes the displayed elapsed milliseconds from a pushed OverlayTimerPayload at `nowMs`.
 * Pure mirror of the overlay renderer's tick calculation.
 */
export function computeOverlayDisplayElapsedMs(
  payload: OverlayTimerPayload,
  nowMs: number
): number {
  let total = payload.baseActiveTimeMs
  if (payload.hasSession && payload.status === 'active' && payload.openSegmentLastSeenAt !== null) {
    const lastSeenMs = Date.parse(payload.openSegmentLastSeenAt)
    if (Number.isFinite(lastSeenMs) && nowMs > lastSeenMs) {
      total += nowMs - lastSeenMs
    }
  }
  return Math.max(0, total)
}
