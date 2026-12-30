import { join, resolve } from 'path'
import { describe, expect, it } from 'vitest'
import { PRODUCTION_CSP, toMetaCspPolicy } from '../src/main/csp'
import { decidePostDeleteAction } from '../src/main/devRestart'
import { APP_USER_DATA_DIR_NAME, resolveUserDataPath } from '../src/main/userDataPath'
import { isBlockedDevToolsShortcut } from '../src/main/windowHardening'

describe('S6.1 packaging helpers', () => {
  it('pins userData path to codeforces-companion when no override is set', () => {
    const appDataDir = 'C:\\Users\\Alice\\AppData\\Roaming'
    expect(resolveUserDataPath({ appDataDir })).toBe(join(appDataDir, APP_USER_DATA_DIR_NAME))
    expect(resolveUserDataPath({ appDataDir, override: '   ' })).toBe(
      join(appDataDir, 'codeforces-companion')
    )
  })

  it('uses COMPANION_USER_DATA override when provided', () => {
    const override = 'C:\\temp\\cf-smoke-userdata'
    expect(
      resolveUserDataPath({
        appDataDir: 'C:\\Users\\Alice\\AppData\\Roaming',
        override
      })
    ).toBe(resolve(override))
  })

  it('derives meta CSP from PRODUCTION_CSP by omitting only meta-ignored directives', () => {
    const policy =
      "default-src 'self'; script-src 'self'; frame-ancestors 'none'; report-uri /csp; sandbox allow-scripts; object-src 'none'"
    expect(toMetaCspPolicy(policy)).toBe("default-src 'self'; script-src 'self'; object-src 'none'")
    expect(toMetaCspPolicy(PRODUCTION_CSP)).toBe(PRODUCTION_CSP)
    expect(toMetaCspPolicy(PRODUCTION_CSP)).not.toContain('unsafe-eval')
    expect(toMetaCspPolicy(PRODUCTION_CSP)).not.toContain('unsafe-inline')
  })

  it('blocks DevTools shortcuts on keyDown and ignores unrelated keys', () => {
    const base = { type: 'keyDown', control: false, shift: false, alt: false, meta: false }
    expect(isBlockedDevToolsShortcut({ ...base, key: 'F12' })).toBe(true)
    expect(isBlockedDevToolsShortcut({ ...base, key: 'I', control: true, shift: true })).toBe(true)
    expect(isBlockedDevToolsShortcut({ ...base, key: 'i', control: true, shift: true })).toBe(true)
    expect(isBlockedDevToolsShortcut({ ...base, key: 'J', control: true, shift: true })).toBe(true)
    expect(isBlockedDevToolsShortcut({ ...base, key: 'C', control: true, shift: true })).toBe(true)
    expect(isBlockedDevToolsShortcut({ ...base, key: 'I', control: true, alt: true })).toBe(true)

    expect(isBlockedDevToolsShortcut({ ...base, type: 'keyUp', key: 'F12' })).toBe(false)
    expect(isBlockedDevToolsShortcut({ ...base, key: 'S' })).toBe(false)
    expect(isBlockedDevToolsShortcut({ ...base, key: 'C', control: true })).toBe(false)
    expect(isBlockedDevToolsShortcut({ ...base, key: 'I', control: true })).toBe(false)
  })

  it('packaged post-delete action chooses relaunch', () => {
    expect(decidePostDeleteAction({ isPackaged: true, backupPath: null }).action).toBe('relaunch')
  })
})
