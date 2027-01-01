export interface KeyboardShortcutEntry {
  readonly id: string
  readonly keys: string
  readonly description: string
  readonly screen: string
}

/**
 * Single source of truth for keyboard shortcuts that exist in Codeforces Companion.
 * Update this list only alongside the real handler in the app.
 */
export const KEYBOARD_SHORTCUTS: readonly KeyboardShortcutEntry[] = [
  {
    id: 'open-help',
    keys: 'F1',
    description: 'Open the Help page',
    screen: 'Everywhere'
  },
  {
    id: 'practice-solved',
    keys: 'S',
    description: 'Mark the current problem as Solved',
    screen: 'Practice (running session)'
  },
  {
    id: 'practice-attempted',
    keys: 'A',
    description: 'Mark the current problem as Attempted',
    screen: 'Practice (running session)'
  },
  {
    id: 'practice-later',
    keys: 'L',
    description: 'Mark the current problem as Later',
    screen: 'Practice (running session)'
  },
  {
    id: 'practice-skip',
    keys: 'K',
    description: 'Skip the current problem (leaves status and file unchanged)',
    screen: 'Practice (running session)'
  },
  {
    id: 'global-pause-toggle',
    keys: 'Ctrl+Alt+P (default, configurable in Settings)',
    description: 'Pause or resume the active practice session from anywhere',
    screen: 'Global / Overlay'
  },
  {
    id: 'dialog-close',
    keys: 'Escape',
    description: 'Close the open dialog',
    screen: 'Dialogs'
  },
  {
    id: 'dialog-tab',
    keys: 'Tab / Shift+Tab',
    description: 'Move focus between controls (kept inside open dialogs)',
    screen: 'Dialogs / Everywhere'
  }
] as const

export const PRACTICE_OUTCOME_SHORTCUT_HINT = KEYBOARD_SHORTCUTS.filter((s) =>
  s.id.startsWith('practice-')
)
  .map((s) => s.keys)
  .join(' · ')
