import { readFileSync } from 'node:fs'
import path from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { HelpPage } from '../src/renderer/src/pages/HelpPage'
import { KEYBOARD_SHORTCUTS, PRACTICE_OUTCOME_SHORTCUT_HINT } from '../src/shared/shortcuts'

const ROOT = path.resolve(import.meta.dirname, '..')

function readRepoFile(relPath: string): string {
  return readFileSync(path.join(ROOT, relPath), 'utf8')
}

describe('Shared keyboard shortcuts', () => {
  it('defines handlers in code for every listed shortcut', () => {
    const appSource = readRepoFile('src/renderer/src/App.tsx')
    const practiceModelSource = readRepoFile('src/renderer/src/features/practice/practiceModel.ts')
    const practicePageSource = readRepoFile('src/renderer/src/pages/PracticePage.tsx')
    const overlaySource = readRepoFile('src/core/overlay.ts')
    const mainIndexSource = readRepoFile('src/main/index.ts')
    const dialogA11ySource = readRepoFile('src/renderer/src/hooks/useDialogA11y.ts')

    const checks: Record<string, () => boolean> = {
      'open-help': () =>
        appSource.includes("event.key === 'F1'") && appSource.includes("setActiveRoute('help')"),
      'practice-solved': () =>
        practiceModelSource.includes("case 's':") &&
        practicePageSource.includes('mapPracticeShortcutKey'),
      'practice-attempted': () =>
        practiceModelSource.includes("case 'a':") &&
        practicePageSource.includes('mapPracticeShortcutKey'),
      'practice-later': () =>
        practiceModelSource.includes("case 'l':") &&
        practicePageSource.includes('mapPracticeShortcutKey'),
      'practice-skip': () =>
        practiceModelSource.includes("case 'k':") &&
        practicePageSource.includes('mapPracticeShortcutKey'),
      'global-pause-toggle': () =>
        overlaySource.includes("DEFAULT_PAUSE_SHORTCUT = 'Ctrl+Alt+P'") &&
        mainIndexSource.includes('globalShortcut.register'),
      'dialog-close': () => dialogA11ySource.includes("event.key === 'Escape'"),
      'dialog-tab': () => dialogA11ySource.includes("event.key !== 'Tab'")
    }

    expect(KEYBOARD_SHORTCUTS.length).toBeGreaterThan(0)
    for (const entry of KEYBOARD_SHORTCUTS) {
      const check = checks[entry.id]
      expect(check, `Missing handler verification for shortcut "${entry.id}"`).toBeTypeOf(
        'function'
      )
      expect(check(), `Handler for shortcut "${entry.id}" (${entry.keys}) not found`).toBe(true)
    }

    expect(PRACTICE_OUTCOME_SHORTCUT_HINT).toBe('S · A · L · K')
  })
})

describe('Help page and sidebar navigation', () => {
  it('renders all required headings, TOC links, and shared shortcuts', () => {
    const html = renderToStaticMarkup(createElement(HelpPage))

    const requiredHeadings = [
      'Getting started',
      'Screens overview',
      'Practice session step by step',
      'Keyboard shortcuts',
      'Analytics',
      'Data and safety',
      'Updates',
      'Troubleshooting and FAQ'
    ]

    for (const heading of requiredHeadings) {
      expect(html).toContain(heading)
    }

    for (const shortcut of KEYBOARD_SHORTCUTS) {
      expect(html).toContain(shortcut.keys)
      expect(html).toContain(shortcut.description)
    }

    expect(html).toContain('https://github.com/DemonDisguise/codeforces_companion/issues')
    expect(html).not.toMatch(/AGENTS\.md|docs\//i)
  })

  it('places Help above Settings in the sidebar', () => {
    const sidebarSource = readRepoFile('src/renderer/src/components/Sidebar.tsx')
    const helpIndex = sidebarSource.indexOf("onSelectRoute('help')")
    const settingsIndex = sidebarSource.indexOf("onSelectRoute('settings')")
    expect(helpIndex).toBeGreaterThan(-1)
    expect(settingsIndex).toBeGreaterThan(-1)
    expect(helpIndex).toBeLessThan(settingsIndex)
  })
})

describe('Public repository docs', () => {
  it('do not reference private files', () => {
    for (const file of ['README.md', 'CONTRIBUTING.md', 'SECURITY.md']) {
      const content = readRepoFile(file)
      expect(content, `${file} must not mention AGENTS.md`).not.toContain('AGENTS.md')
      expect(content, `${file} must not link to docs/`).not.toMatch(/docs\//i)
    }
  })
})
