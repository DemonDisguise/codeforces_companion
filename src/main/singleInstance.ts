export interface SingleInstanceWindowLike {
  isDestroyed: () => boolean
  isMinimized: () => boolean
  restore: () => void
  show: () => void
  focus: () => void
}

export interface SingleInstanceAppLike {
  requestSingleInstanceLock: () => boolean
  quit: () => void
  on: (event: 'second-instance', listener: () => void) => void
}

/**
 * Acquires the single-instance lock for the app.
 * If another instance already holds it, calls `app.quit()` and returns false.
 */
export function enforceSingleInstance(
  appLike: SingleInstanceAppLike,
  getWindow: () => SingleInstanceWindowLike | null
): boolean {
  const acquired = appLike.requestSingleInstanceLock()
  if (!acquired) {
    appLike.quit()
    return false
  }

  appLike.on('second-instance', () => {
    const win = getWindow()
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) {
        win.restore()
      }
      win.show()
      win.focus()
    }
  })

  return true
}
