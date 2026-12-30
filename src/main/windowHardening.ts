import {
  Menu,
  type BrowserWindow,
  type ContextMenuParams,
  type Input,
  type MenuItemConstructorOptions
} from 'electron'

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

export type MinimalContextMenuParams = Pick<
  ContextMenuParams,
  'isEditable' | 'selectionText' | 'editFlags'
>

/**
 * Builds a minimal Cut / Copy / Paste / Select All context menu template
 * strictly for editable fields and text selections. Returns null when
 * no context menu should be shown. Never includes Inspect, Reload, or links.
 */
export function buildContextMenuTemplate(
  params: MinimalContextMenuParams
): MenuItemConstructorOptions[] | null {
  const hasSelection = params.selectionText.length > 0
  if (!params.isEditable && !hasSelection) {
    return null
  }

  const template: MenuItemConstructorOptions[] = []
  if (params.isEditable) {
    template.push(
      { role: 'cut', enabled: Boolean(params.editFlags.canCut) },
      { role: 'copy', enabled: Boolean(params.editFlags.canCopy) },
      { role: 'paste', enabled: Boolean(params.editFlags.canPaste) },
      { type: 'separator' },
      { role: 'selectAll', enabled: Boolean(params.editFlags.canSelectAll) }
    )
  } else {
    template.push(
      { role: 'copy', enabled: Boolean(params.editFlags.canCopy) },
      { role: 'selectAll', enabled: Boolean(params.editFlags.canSelectAll) }
    )
  }
  return template
}

export interface WindowHardeningOptions {
  /** Replace default browser context menu (no "Inspect" item) with minimal text/edit menu. Keep false for windows with their own menu. */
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
    win.webContents.on('context-menu', (event, params) => {
      event.preventDefault()
      const template = buildContextMenuTemplate(params)
      if (!template) {
        return
      }
      const menu = Menu.buildFromTemplate(template)
      menu.popup({ window: win })
    })
  }
}
