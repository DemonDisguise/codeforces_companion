import type { BrowserWindow, Input } from 'electron'

/**
 * Returns true for keyboard shortcuts that open DevTools or element inspection.
 * Blocks: F12, Ctrl+Shift+I, Ctrl+Shift+J, Ctrl+Shift+C, Ctrl+Alt+I.
 */
export function isBlockedDevToolsShortcut(
  input: Pick<Input, 'type' | 'key' | 'control' | 'shift' | 'alt' | 'meta'>
): boolean {
  if (input.type !== 'keyDown') {
    return false
  }
  const key = input.key.toUpperCase()
  if (key === 'F12') {
    return true
  }
  const ctrl = input.control || input.meta
  if (ctrl && input.shift && (key === 'I' || key === 'J' || key === 'C')) {
    return true
  }
  if (ctrl && input.alt && key === 'I') {
    return true
  }
  return false
}

export interface WindowHardeningOptions {
  /** Prevent default browser context menu (no "Inspect" item). Keep false for windows with their own menu. */
  suppressContextMenu: boolean
}

/**
 * Applies deterrence-level inspection lockdown when running as a packaged build.
 * Dev builds (npm run dev) are untouched so DevTools remain available.
 */
export function applyPackagedWindowHardening(
  win: BrowserWindow,
  isPackaged: boolean,
  options: WindowHardeningOptions
): void {
  if (!isPackaged) {
    return
  }

  win.webContents.on('before-input-event', (event, input) => {
    if (isBlockedDevToolsShortcut(input)) {
      event.preventDefault()
    }
  })

  if (options.suppressContextMenu) {
    win.webContents.on('context-menu', (event) => {
      event.preventDefault()
    })
  }
}
