import { GITIGNORE_MANAGED_ENTRIES, type GitignoreManagedEntry } from '../shared/browserSafe'

export { GITIGNORE_MANAGED_ENTRIES, type GitignoreManagedEntry }

export type GitignoreLineEnding = '\r\n' | '\n'

export interface GitignoreDiffLine {
  type: 'header' | 'context' | 'add' | 'note'
  text: string
}

export interface GitignoreProposal {
  hasGitignore: boolean
  lineEnding: 'CRLF' | 'LF'
  managedEntries: string[]
  reportsEntry: string
  missingEntries: string[]
  selectedMissingEntries: string[]
  alreadyPresentEntries: string[]
  needsUpdate: boolean
  diffLines: GitignoreDiffLine[]
  diffText: string
}

/**
 * Normalizes the configured reports folder name into a single `.gitignore`
 * directory entry (e.g. `'reports'` -> `'reports/'`).
 * Falls back to `'reports/'` when empty or invalid.
 */
export function normalizeReportsIgnoreEntry(reportsFolderName?: string | null): string {
  if (typeof reportsFolderName !== 'string') {
    return 'reports/'
  }
  const cleaned = reportsFolderName.trim().replace(/^[/\\]+|[/\\]+$/g, '')
  if (cleaned.length === 0 || cleaned.includes('/') || cleaned.includes('\\') || cleaned === '..') {
    return 'reports/'
  }
  return `${cleaned}/`
}

/**
 * Returns the managed `.gitignore` entries using the configured reports folder name.
 */
export function getGitignoreManagedEntries(reportsFolderName?: string | null): string[] {
  const reportsEntry = normalizeReportsIgnoreEntry(reportsFolderName)
  return ['**/todo/', '**/attempted/', '**/later/', reportsEntry]
}

function splitLinesPreservingContent(content: string): string[] {
  if (content.length === 0) {
    return []
  }
  const normalized = content.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  const lines = normalized.split('\n')
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop()
  }
  return lines
}

export function detectLineEnding(content: string | null): GitignoreLineEnding {
  if (content !== null && content.includes('\r\n')) {
    return '\r\n'
  }
  return '\n'
}

export function computeGitignoreProposal(
  existingContent: string | null,
  selectedEntries?: readonly string[],
  reportsFolderName?: string | null
): GitignoreProposal {
  const hasGitignore = existingContent !== null
  const eol = detectLineEnding(existingContent)
  const lineEnding: 'CRLF' | 'LF' = eol === '\r\n' ? 'CRLF' : 'LF'
  const reportsEntry = normalizeReportsIgnoreEntry(reportsFolderName)
  const managedEntries = getGitignoreManagedEntries(reportsFolderName)

  const existingLines = existingContent !== null ? splitLinesPreservingContent(existingContent) : []
  const existingEntrySet = new Set(
    existingLines
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith('#'))
  )

  const missingEntries: string[] = []
  const alreadyPresentEntries: string[] = []

  for (const entry of managedEntries) {
    if (existingEntrySet.has(entry)) {
      alreadyPresentEntries.push(entry)
    } else {
      missingEntries.push(entry)
    }
  }

  const selectedSet = selectedEntries ? new Set<string>(selectedEntries) : null
  const selectedMissingEntries = selectedSet
    ? missingEntries.filter((entry) => selectedSet.has(entry))
    : [...missingEntries]

  const needsUpdate = missingEntries.length > 0
  const diffLines: GitignoreDiffLine[] = []

  if (selectedMissingEntries.length > 0) {
    if (!hasGitignore) {
      diffLines.push({ type: 'header', text: '--- /dev/null' })
      diffLines.push({ type: 'header', text: '+++ .gitignore' })
      diffLines.push({
        type: 'header',
        text: `@@ -0,0 +1,${selectedMissingEntries.length} @@`
      })
    } else {
      const contextStart = Math.max(0, existingLines.length - 2)
      const contextLines = existingLines.slice(contextStart)
      const oldStart = contextLines.length > 0 ? contextStart + 1 : 1
      const oldCount = contextLines.length
      const newCount = oldCount + selectedMissingEntries.length

      diffLines.push({ type: 'header', text: '--- a/.gitignore' })
      diffLines.push({ type: 'header', text: '+++ b/.gitignore' })
      diffLines.push({
        type: 'header',
        text: `@@ -${oldStart},${oldCount} +${oldStart},${newCount} @@`
      })

      for (const line of contextLines) {
        diffLines.push({ type: 'context', text: ` ${line}` })
      }
      if (
        existingContent !== null &&
        existingContent.length > 0 &&
        !existingContent.endsWith('\n') &&
        !existingContent.endsWith('\r')
      ) {
        diffLines.push({ type: 'note', text: '\\ No newline at end of file' })
      }
    }

    for (const entry of selectedMissingEntries) {
      diffLines.push({ type: 'add', text: `+${entry}` })
    }
  }

  return {
    hasGitignore,
    lineEnding,
    managedEntries,
    reportsEntry,
    missingEntries,
    selectedMissingEntries,
    alreadyPresentEntries,
    needsUpdate,
    diffLines,
    diffText: diffLines.map((line) => line.text).join('\n')
  }
}

/**
 * Builds the updated `.gitignore` file contents by appending only missing
 * selected ignore entries while preserving existing content and line endings.
 */
export function buildUpdatedGitignoreContent(
  existingContent: string | null,
  selectedEntries?: readonly string[],
  reportsFolderName?: string | null
): {
  content: string
  proposal: GitignoreProposal
} {
  const proposal = computeGitignoreProposal(existingContent, selectedEntries, reportsFolderName)
  if (proposal.selectedMissingEntries.length === 0) {
    return {
      content: existingContent ?? '',
      proposal
    }
  }

  const eol = detectLineEnding(existingContent)
  const addition = `${proposal.selectedMissingEntries.join(eol)}${eol}`

  if (existingContent === null || existingContent.length === 0) {
    return {
      content: addition,
      proposal
    }
  }

  const hasTrailingNewline = existingContent.endsWith('\n') || existingContent.endsWith('\r')
  const separator = hasTrailingNewline ? '' : eol

  return {
    content: `${existingContent}${separator}${addition}`,
    proposal
  }
}
