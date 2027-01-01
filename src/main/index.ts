import { app, BrowserWindow, globalShortcut, Menu, powerMonitor, session, shell } from 'electron'
import { basename, join, resolve } from 'path'
import { pathToFileURL } from 'url'
import { electronApp, is, optimizer } from '@electron-toolkit/utils'
import icon from '../../resources/icon.png?asset'
import { IPC_CHANNELS, isAllowedExternalUrl } from '../shared/ipc'
import { getReminderPracticeStatus } from '../database'
import { buildContentSecurityPolicy } from './csp'
import { registerIpcHandlers } from './ipc'
import { OverlayManager } from './overlayManager'
import { shouldQuitOnMainWindowClose } from './quitPolicy'
import { ReminderService } from './reminderService'
import { flushSettingsWrites, readOverlaySettings } from './settings'
import { ShortcutManager } from './shortcutManager'
import { enforceSingleInstance } from './singleInstance'
import { UpdaterService } from './updater'
import { APP_USER_DATA_DIR_NAME, resolveUserDataPath } from './userDataPath'
import { applyPackagedWindowHardening } from './windowHardening'
import { WorkspaceDbManager } from './workspaceDbManager'

let workspaceDbManager: WorkspaceDbManager | null = null
let mainWindowRef: BrowserWindow | null = null
let overlayManager: OverlayManager | null = null
let shortcutManager: ShortcutManager | null = null
let updaterService: UpdaterService | null = null
let reminderService: ReminderService | null = null
let isFlushedForQuit = false
let quitFlushPromise: Promise<void> | null = null

async function flushAndCloseForQuit(): Promise<void> {
  if (isFlushedForQuit) {
    return
  }
  if (quitFlushPromise) {
    await quitFlushPromise
    return
  }
  quitFlushPromise = (async () => {
    reminderService?.dispose()
    shortcutManager?.unregister()
    overlayManager?.destroy()
    workspaceDbManager?.getSessionManager().flushFinalHeartbeat()
    workspaceDbManager?.getSessionManager().stop()
    try {
      await flushSettingsWrites()
    } catch {
      // Best-effort flush on quit.
    }
    try {
      await workspaceDbManager?.closeAsync()
    } catch {
      // Best-effort DB close on quit.
    }
    isFlushedForQuit = true
  })()
  await quitFlushPromise
}

// Pin app name and userData so dev and packaged builds share %APPDATA%\codeforces-companion.
// COMPANION_USER_DATA remains the sole override for isolated tests and smoke runs.
const companionUserDataOverride = process.env['COMPANION_USER_DATA']?.trim()
app.setName(APP_USER_DATA_DIR_NAME)
if (process.platform === 'win32') {
  // Set early at startup so Windows toast notifications show the app name and icon in packaged builds.
  app.setAppUserModelId('com.codeforcescompanion.app')
}
const resolvedUserDataDir = resolveUserDataPath({
  appDataDir: app.getPath('appData'),
  override: companionUserDataOverride
})
app.setPath('userData', resolvedUserDataDir)

if (
  !companionUserDataOverride &&
  basename(resolvedUserDataDir).toLowerCase() !== APP_USER_DATA_DIR_NAME
) {
  console.warn(
    `[startup] Unexpected userData folder name "${basename(resolvedUserDataDir)}"; expected "${APP_USER_DATA_DIR_NAME}".`
  )
}

// Enforce single instance so two processes never open the same SQLite database simultaneously.
const gotSingleInstanceLock = enforceSingleInstance(app, () => mainWindowRef)

function applyContentSecurityPolicy(): void {
  const csp = buildContentSecurityPolicy({
    isDev: is.dev,
    devUrl: process.env['ELECTRON_RENDERER_URL']
  })

  // Applied on session.defaultSession so both the main window and overlay window receive the exact same CSP.
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [csp]
      }
    })
  })
}

function isAllowedAppNavigation(targetUrl: string, rendererHtmlPath: string): boolean {
  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (is.dev && devUrl) {
    try {
      return new URL(targetUrl).origin === new URL(devUrl).origin
    } catch {
      return false
    }
  }

  const expectedFileUrl = pathToFileURL(resolve(rendererHtmlPath)).href.toLowerCase()
  return targetUrl.toLowerCase().split('#')[0] === expectedFileUrl
}

function createWindow(): void {
  const rendererHtmlPath = join(__dirname, '../renderer/index.html')

  const mainWindow = new BrowserWindow({
    width: 1120,
    height: 760,
    minWidth: 820,
    minHeight: 560,
    show: false,
    autoHideMenuBar: true,
    title: 'Codeforces Companion',
    icon,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      devTools: !app.isPackaged
    }
  })
  mainWindowRef = mainWindow
  applyPackagedWindowHardening(mainWindow, app.isPackaged, { suppressContextMenu: true })
  mainWindow.on('closed', () => {
    if (mainWindowRef === mainWindow) {
      mainWindowRef = null
    }
    if (shouldQuitOnMainWindowClose(isFlushedForQuit)) {
      app.quit()
    }
  })

  mainWindow.on('ready-to-show', () => {
    mainWindow.show()
  })

  mainWindow.on('focus', () => {
    const manager = workspaceDbManager?.getReconcileManager()
    if (!manager) {
      return
    }
    void manager
      .runIfDue()
      .then((state) => {
        if (state && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send(IPC_CHANNELS.RECONCILE_UPDATED, state)
        }
      })
      .catch(() => {
        // Non-fatal if background focus reconciliation fails.
      })
  })

  mainWindow.webContents.setWindowOpenHandler((details) => {
    if (isAllowedExternalUrl(details.url)) {
      void shell.openExternal(details.url)
    }
    return { action: 'deny' }
  })

  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedAppNavigation(url, rendererHtmlPath)) {
      event.preventDefault()
    }
  })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    void mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    void mainWindow.loadFile(rendererHtmlPath)
  }
}

function openOrFocusMainWindow(): void {
  if (!mainWindowRef || mainWindowRef.isDestroyed()) {
    createWindow()
    return
  }
  if (mainWindowRef.isMinimized()) {
    mainWindowRef.restore()
  }
  mainWindowRef.show()
  mainWindowRef.focus()
}

function openOrFocusDashboard(): void {
  const sendNavigate = (win: BrowserWindow): void => {
    if (!win.isDestroyed()) {
      win.webContents.send(IPC_CHANNELS.REMINDERS_NAVIGATE_DASHBOARD)
    }
  }
  if (!mainWindowRef || mainWindowRef.isDestroyed()) {
    createWindow()
    const created = mainWindowRef
    if (created) {
      created.once('ready-to-show', () => sendNavigate(created))
    }
    return
  }
  openOrFocusMainWindow()
  sendNavigate(mainWindowRef)
}

const handlePowerResume = (): void => {
  void reminderService?.onSystemResume()
}

if (gotSingleInstanceLock) {
  app.whenReady().then(async () => {
    electronApp.setAppUserModelId('com.codeforcescompanion.app')
    if (app.isPackaged) {
      Menu.setApplicationMenu(null)
    }
    applyContentSecurityPolicy()

    const userDataDir = app.getPath('userData')
    workspaceDbManager = new WorkspaceDbManager(userDataDir, {
      appVersion: app.getVersion()
    })

    const handleTogglePause = (): {
      action: 'paused' | 'resumed' | 'recovery_blocked' | 'noop'
      snapshot: ReturnType<ReturnType<WorkspaceDbManager['getSessionManager']>['getCurrent']>
    } => {
      if (!workspaceDbManager) {
        return { action: 'noop', snapshot: null }
      }
      const result = workspaceDbManager.getSessionManager().togglePauseIfAllowed()
      if (result.action === 'recovery_blocked') {
        openOrFocusMainWindow()
      }
      return result
    }

    overlayManager = new OverlayManager({
      userDataDir,
      onOpenMain: openOrFocusMainWindow,
      onTogglePause: handleTogglePause
    })

    shortcutManager = new ShortcutManager(
      {
        register: (accel, cb) => globalShortcut.register(accel, cb),
        unregister: (accel) => globalShortcut.unregister(accel)
      },
      () => {
        handleTogglePause()
      }
    )

    workspaceDbManager.getSessionManager().setOnSessionChange((snapshot) => {
      overlayManager?.onSessionChanged(snapshot)
      if (mainWindowRef && !mainWindowRef.isDestroyed()) {
        mainWindowRef.webContents.send(IPC_CHANNELS.SESSION_UPDATED, snapshot)
      }
    })

    workspaceDbManager.getSessionManager().setOnReportDataChange(({ sessionId, affectedDates }) => {
      workspaceDbManager
        ?.getReportService()
        .scheduleRegenerateForSession(sessionId, affectedDates ?? [])
    })

    await workspaceDbManager.initializeOnStartup()

    updaterService = new UpdaterService({
      userDataDir,
      currentVersion: app.getVersion(),
      isPackaged: app.isPackaged,
      getCurrentSession: () => {
        if (!workspaceDbManager?.getDbContext()?.db.isOpen) {
          return null
        }
        return workspaceDbManager.getSessionManager().getCurrent()
      },
      hasOpenDatabase: () => Boolean(workspaceDbManager?.getDbContext()?.db.isOpen),
      createPreUpdateSnapshot: async () => {
        if (!workspaceDbManager?.getDbContext()?.db.isOpen) {
          return true
        }
        const snap = await workspaceDbManager.createSafetySnapshot('pre-update')
        return snap !== null
      },
      prepareForInstallQuit: flushAndCloseForQuit,
      onStateChange: (state) => {
        if (mainWindowRef && !mainWindowRef.isDestroyed()) {
          mainWindowRef.webContents.send(IPC_CHANNELS.UPDATES_STATE_CHANGED, state)
        }
      }
    })

    const overlaySettings = await readOverlaySettings(userDataDir)
    shortcutManager.apply(overlaySettings.pauseShortcut)
    overlayManager.setInitialSettings(overlaySettings)

    reminderService = new ReminderService({
      userDataDir,
      getPracticeStatus: () => {
        const dbContext = workspaceDbManager?.getDbContext()
        if (!dbContext || !dbContext.db.isOpen) {
          return { practisedToday: false, waitingAttemptedCount: 0 }
        }
        return getReminderPracticeStatus(dbContext)
      },
      onOpenDashboard: openOrFocusDashboard
    })
    powerMonitor.on('resume', handlePowerResume)

    registerIpcHandlers(workspaceDbManager, {
      overlayManager,
      shortcutManager,
      updaterService,
      reminderService,
      openMainWindow: openOrFocusMainWindow,
      togglePause: () => {
        handleTogglePause()
      },
      getMainWindowWebContentsId: () =>
        mainWindowRef && !mainWindowRef.isDestroyed() ? mainWindowRef.webContents.id : null,
      isPackaged: app.isPackaged,
      getDocumentsDir: () => app.getPath('documents'),
      relaunchApp: () => {
        app.relaunch()
        app.exit(0)
      },
      quitApp: () => {
        app.quit()
      }
    })

    if (!app.isPackaged) {
      app.on('browser-window-created', (_, window) => {
        optimizer.watchWindowShortcuts(window)
      })
    }

    createWindow()

    // Opt-in daily reminder scheduler runs only while the app process is alive.
    reminderService.start()

    // Non-blocking startup auto-check (throttled to 24h, silent on failure, no-op in dev).
    void updaterService.maybeAutoCheckOnStartup()

    app.on('activate', () => {
      if (!mainWindowRef || mainWindowRef.isDestroyed()) {
        createWindow()
      }
    })
  })
}

app.on('before-quit', (event) => {
  if (isFlushedForQuit) {
    return
  }
  event.preventDefault()
  void flushAndCloseForQuit().then(() => {
    app.quit()
  })
})

app.on('will-quit', () => {
  powerMonitor.removeListener('resume', handlePowerResume)
  reminderService?.dispose()
  reminderService = null
  updaterService?.dispose()
  updaterService = null
  shortcutManager?.unregister()
  globalShortcut.unregisterAll()
  shortcutManager = null
  overlayManager?.destroy()
  overlayManager = null
  workspaceDbManager?.close()
  workspaceDbManager = null
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})
