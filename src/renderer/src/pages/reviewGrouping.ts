import type { ReconcileItem, ReconcileNewFileItem } from '../../../shared/browserSafe'
import type { ProblemStatus, ReconcileStatePayload } from '../../../shared/ipc'

export const NEW_FILE_GROUPING_THRESHOLD = 10

export const REVIEW_STATUS_LABELS: Record<ProblemStatus, string> = {
  todo: 'Todo',
  attempted: 'Attempted',
  later: 'Later',
  solved: 'Solved',
  unreviewed: 'Unreviewed'
}

export interface NewFileGroup {
  groupKey: string
  folderLabel: string
  defaultStatus: ProblemStatus
  label: string
  items: ReconcileNewFileItem[]
}

export interface GroupedReconcileView {
  grouped: boolean
  newFileGroups: NewFileGroup[]
  singleItems: ReconcileItem[]
}

export function getDefaultNewFileStatus(item: ReconcileNewFileItem): ProblemStatus {
  if (!item.isParsed) {
    return 'unreviewed'
  }
  switch (item.diskLocation) {
    case 'todo':
      return 'todo'
    case 'attempted':
      return 'attempted'
    case 'later':
      return 'later'
    case 'root':
      return 'solved'
  }
}

export function groupReconcileItems(items: readonly ReconcileItem[]): GroupedReconcileView {
  const newFileItems = items.filter(
    (item): item is ReconcileNewFileItem => item.kind === 'new_file'
  )
  const otherItems = items.filter((item) => item.kind !== 'new_file')

  if (newFileItems.length <= NEW_FILE_GROUPING_THRESHOLD) {
    return {
      grouped: false,
      newFileGroups: [],
      singleItems: [...items]
    }
  }

  const byKey = new Map<
    string,
    { folderLabel: string; defaultStatus: ProblemStatus; items: ReconcileNewFileItem[] }
  >()

  for (const item of newFileItems) {
    const ratingFolder = item.relPath.split('/')[0] || 'workspace'
    const folderLabel =
      item.diskLocation === 'root' ? `${ratingFolder} root` : `${ratingFolder}/${item.diskLocation}`
    const defaultStatus = getDefaultNewFileStatus(item)
    const groupKey = `${folderLabel}::${defaultStatus}`
    const existing = byKey.get(groupKey)
    if (existing) {
      existing.items.push(item)
    } else {
      byKey.set(groupKey, { folderLabel, defaultStatus, items: [item] })
    }
  }

  const newFileGroups: NewFileGroup[] = Array.from(byKey.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([groupKey, group]) => ({
      groupKey,
      folderLabel: group.folderLabel,
      defaultStatus: group.defaultStatus,
      label: `${group.folderLabel} - ${group.items.length} ${group.items.length === 1 ? 'file' : 'files'} - ${REVIEW_STATUS_LABELS[group.defaultStatus]}`,
      items: group.items
    }))

  return {
    grouped: true,
    newFileGroups,
    singleItems: otherItems
  }
}

export function getReviewBadgeCount(state: ReconcileStatePayload): number {
  if (state.needsInitialImport) {
    return 0
  }
  const grouped = groupReconcileItems(state.items)
  return grouped.newFileGroups.length + grouped.singleItems.length
}
