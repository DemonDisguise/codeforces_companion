import { describe, expect, it } from 'vitest'
import {
  buildUpdatedGitignoreContent,
  computeGitignoreProposal,
  getGitignoreManagedEntries,
  isOneDrivePath,
  normalizeReportsIgnoreEntry
} from '../src/core'
import { buildContextMenuTemplate } from '../src/main/windowHardening'
import { validateApplyGitignoreRequest } from '../src/shared/ipc'

describe('OneDrive path detection (spec §15)', () => {
  it('detects standard and named OneDrive folder segments case-insensitively', () => {
    expect(isOneDrivePath('C:\\Users\\rohit\\OneDrive\\Desktop\\Code\\DSA\\cf')).toBe(true)
    expect(isOneDrivePath('C:/Users/rohit/OneDrive - Personal/cf')).toBe(true)
    expect(isOneDrivePath('D:\\onedrive - contoso\\practice')).toBe(true)
    expect(isOneDrivePath('C:\\OneDrive\\cf')).toBe(true)
  })

  it('returns false for non-OneDrive paths and empty values', () => {
    expect(isOneDrivePath('C:\\Code\\DSA\\codeforces')).toBe(false)
    expect(isOneDrivePath('C:\\Users\\rohit\\MyOneDriveBackup\\cf')).toBe(false)
    expect(isOneDrivePath('')).toBe(false)
    expect(isOneDrivePath(null)).toBe(false)
    expect(isOneDrivePath(undefined)).toBe(false)
  })
})

describe('Minimal packaged context menu', () => {
  const baseFlags = {
    canUndo: false,
    canRedo: false,
    canCut: false,
    canCopy: false,
    canPaste: false,
    canDelete: false,
    canSelectAll: true,
    canEditRichly: false,
    canConfigureSpellChecker: false
  }

  it('returns null when neither editable nor text selected', () => {
    expect(
      buildContextMenuTemplate({
        isEditable: false,
        selectionText: '',
        editFlags: baseFlags
      })
    ).toBeNull()
  })

  it('shows only Copy and Select All for non-editable text selections', () => {
    const template = buildContextMenuTemplate({
      isEditable: false,
      selectionText: '1367B',
      editFlags: { ...baseFlags, canCopy: true, canSelectAll: true }
    })
    expect(template).toEqual([
      { role: 'copy', enabled: true },
      { role: 'selectAll', enabled: true }
    ])
  })

  it('shows Cut, Copy, Paste, Select All for editable fields respecting editFlags', () => {
    const template = buildContextMenuTemplate({
      isEditable: true,
      selectionText: 'abc',
      editFlags: { ...baseFlags, canCut: true, canCopy: true, canPaste: false, canSelectAll: true }
    })
    expect(template).toEqual([
      { role: 'cut', enabled: true },
      { role: 'copy', enabled: true },
      { role: 'paste', enabled: false },
      { type: 'separator' },
      { role: 'selectAll', enabled: true }
    ])
  })
})

describe('Custom reports folder in Git ignore proposal', () => {
  it('normalizes reports folder name and defaults to reports/', () => {
    expect(normalizeReportsIgnoreEntry(undefined)).toBe('reports/')
    expect(normalizeReportsIgnoreEntry('')).toBe('reports/')
    expect(normalizeReportsIgnoreEntry('daily-reports')).toBe('daily-reports/')
    expect(normalizeReportsIgnoreEntry('notes/sub')).toBe('reports/')
    expect(getGitignoreManagedEntries('daily-reports')).toEqual([
      '**/todo/',
      '**/attempted/',
      '**/later/',
      'daily-reports/'
    ])
  })

  it('proposes and detects the configured custom reports folder entry', () => {
    const proposal = computeGitignoreProposal('edu/\n', undefined, 'daily-reports')
    expect(proposal.reportsEntry).toBe('daily-reports/')
    expect(proposal.missingEntries).toContain('daily-reports/')
    expect(proposal.missingEntries).not.toContain('reports/')

    const updated = buildUpdatedGitignoreContent('edu/\n', ['daily-reports/'], 'daily-reports')
    expect(updated.content).toBe('edu/\ndaily-reports/\n')

    const after = computeGitignoreProposal(updated.content, undefined, 'daily-reports')
    expect(after.alreadyPresentEntries).toContain('daily-reports/')
    expect(after.missingEntries).not.toContain('daily-reports/')
  })

  it('validates custom directory entries in applyGitignore IPC payload', () => {
    expect(validateApplyGitignoreRequest({ entries: ['**/todo/', 'daily-reports/'] })).toEqual({
      entries: ['**/todo/', 'daily-reports/']
    })
    expect(() => validateApplyGitignoreRequest({ entries: ['../bad/'] })).toThrow()
    expect(() => validateApplyGitignoreRequest({ entries: ['no-slash'] })).toThrow()
  })
})
