export type ThemePreference = 'system' | 'light' | 'dark'

const THEME_STORAGE_KEY = 'cf-companion:theme'

function isThemePreference(value: string | null): value is ThemePreference {
  return value === 'system' || value === 'light' || value === 'dark'
}

export function getStoredTheme(): ThemePreference {
  try {
    const raw = window.localStorage.getItem(THEME_STORAGE_KEY)
    return isThemePreference(raw) ? raw : 'system'
  } catch {
    return 'system'
  }
}

export function applyTheme(theme: ThemePreference): void {
  document.documentElement.setAttribute('data-theme', theme)
}

export function setThemePreference(theme: ThemePreference): void {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, theme)
  } catch {
    // Ignore storage quota or sandbox errors
  }
  applyTheme(theme)
}

export function initTheme(): ThemePreference {
  const initial = getStoredTheme()
  applyTheme(initial)
  return initial
}
