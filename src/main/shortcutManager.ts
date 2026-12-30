import { validateShortcutAccelerator } from '../core'

export interface ShortcutRegistrar {
  register: (accelerator: string, callback: () => void) => boolean
  unregister: (accelerator: string) => void
}

export interface ShortcutApplyResult {
  ok: boolean
  displayAccelerator: string
  registered: boolean
  error: string | null
}

/**
 * Manages a single global shortcut registration (pause/resume practice session).
 * Uses an injectable registrar so validation and failure paths can be unit tested without Electron.
 */
export class ShortcutManager {
  private readonly registrar: ShortcutRegistrar
  private readonly onTrigger: () => void
  private registeredElectronAccelerator: string | null = null
  private currentDisplayAccelerator = ''
  private lastError: string | null = null

  constructor(registrar: ShortcutRegistrar, onTrigger: () => void) {
    this.registrar = registrar
    this.onTrigger = onTrigger
  }

  getStatus(): {
    displayAccelerator: string
    registered: boolean
    error: string | null
  } {
    return {
      displayAccelerator: this.currentDisplayAccelerator,
      registered: this.registeredElectronAccelerator !== null,
      error: this.lastError
    }
  }

  /**
   * Validates and registers a new accelerator, cleanly unregistering the previous one.
   * Never throws on invalid or already-taken shortcuts; returns a readable error for Settings.
   */
  apply(rawAccelerator: string): ShortcutApplyResult {
    const validation = validateShortcutAccelerator(rawAccelerator)
    if (!validation.valid) {
      this.unregister()
      this.currentDisplayAccelerator = validation.displayAccelerator
      this.lastError = validation.error ?? 'Invalid shortcut.'
      return {
        ok: false,
        displayAccelerator: this.currentDisplayAccelerator,
        registered: false,
        error: this.lastError
      }
    }

    // Unregister the previous accelerator before claiming the new one.
    if (this.registeredElectronAccelerator !== null) {
      try {
        this.registrar.unregister(this.registeredElectronAccelerator)
      } catch {
        // Best-effort unregister.
      }
      this.registeredElectronAccelerator = null
    }

    this.currentDisplayAccelerator = validation.displayAccelerator
    let succeeded: boolean
    try {
      succeeded = this.registrar.register(validation.electronAccelerator, () => {
        this.onTrigger()
      })
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err)
      this.lastError = `Could not register "${validation.displayAccelerator}": ${detail}`
      return {
        ok: false,
        displayAccelerator: validation.displayAccelerator,
        registered: false,
        error: this.lastError
      }
    }

    if (!succeeded) {
      this.lastError = `Shortcut "${validation.displayAccelerator}" is already in use by another app or unavailable.`
      return {
        ok: false,
        displayAccelerator: validation.displayAccelerator,
        registered: false,
        error: this.lastError
      }
    }

    this.registeredElectronAccelerator = validation.electronAccelerator
    this.lastError = null
    return {
      ok: true,
      displayAccelerator: validation.displayAccelerator,
      registered: true,
      error: null
    }
  }

  unregister(): void {
    if (this.registeredElectronAccelerator !== null) {
      try {
        this.registrar.unregister(this.registeredElectronAccelerator)
      } catch {
        // Best-effort unregister on quit/change.
      }
      this.registeredElectronAccelerator = null
    }
  }
}
