import { app, BrowserWindow, Menu, screen, shell } from 'electron'
import { join, resolve } from 'path'
import { pathToFileURL } from 'url'
import { is } from '@electron-toolkit/utils'
import {
  clampOverlayOpacity,
  clampOverlayPosition,
  computeOverlayTimerState,
  defaultOverlaySettings,
  OVERLAY_HEIGHT,
  OVERLAY_OPACITY_PRESETS,
  OVERLAY_WIDTH,
  shouldOverlayBeVisible,
  type OverlaySettings,
  type PracticeSessionSnapshot
} from '../core'
import { IPC_CHANNELS, isAllowedExternalUrl } from '../shared/ipc'
import { updateOverlaySettings } from './settings'
import { applyPackagedWindowHardening } from './windowHardening'

const POSITION_SAVE_DEBOUNCE_MS = 250

export interface OverlayTogglePauseResult {
  action: 'paused' | 'resumed' | 'recovery_blocked' | 'noop'
  snapshot: PracticeSessionSnapshot | null
}

export interface OverlayManagerOptions {
  userDataDir: string
  onOpenMain: () => void
  onTogglePause: () => OverlayTogglePauseResult
  onSettingsChanged?: (settings: OverlaySettings) => void
}

function isAllowedOverlayNavigation(targetUrl: string, overlayHtmlPath: string): boolean {
  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (is.dev && devUrl) {
    try {
      const target = new URL(targetUrl)
      const base = new URL(devUrl)
      return target.origin === base.origin
    } catch {
      return false
    }
  }

  const expectedFileUrl = pathToFileURL(resolve(overlayHtmlPath)).href.toLowerCase()
  return targetUrl.toLowerCase().split('#')[0] === expectedFileUrl
}

export class OverlayManager {
  private readonly userDataDir: string
  private readonly onOpenMain: () => void
  private readonly onTogglePause: () => OverlayTogglePauseResult
  private readonly onSettingsChanged?: (settings: OverlaySettings) => void
  private window: BrowserWindow | null = null
  private settings: OverlaySettings = defaultOverlaySettings()
  private currentSession: PracticeSessionSnapshot | null = null
  private hiddenUntilNextEvent = false
  private moveSaveTimer: NodeJS.Timeout | null = null
  private pendingMovePosition: { x: number; y: number } | null = null
  private isQuitting = false

  constructor(options: OverlayManagerOptions) {
    this.userDataDir = options.userDataDir
    this.onOpenMain = options.onOpenMain
    this.onTogglePause = options.onTogglePause
    this.onSettingsChanged = options.onSettingsChanged
  }

  getWebContentsId(): number | null {
    if (!this.window || this.window.isDestroyed()) {
      return null
    }
    return this.window.webContents.id
  }

  getSettings(): OverlaySettings {
    return { ...this.settings }
  }

  setInitialSettings(settings: OverlaySettings): void {
    this.settings = {
      ...settings,
      opacity: clampOverlayOpacity(settings.opacity)
    }
    this.applyVisibilityAndPush()
  }

  applySettings(settings: OverlaySettings, options: { pinChanged?: boolean } = {}): void {
    const pinChanged = options.pinChanged ?? settings.pinOverlay !== this.settings.pinOverlay
    this.settings = {
      ...settings,
      opacity: clampOverlayOpacity(settings.opacity)
    }
    if (pinChanged) {
      // Toggling Pin overlay clears any temporary Hide per spec.
      this.hiddenUntilNextEvent = false
    }
    if (this.window && !this.window.isDestroyed()) {
      this.window.setOpacity(this.settings.opacity)
    }
    this.applyVisibilityAndPush()
  }

  onSessionChanged(snapshot: PracticeSessionSnapshot | null): void {
    const prevStatus = this.currentSession?.session.status ?? null
    const nextStatus = snapshot?.session.status ?? null
    const prevSessionId = this.currentSession?.session.id ?? null
    const nextSessionId = snapshot?.session.id ?? null

    this.currentSession = snapshot

    // A newly started session (or switching to a different active session) clears temporary Hide.
    const startedNewSession =
      nextStatus === 'active' &&
      (prevStatus === null || prevStatus === 'ended' || prevSessionId !== nextSessionId)
    if (startedNewSession) {
      this.hiddenUntilNextEvent = false
    }

    this.applyVisibilityAndPush()
  }

  private ensureWindow(): BrowserWindow {
    if (this.window && !this.window.isDestroyed()) {
      return this.window
    }

    const displays = screen.getAllDisplays().map((d) => d.workArea)
    const primary = screen.getPrimaryDisplay().workArea
    const initialPos = clampOverlayPosition(
      { x: this.settings.x, y: this.settings.y },
      { width: OVERLAY_WIDTH, height: OVERLAY_HEIGHT },
      displays,
      primary
    )

    const overlayHtmlPath = join(__dirname, '../renderer/overlay.html')

    const win = new BrowserWindow({
      width: OVERLAY_WIDTH,
      height: OVERLAY_HEIGHT,
      x: initialPos.x,
      y: initialPos.y,
      frame: false,
      transparent: true,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      // Keep focusable so dragging via -webkit-app-region: drag works reliably on Windows;
      // always shown via showInactive() so it never steals focus from VS Code.
      focusable: true,
      show: false,
      hasShadow: false,
      alwaysOnTop: true,
      title: 'Codeforces Companion Timer',
      webPreferences: {
        preload: join(__dirname, '../preload/overlay.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        allowRunningInsecureContent: false,
        backgroundThrottling: false,
        devTools: !app.isPackaged
      }
    })
    applyPackagedWindowHardening(win, app.isPackaged, { suppressContextMenu: false })

    // On Windows, 'floating' maps to HWND_TOPMOST so the timer stays above a normal VS Code window.
    win.setAlwaysOnTop(true, 'floating')
    win.setOpacity(clampOverlayOpacity(this.settings.opacity))

    win.webContents.setWindowOpenHandler((details) => {
      if (isAllowedExternalUrl(details.url)) {
        void shell.openExternal(details.url)
      }
      return { action: 'deny' }
    })

    win.webContents.on('will-navigate', (event, url) => {
      if (!isAllowedOverlayNavigation(url, overlayHtmlPath)) {
        event.preventDefault()
      }
    })

    win.webContents.on('context-menu', (event) => {
      event.preventDefault()
      this.showContextMenu(win)
    })

    win.webContents.on('did-finish-load', () => {
      this.pushState()
    })

    win.on('move', () => {
      if (this.isQuitting || win.isDestroyed()) {
        return
      }
      const [x, y] = win.getPosition()
      this.scheduleSavePosition(x, y)
    })

    win.on('closed', () => {
      if (this.window === win) {
        this.window = null
      }
    })

    if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
      const base = process.env['ELECTRON_RENDERER_URL'].replace(/\/+$/, '')
      void win.loadURL(`${base}/overlay.html`)
    } else {
      void win.loadFile(overlayHtmlPath)
    }

    this.window = win
    return win
  }

  private scheduleSavePosition(x: number, y: number): void {
    this.settings = { ...this.settings, x: Math.round(x), y: Math.round(y) }
    this.pendingMovePosition = { x: Math.round(x), y: Math.round(y) }
    if (this.moveSaveTimer !== null) {
      clearTimeout(this.moveSaveTimer)
    }
    this.moveSaveTimer = setTimeout(() => {
      this.flushPendingPosition()
    }, POSITION_SAVE_DEBOUNCE_MS)
  }

  private flushPendingPosition(): void {
    if (this.moveSaveTimer !== null) {
      clearTimeout(this.moveSaveTimer)
      this.moveSaveTimer = null
    }
    const pos = this.pendingMovePosition
    this.pendingMovePosition = null
    if (!pos) {
      return
    }
    void updateOverlaySettings(this.userDataDir, { x: pos.x, y: pos.y }).catch(() => {
      // Non-fatal; settings queue logs/preserves existing file.
    })
  }

  private showContextMenu(win: BrowserWindow): void {
    const status = this.currentSession?.session.status ?? null
    const hasActiveOrPaused = status === 'active' || status === 'paused'
    const needsRecovery = this.currentSession?.session.needsRecoveryDecision === true
    const pauseLabel =
      status === 'paused' ? (needsRecovery ? 'Resume (needs recovery)' : 'Resume') : 'Pause'

    const menu = Menu.buildFromTemplate([
      {
        label: pauseLabel,
        enabled: hasActiveOrPaused && !needsRecovery,
        click: () => {
          this.onTogglePause()
        }
      },
      {
        label: 'Open main window',
        click: () => {
          this.onOpenMain()
        }
      },
      { type: 'separator' },
      {
        label: 'Opacity',
        submenu: OVERLAY_OPACITY_PRESETS.map((preset) => ({
          label: `${Math.round(preset * 100)}%`,
          type: 'radio' as const,
          checked: Math.abs(this.settings.opacity - preset) < 0.01,
          click: () => {
            void updateOverlaySettings(this.userDataDir, { opacity: preset })
              .then((updated) => {
                this.applySettings(updated)
                this.onSettingsChanged?.(updated)
              })
              .catch(() => {
                // Ignore transient write errors.
              })
          }
        }))
      },
      { type: 'separator' },
      {
        label: 'Hide',
        click: () => {
          this.hiddenUntilNextEvent = true
          this.applyVisibilityAndPush()
        }
      }
    ])

    menu.popup({ window: win })
  }

  private applyVisibilityAndPush(): void {
    const visible = shouldOverlayBeVisible({
      sessionStatus: this.currentSession?.session.status ?? null,
      pinOverlay: this.settings.pinOverlay,
      hiddenUntilNextEvent: this.hiddenUntilNextEvent
    })

    if (visible) {
      const win = this.ensureWindow()
      if (!win.isVisible()) {
        // showInactive ensures the overlay never steals focus from VS Code.
        win.showInactive()
      }
      this.pushState()
    } else if (this.window && !this.window.isDestroyed()) {
      this.window.hide()
      this.pushState()
    }
  }

  private pushState(): void {
    if (!this.window || this.window.isDestroyed()) {
      return
    }
    const payload = computeOverlayTimerState(this.currentSession, {
      opacity: this.settings.opacity,
      pinOverlay: this.settings.pinOverlay
    })
    this.window.webContents.send(IPC_CHANNELS.OVERLAY_STATE, payload)
  }

  destroy(): void {
    this.isQuitting = true
    this.flushPendingPosition()
    if (this.window && !this.window.isDestroyed()) {
      this.window.destroy()
    }
    this.window = null
  }
}
