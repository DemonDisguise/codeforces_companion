import { useMemo, useState } from 'react'
import type {
  ReconcileItem,
  ReconcileMovedItem,
  ReconcileNewFileItem
} from '../../../shared/browserSafe'
import { ClassifyDialog } from '../components/ClassifyDialog'
import { FocusTrapDialog } from '../components/FocusTrapDialog'
import type {
  ProblemListItem,
  ProblemStatus,
  ReconcileRevertPreview,
  ReconcileStatePayload,
  SyncSuggestionItem
} from '../../../shared/ipc'
import {
  getDefaultNewFileStatus,
  groupReconcileItems,
  NEW_FILE_GROUPING_THRESHOLD,
  type NewFileGroup
} from './reviewGrouping'

interface ReviewPageProps {
  reconcileState: ReconcileStatePayload
  onStateChange: (next: ReconcileStatePayload) => void
  syncSuggestions?: SyncSuggestionItem[]
  onSyncSuggestionsChange?: (next: SyncSuggestionItem[]) => void
  onProblemsChanged: () => void
}

const STATUS_LABELS: Record<ProblemStatus, string> = {
  todo: 'Todo',
  attempted: 'Attempted',
  later: 'Later',
  solved: 'Solved',
  unreviewed: 'Unreviewed'
}

function formatBannerHeadline(state: ReconcileStatePayload): string {
  if (state.movedCount > 0) {
    return `${state.movedCount} ${state.movedCount === 1 ? 'file' : 'files'} moved outside the app since last launch`
  }
  const parts: string[] = []
  if (state.newFileCount > 0) {
    parts.push(`${state.newFileCount} new ${state.newFileCount === 1 ? 'file' : 'files'}`)
  }
  if (state.missingCount > 0) {
    parts.push(`${state.missingCount} missing ${state.missingCount === 1 ? 'file' : 'files'}`)
  }
  if (state.cameBackCount > 0) {
    parts.push(`${state.cameBackCount} returned ${state.cameBackCount === 1 ? 'file' : 'files'}`)
  }
  if (state.conflictCount > 0) {
    parts.push(`${state.conflictCount} ${state.conflictCount === 1 ? 'conflict' : 'conflicts'}`)
  }
  return parts.length > 0
    ? `Workspace changes detected: ${parts.join(', ')}`
    : 'Workspace is in sync'
}

export function ReviewPage({
  reconcileState,
  onStateChange,
  syncSuggestions = [],
  onSyncSuggestionsChange,
  onProblemsChanged
}: ReviewPageProps): React.JSX.Element {
  const [busyId, setBusyId] = useState<string | null>(null)
  const [rescanning, setRescanning] = useState(false)
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const [newFileChoices, setNewFileChoices] = useState<Record<string, ProblemStatus>>({})
  const [solvedConfirmItem, setSolvedConfirmItem] = useState<{
    item: ReconcileMovedItem | ReconcileNewFileItem
    targetStatus: ProblemStatus
  } | null>(null)
  const [revertTarget, setRevertTarget] = useState<ReconcileMovedItem | null>(null)
  const [revertPreview, setRevertPreview] = useState<ReconcileRevertPreview | null>(null)
  const [revertBusy, setRevertBusy] = useState(false)
  const [copiedPath, setCopiedPath] = useState<string | null>(null)
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({})
  const [uncheckedIds, setUncheckedIds] = useState<Set<string>>(() => new Set())
  const [syncClassifyTarget, setSyncClassifyTarget] = useState<{
    problem: ProblemListItem
    initialStatus: 'solved' | 'attempted'
  } | null>(null)
  const [syncExpandedGroups, setSyncExpandedGroups] = useState<Record<string, boolean>>({})
  const [syncUncheckedIds, setSyncUncheckedIds] = useState<Set<string>>(() => new Set())
  const [syncBatchConfirm, setSyncBatchConfirm] = useState<{
    label: string
    items: SyncSuggestionItem[]
  } | null>(null)

  const groupedView = useMemo(
    () => groupReconcileItems(reconcileState.items),
    [reconcileState.items]
  )

  const actionableSyncSuggestions = useMemo(
    () => syncSuggestions.filter((item) => item.kind !== 'solved_no_ok_note'),
    [syncSuggestions]
  )
  const informationalSyncNotes = useMemo(
    () => syncSuggestions.filter((item) => item.kind === 'solved_no_ok_note'),
    [syncSuggestions]
  )
  const syncGrouped = actionableSyncSuggestions.length > NEW_FILE_GROUPING_THRESHOLD
  const syncGroups = useMemo(() => {
    if (!syncGrouped) return []
    const solved = actionableSyncSuggestions.filter((s) => s.kind === 'suggest_solved')
    const attempted = actionableSyncSuggestions.filter((s) => s.kind === 'suggest_attempted')
    const out: Array<{ key: string; label: string; items: SyncSuggestionItem[] }> = []
    if (solved.length > 0) {
      out.push({
        key: 'sync-group:solved',
        label: `Accepted on Codeforces — ${solved.length} ${solved.length === 1 ? 'problem' : 'problems'} — Solved`,
        items: solved
      })
    }
    if (attempted.length > 0) {
      out.push({
        key: 'sync-group:attempted',
        label: `Attempted on Codeforces — ${attempted.length} ${attempted.length === 1 ? 'problem' : 'problems'} — Attempted`,
        items: attempted
      })
    }
    return out
  }, [actionableSyncSuggestions, syncGrouped])

  const handleOpenSyncClassify = async (suggestion: SyncSuggestionItem): Promise<void> => {
    if (!suggestion.suggestedStatus) return
    setFeedback(null)
    try {
      const library = await window.companion.listProblems({ search: suggestion.displayId })
      const problem = library.problems.find((p) => p.id === suggestion.problemId)
      if (!problem) {
        setFeedback({ kind: 'error', text: `Problem ${suggestion.displayId} was not found.` })
        return
      }
      setSyncClassifyTarget({
        problem,
        initialStatus: suggestion.suggestedStatus === 'solved' ? 'solved' : 'attempted'
      })
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to open Classify dialog.'
      })
    }
  }

  const handleIgnoreSyncSuggestion = async (suggestion: SyncSuggestionItem): Promise<void> => {
    setBusyId(suggestion.suggestionId)
    setFeedback(null)
    try {
      const next = await window.companion.ignoreSyncSuggestion({
        problemKey: suggestion.problemKey,
        latestSubmissionId: suggestion.latestSubmissionId
      })
      onSyncSuggestionsChange?.(next)
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to ignore suggestion.'
      })
    } finally {
      setBusyId(null)
    }
  }

  const handleIgnoreSyncGroup = async (
    groupKey: string,
    items: SyncSuggestionItem[]
  ): Promise<void> => {
    setBusyId(groupKey)
    setFeedback(null)
    try {
      const next = await window.companion.ignoreSyncSuggestionsBatch({
        items: items.map((s) => ({
          problemKey: s.problemKey,
          latestSubmissionId: s.latestSubmissionId
        }))
      })
      onSyncSuggestionsChange?.(next)
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to ignore suggestions.'
      })
    } finally {
      setBusyId(null)
    }
  }

  const handleConfirmSyncBatch = async (): Promise<void> => {
    if (!syncBatchConfirm) return
    const items = syncBatchConfirm.items.filter((s) => s.suggestedStatus !== null)
    setSyncBatchConfirm(null)
    setBusyId('sync-batch')
    setFeedback(null)
    try {
      const res = await window.companion.applySyncSuggestionsBatch({
        items: items.map((s) => ({
          problemId: s.problemId,
          toStatus: s.suggestedStatus!
        }))
      })
      onSyncSuggestionsChange?.(res.suggestions)
      if (res.appliedCount > 0) {
        onProblemsChanged()
      }
      if (res.ok) {
        setFeedback({
          kind: 'ok',
          text: res.message ?? `Applied ${res.appliedCount} suggestions.`
        })
      } else {
        setFeedback({
          kind: 'error',
          text: res.error ?? `Applied ${res.appliedCount}, failed ${res.failedCount}.`
        })
      }
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to apply suggestions.'
      })
    } finally {
      setBusyId(null)
    }
  }

  const handleRevealFile = async (relPath: string): Promise<void> => {
    setFeedback(null)
    try {
      await window.companion.revealFile({ path: relPath })
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to reveal file in Explorer.'
      })
    }
  }

  const handleCopyPath = async (relPath: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(relPath)
      setCopiedPath(relPath)
      setTimeout(() => {
        setCopiedPath((prev) => (prev === relPath ? null : prev))
      }, 2000)
    } catch {
      setFeedback({ kind: 'error', text: 'Unable to copy path to clipboard.' })
    }
  }

  const handleRescan = async (): Promise<void> => {
    setRescanning(true)
    setFeedback(null)
    try {
      const result = await window.companion.runReconcile({ clearIgnored: true })
      onStateChange(result.state)
      setFeedback({
        kind: 'ok',
        text: `Rescan complete: ${result.changesSinceLastScan.summaryText}.`
      })
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to rescan workspace.'
      })
    } finally {
      setRescanning(false)
    }
  }

  const handleAccept = async (
    item: ReconcileItem,
    targetStatus?: ProblemStatus,
    confirmSolved = false
  ): Promise<void> => {
    if (
      !confirmSolved &&
      ((item.kind === 'moved_outside' &&
        item.requiresSolvedConfirmation &&
        (targetStatus ?? item.suggestedStatus) === 'solved') ||
        (item.kind === 'new_file' && item.diskLocation === 'root' && targetStatus === 'solved'))
    ) {
      setSolvedConfirmItem({
        item,
        targetStatus: 'solved'
      })
      return
    }

    setBusyId(item.itemId)
    setFeedback(null)
    try {
      const res = await window.companion.acceptReconcileItem({
        itemId: item.itemId,
        targetStatus,
        confirmSolved
      })
      onStateChange(res.state)
      if (res.ok) {
        setFeedback({ kind: 'ok', text: res.message ?? 'Reconciled item.' })
        onProblemsChanged()
      } else {
        setFeedback({ kind: 'error', text: res.error ?? 'Unable to accept item.' })
      }
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to accept item.'
      })
    } finally {
      setBusyId(null)
    }
  }

  const handleOpenRevert = async (item: ReconcileMovedItem): Promise<void> => {
    setRevertTarget(item)
    setRevertPreview(null)
    setFeedback(null)
    try {
      const preview = await window.companion.previewRevertReconcileItem({ itemId: item.itemId })
      setRevertPreview(preview)
    } catch (err) {
      setRevertPreview({
        ok: false,
        itemId: item.itemId,
        displayId: item.displayId,
        sourceRelPath: item.toRelPath,
        destinationRelPath: item.fromRelPath,
        sourceAbsPath: null,
        destinationAbsPath: null,
        collision: false,
        collidingPath: null,
        error: err instanceof Error ? err.message : 'Unable to preview revert move.'
      })
    }
  }

  const handleConfirmRevert = async (): Promise<void> => {
    if (!revertTarget) return
    setRevertBusy(true)
    setFeedback(null)
    try {
      const res = await window.companion.revertReconcileItem({ itemId: revertTarget.itemId })
      onStateChange(res.state)
      if (res.ok) {
        setRevertTarget(null)
        setRevertPreview(null)
        setFeedback({ kind: 'ok', text: res.message ?? 'Reverted file move.' })
        onProblemsChanged()
      } else {
        setRevertPreview((prev) =>
          prev
            ? {
                ...prev,
                ok: false,
                collision: res.collision,
                collidingPath: res.collidingPath,
                error: res.error
              }
            : prev
        )
      }
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to revert file move.'
      })
    } finally {
      setRevertBusy(false)
    }
  }

  const handleIgnore = async (itemId: string): Promise<void> => {
    setBusyId(itemId)
    setFeedback(null)
    try {
      const nextState = await window.companion.ignoreReconcileItem({ itemId })
      onStateChange(nextState)
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to ignore item.'
      })
    } finally {
      setBusyId(null)
    }
  }

  const handleToggleGroupExpanded = (groupKey: string): void => {
    setExpandedGroups((prev) => ({ ...prev, [groupKey]: !prev[groupKey] }))
  }

  const handleToggleGroupFile = (itemId: string): void => {
    setUncheckedIds((prev) => {
      const next = new Set(prev)
      if (next.has(itemId)) {
        next.delete(itemId)
      } else {
        next.add(itemId)
      }
      return next
    })
  }

  const handleAcceptGroup = async (group: NewFileGroup): Promise<void> => {
    const selectedItems = group.items.filter((item) => !uncheckedIds.has(item.itemId))
    if (selectedItems.length === 0) {
      setFeedback({ kind: 'error', text: 'Select at least one file in the group to accept.' })
      return
    }
    setBusyId(group.groupKey)
    setFeedback(null)
    try {
      const res = await window.companion.acceptReconcileBatch({
        items: selectedItems.map((item) => ({
          itemId: item.itemId,
          targetStatus: group.defaultStatus,
          confirmSolved: group.defaultStatus === 'solved'
        }))
      })
      onStateChange(res.state)
      if (res.acceptedCount > 0) {
        onProblemsChanged()
      }
      if (res.ok) {
        setFeedback({ kind: 'ok', text: res.message ?? `Accepted ${res.acceptedCount} files.` })
      } else {
        setFeedback({
          kind: 'error',
          text: res.error ?? `Accepted ${res.acceptedCount}, failed ${res.failedCount}.`
        })
      }
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to accept group.'
      })
    } finally {
      setBusyId(null)
    }
  }

  const handleIgnoreGroup = async (group: NewFileGroup): Promise<void> => {
    setBusyId(group.groupKey)
    setFeedback(null)
    try {
      const nextState = await window.companion.ignoreReconcileBatch({
        itemIds: group.items.map((item) => item.itemId)
      })
      onStateChange(nextState)
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to ignore group.'
      })
    } finally {
      setBusyId(null)
    }
  }

  return (
    <section className="page-container" aria-labelledby="review-page-title">
      <div className="problems-header">
        <div>
          <h1 id="review-page-title" className="page-title">
            Review
          </h1>
          <p className="page-subtitle">Reconcile files moved, added, or removed outside the app.</p>
        </div>
        <button
          type="button"
          className="btn"
          disabled={rescanning}
          onClick={() => void handleRescan()}
        >
          {rescanning ? 'Rescanning...' : 'Rescan'}
        </button>
      </div>

      {feedback ? (
        <p
          className={`status-message ${
            feedback.kind === 'error' ? 'status-message--error' : 'status-message--ok'
          }`}
          role={feedback.kind === 'error' ? 'alert' : 'status'}
        >
          {feedback.text}
        </p>
      ) : null}

      {reconcileState.totalCount > 0 ? (
        <div className="reconcile-banner" role="region" aria-label="Filesystem reconciliation">
          <div className="reconcile-banner-header">
            <div>
              <div className="reconcile-banner-title">{formatBannerHeadline(reconcileState)}</div>
              <div className="reconcile-banner-subtitle">
                Moved: {reconcileState.movedCount} · Missing: {reconcileState.missingCount} · New:{' '}
                {reconcileState.newFileCount} · Came back: {reconcileState.cameBackCount} ·
                Conflicts: {reconcileState.conflictCount}
              </div>
            </div>
          </div>

          <div className="reconcile-list">
            {groupedView.newFileGroups.map((group) => {
              const isBusy = busyId === group.groupKey
              const isExpanded = Boolean(expandedGroups[group.groupKey])
              const selectedCount = group.items.filter(
                (item) => !uncheckedIds.has(item.itemId)
              ).length
              return (
                <div key={group.groupKey} className="reconcile-item reconcile-item--group">
                  <div className="reconcile-group-top">
                    <div className="reconcile-item-main">
                      <div className="reconcile-item-title">
                        <strong>{group.label}</strong>
                        <span className={`chip chip--${group.defaultStatus}`}>
                          {STATUS_LABELS[group.defaultStatus]}
                        </span>
                      </div>
                      <div className="reconcile-item-paths">
                        <span>
                          {selectedCount} of {group.items.length} selected for import
                        </span>
                      </div>
                    </div>
                    <div className="reconcile-item-actions">
                      <button
                        type="button"
                        className="btn btn--primary btn--small"
                        disabled={isBusy || selectedCount === 0}
                        onClick={() => void handleAcceptGroup(group)}
                      >
                        Accept all ({selectedCount})
                      </button>
                      <button
                        type="button"
                        className="btn btn--small"
                        disabled={isBusy}
                        onClick={() => void handleIgnoreGroup(group)}
                      >
                        Ignore all
                      </button>
                      <button
                        type="button"
                        className="btn btn--small"
                        aria-expanded={isExpanded}
                        onClick={() => handleToggleGroupExpanded(group.groupKey)}
                      >
                        {isExpanded ? 'Hide files' : 'Show files'}
                      </button>
                    </div>
                  </div>
                  {isExpanded ? (
                    <div className="reconcile-group-files">
                      {group.items.map((item) => {
                        const checked = !uncheckedIds.has(item.itemId)
                        return (
                          <label key={item.itemId} className="reconcile-group-file-row">
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={isBusy}
                              onChange={() => handleToggleGroupFile(item.itemId)}
                            />
                            <strong>{item.displayId}</strong>
                            <span className="mono-path">{item.relPath}</span>
                          </label>
                        )
                      })}
                    </div>
                  ) : null}
                </div>
              )
            })}

            {groupedView.singleItems.map((item) => {
              const isBusy = busyId === item.itemId

              if (item.kind === 'moved_outside') {
                return (
                  <div key={item.itemId} className="reconcile-item">
                    <div className="reconcile-item-main">
                      <div className="reconcile-item-title">
                        <strong>{item.displayId}</strong>
                        <span className="chip chip--attempted">Moved outside the app</span>
                        {item.requiresSolvedConfirmation ? (
                          <span className="chip chip--solved">Solved?</span>
                        ) : null}
                      </div>
                      <div className="reconcile-item-paths mono-path">
                        <span>
                          Expected ({STATUS_LABELS[item.fromStatus]}): {item.fromRelPath}
                        </span>
                        <span>
                          Found (
                          {item.diskLocation === 'root' ? 'rating root' : `${item.diskLocation}/`}):{' '}
                          {item.toRelPath}
                        </span>
                      </div>
                    </div>
                    <div className="reconcile-item-actions">
                      {item.requiresSolvedConfirmation ? (
                        <>
                          <button
                            type="button"
                            className="btn btn--primary btn--small"
                            disabled={isBusy}
                            onClick={() => void handleAccept(item, 'solved', false)}
                          >
                            Accept as Solved?
                          </button>
                          <button
                            type="button"
                            className="btn btn--small"
                            disabled={isBusy}
                            onClick={() => void handleAccept(item, 'unreviewed', true)}
                          >
                            Accept as Unreviewed
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="btn btn--primary btn--small"
                          disabled={isBusy}
                          onClick={() => void handleAccept(item)}
                        >
                          Accept ({STATUS_LABELS[item.suggestedStatus]})
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn btn--small"
                        disabled={isBusy}
                        onClick={() => void handleOpenRevert(item)}
                      >
                        Revert
                      </button>
                      <button
                        type="button"
                        className="btn btn--small"
                        disabled={isBusy}
                        onClick={() => void handleIgnore(item.itemId)}
                      >
                        Ignore for now
                      </button>
                    </div>
                  </div>
                )
              }

              if (item.kind === 'missing') {
                return (
                  <div key={item.itemId} className="reconcile-item">
                    <div className="reconcile-item-main">
                      <div className="reconcile-item-title">
                        <strong>{item.displayId}</strong>
                        <span className="chip chip--later">Missing file</span>
                      </div>
                      <div className="reconcile-item-paths mono-path">
                        <span>Not found at: {item.expectedRelPath}</span>
                      </div>
                    </div>
                    <div className="reconcile-item-actions">
                      <button
                        type="button"
                        className="btn btn--primary btn--small"
                        disabled={isBusy}
                        onClick={() => void handleAccept(item)}
                      >
                        Accept (clear file link)
                      </button>
                      <button
                        type="button"
                        className="btn btn--small"
                        disabled={isBusy}
                        onClick={() => void handleIgnore(item.itemId)}
                      >
                        Ignore for now
                      </button>
                    </div>
                  </div>
                )
              }

              if (item.kind === 'new_file') {
                const chosenStatus = newFileChoices[item.itemId] ?? getDefaultNewFileStatus(item)
                return (
                  <div key={item.itemId} className="reconcile-item">
                    <div className="reconcile-item-main">
                      <div className="reconcile-item-title">
                        <strong>{item.displayId}</strong>
                        <span className="chip chip--todo">New untracked file</span>
                      </div>
                      <div className="reconcile-item-paths mono-path">
                        <span>{item.relPath}</span>
                      </div>
                    </div>
                    <div className="reconcile-item-actions">
                      {item.allowedStatuses.length > 1 ? (
                        <select
                          aria-label={`Import status for ${item.relPath}`}
                          className="select-control"
                          value={chosenStatus}
                          disabled={isBusy}
                          onChange={(e) =>
                            setNewFileChoices((prev) => ({
                              ...prev,
                              [item.itemId]: e.target.value as ProblemStatus
                            }))
                          }
                        >
                          {item.allowedStatuses.map((s) => (
                            <option key={s} value={s}>
                              {s === 'solved' && item.diskLocation === 'root'
                                ? 'Solved?'
                                : STATUS_LABELS[s]}
                            </option>
                          ))}
                        </select>
                      ) : null}
                      <button
                        type="button"
                        className="btn btn--primary btn--small"
                        disabled={isBusy}
                        onClick={() => void handleAccept(item, chosenStatus, false)}
                      >
                        Accept ({STATUS_LABELS[chosenStatus]})
                      </button>
                      <button
                        type="button"
                        className="btn btn--small"
                        disabled={isBusy}
                        onClick={() => void handleIgnore(item.itemId)}
                      >
                        Ignore for now
                      </button>
                    </div>
                  </div>
                )
              }

              if (item.kind === 'file_came_back') {
                return (
                  <div key={item.itemId} className="reconcile-item">
                    <div className="reconcile-item-main">
                      <div className="reconcile-item-title">
                        <strong>{item.displayId}</strong>
                        <span className="chip chip--attempted">File came back</span>
                      </div>
                      <div className="reconcile-item-paths mono-path">
                        <span>
                          Existing record: {STATUS_LABELS[item.existingStatus]} (no file linked)
                        </span>
                        <span>Found: {item.relPath}</span>
                      </div>
                    </div>
                    <div className="reconcile-item-actions">
                      <button
                        type="button"
                        className="btn btn--primary btn--small"
                        disabled={isBusy}
                        onClick={() => void handleAccept(item)}
                      >
                        Link file to existing record
                      </button>
                      <button
                        type="button"
                        className="btn btn--small"
                        disabled={isBusy}
                        onClick={() => void handleIgnore(item.itemId)}
                      >
                        Ignore for now
                      </button>
                    </div>
                  </div>
                )
              }

              return (
                <div key={item.itemId} className="reconcile-item reconcile-item--conflict">
                  <div className="reconcile-item-main">
                    <div className="reconcile-item-title">
                      <strong>{item.displayId}</strong>
                      <span className="chip chip--unreviewed">Conflict</span>
                    </div>
                    <div className="reconcile-item-paths">
                      <span>{item.message}</span>
                      {item.existingDbRelPath ? (
                        <span className="mono-path">
                          Database already tracks: {item.existingDbRelPath}
                          {item.existingDbStatus
                            ? ` (${STATUS_LABELS[item.existingDbStatus]})`
                            : ''}
                        </span>
                      ) : null}
                      {item.relPaths.map((relPath) => (
                        <div key={relPath} className="reconcile-conflict-file-row">
                          <span className="mono-path">{relPath}</span>
                          <div className="reconcile-item-actions">
                            <button
                              type="button"
                              className="btn btn--small"
                              onClick={() => void handleRevealFile(relPath)}
                            >
                              Reveal in Explorer
                            </button>
                            <button
                              type="button"
                              className="btn btn--small"
                              onClick={() => void handleCopyPath(relPath)}
                            >
                              {copiedPath === relPath ? 'Copied' : 'Copy path'}
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                  <div className="reconcile-item-actions">
                    <button
                      type="button"
                      className="btn btn--small"
                      disabled={isBusy}
                      onClick={() => void handleIgnore(item.itemId)}
                    >
                      Ignore for now
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      ) : (
        <div className="empty-panel">
          <h2 className="empty-panel-title">No filesystem discrepancies</h2>
          <p className="empty-panel-body">All tracked files match your library.</p>
        </div>
      )}

      {syncSuggestions.length > 0 ? (
        <div
          className="reconcile-banner"
          role="region"
          aria-label="Sync suggestions"
          style={{ marginTop: 16 }}
        >
          <div className="reconcile-banner-header">
            <div>
              <div className="reconcile-banner-title">
                Sync suggestions ({actionableSyncSuggestions.length} actionable
                {informationalSyncNotes.length > 0
                  ? `, ${informationalSyncNotes.length} notes`
                  : ''}
                )
              </div>
              <div className="reconcile-banner-subtitle">
                Derived from Codeforces submissions. Applying always uses the move engine with
                confirmation. Ignored items stay hidden until a newer submission arrives.
              </div>
            </div>
          </div>

          <div className="reconcile-list">
            {syncGrouped
              ? syncGroups.map((group) => {
                  const isExpanded = Boolean(syncExpandedGroups[group.key])
                  const selectedItems = group.items.filter(
                    (s) => !syncUncheckedIds.has(s.suggestionId)
                  )
                  const isBusy = busyId === group.key || busyId === 'sync-batch'
                  return (
                    <div key={group.key} className="reconcile-item reconcile-item--group">
                      <div className="reconcile-group-top">
                        <div className="reconcile-item-main">
                          <div className="reconcile-item-title">
                            <strong>{group.label}</strong>
                          </div>
                          <div className="reconcile-item-paths">
                            <span>
                              {selectedItems.length} of {group.items.length} selected
                            </span>
                          </div>
                        </div>
                        <div className="reconcile-item-actions">
                          <button
                            type="button"
                            className="btn btn--primary btn--small"
                            disabled={isBusy || selectedItems.length === 0}
                            onClick={() =>
                              setSyncBatchConfirm({ label: group.label, items: selectedItems })
                            }
                          >
                            Accept all ({selectedItems.length})
                          </button>
                          <button
                            type="button"
                            className="btn btn--small"
                            disabled={isBusy}
                            onClick={() => void handleIgnoreSyncGroup(group.key, group.items)}
                          >
                            Ignore all
                          </button>
                          <button
                            type="button"
                            className="btn btn--small"
                            aria-expanded={isExpanded}
                            onClick={() =>
                              setSyncExpandedGroups((prev) => ({
                                ...prev,
                                [group.key]: !prev[group.key]
                              }))
                            }
                          >
                            {isExpanded ? 'Hide problems' : 'Show problems'}
                          </button>
                        </div>
                      </div>
                      {isExpanded ? (
                        <div className="reconcile-group-files">
                          {group.items.map((item) => {
                            const checked = !syncUncheckedIds.has(item.suggestionId)
                            return (
                              <label key={item.suggestionId} className="reconcile-group-file-row">
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  disabled={isBusy}
                                  onChange={() =>
                                    setSyncUncheckedIds((prev) => {
                                      const next = new Set(prev)
                                      if (next.has(item.suggestionId)) {
                                        next.delete(item.suggestionId)
                                      } else {
                                        next.add(item.suggestionId)
                                      }
                                      return next
                                    })
                                  }
                                />
                                <strong>{item.displayId}</strong>
                                <span>{item.problemName ?? ''}</span>
                                <span className="mono-path">{item.relPath ?? 'no file yet'}</span>
                              </label>
                            )
                          })}
                        </div>
                      ) : null}
                    </div>
                  )
                })
              : actionableSyncSuggestions.map((suggestion) => {
                  const isBusy = busyId === suggestion.suggestionId
                  return (
                    <div key={suggestion.suggestionId} className="reconcile-item">
                      <div className="reconcile-item-main">
                        <div className="reconcile-item-title">
                          <strong>{suggestion.displayId}</strong>
                          {suggestion.problemName ? <span>{suggestion.problemName}</span> : null}
                          <span
                            className={`chip chip--${suggestion.suggestedStatus ?? 'unreviewed'}`}
                          >
                            {suggestion.kind === 'suggest_solved'
                              ? 'Suggest Solved'
                              : 'Suggest Attempted'}
                          </span>
                        </div>
                        <div className="reconcile-item-paths">
                          <span>{suggestion.message}</span>
                          <span className="mono-path">
                            Local: {STATUS_LABELS[suggestion.currentStatus]} ·{' '}
                            {suggestion.relPath ?? 'no file yet'}
                          </span>
                        </div>
                      </div>
                      <div className="reconcile-item-actions">
                        <button
                          type="button"
                          className="btn btn--primary btn--small"
                          disabled={isBusy}
                          onClick={() => void handleOpenSyncClassify(suggestion)}
                        >
                          {suggestion.kind === 'suggest_solved'
                            ? 'Mark Solved...'
                            : 'Mark Attempted...'}
                        </button>
                        <button
                          type="button"
                          className="btn btn--small"
                          disabled={isBusy}
                          onClick={() => void handleIgnoreSyncSuggestion(suggestion)}
                        >
                          Ignore
                        </button>
                      </div>
                    </div>
                  )
                })}

            {informationalSyncNotes.map((note) => {
              const isBusy = busyId === note.suggestionId
              return (
                <div key={note.suggestionId} className="reconcile-item">
                  <div className="reconcile-item-main">
                    <div className="reconcile-item-title">
                      <strong>{note.displayId}</strong>
                      {note.problemName ? <span>{note.problemName}</span> : null}
                      <span className="chip chip--later">Info only</span>
                    </div>
                    <div className="reconcile-item-paths">
                      <span>{note.message}</span>
                    </div>
                  </div>
                  <div className="reconcile-item-actions">
                    <button
                      type="button"
                      className="btn btn--small"
                      disabled={isBusy}
                      onClick={() => void handleIgnoreSyncSuggestion(note)}
                    >
                      Dismiss
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      ) : null}

      {syncClassifyTarget ? (
        <ClassifyDialog
          problem={syncClassifyTarget.problem}
          onClose={() => setSyncClassifyTarget(null)}
          onClassified={(_updated, message) => {
            setSyncClassifyTarget(null)
            setFeedback({ kind: 'ok', text: message })
            onProblemsChanged()
            void window.companion.getSyncSuggestions().then((next) => {
              onSyncSuggestionsChange?.(next)
            })
          }}
        />
      ) : null}

      {syncBatchConfirm ? (
        <FocusTrapDialog
          className="modal-backdrop"
          ariaLabelledBy="sync-batch-confirm-title"
          onClose={() => setSyncBatchConfirm(null)}
        >
          <div className="modal-card">
            <h2 id="sync-batch-confirm-title" className="modal-title">
              Apply {syncBatchConfirm.items.length} sync suggestions?
            </h2>
            <p className="page-subtitle">
              Each change runs through the move engine (no overwrites, journaled). Problems with
              collisions or locked files will be skipped and reported.
            </p>
            <div className="modal-actions">
              <button type="button" className="btn" onClick={() => setSyncBatchConfirm(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn btn--primary"
                onClick={() => void handleConfirmSyncBatch()}
              >
                Confirm & apply ({syncBatchConfirm.items.length})
              </button>
            </div>
          </div>
        </FocusTrapDialog>
      ) : null}

      {solvedConfirmItem ? (
        <FocusTrapDialog
          className="modal-backdrop"
          ariaLabelledBy="solved-confirm-title"
          onClose={() => setSolvedConfirmItem(null)}
        >
          <div className="modal-card">
            <h2 id="solved-confirm-title" className="modal-title">
              Confirm Solved status for {solvedConfirmItem.item.displayId}
            </h2>
            <p className="page-subtitle">
              This file is at the rating root, which is never assumed solved automatically. Confirm
              that you want to mark it as Solved.
            </p>
            <div className="modal-actions">
              <button type="button" className="btn" onClick={() => setSolvedConfirmItem(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn btn--primary"
                onClick={() => {
                  const target = solvedConfirmItem
                  setSolvedConfirmItem(null)
                  void handleAccept(target.item, target.targetStatus, true)
                }}
              >
                Confirm Solved
              </button>
            </div>
          </div>
        </FocusTrapDialog>
      ) : null}

      {revertTarget ? (
        <FocusTrapDialog
          className="modal-backdrop"
          ariaLabelledBy="revert-confirm-title"
          onClose={() => {
            setRevertTarget(null)
            setRevertPreview(null)
          }}
          disableEscape={revertBusy}
        >
          <div className="modal-card">
            <h2 id="revert-confirm-title" className="modal-title">
              Revert {revertTarget.displayId}
            </h2>
            <p className="page-subtitle">
              Move the file back to match its database status (
              {STATUS_LABELS[revertTarget.fromStatus]}).
            </p>
            {revertPreview ? (
              <>
                <div className="classify-paths">
                  <div className="classify-path-row">
                    <span className="classify-path-label">Source</span>
                    <span className="mono-path">
                      {revertPreview.sourceAbsPath ?? revertPreview.sourceRelPath}
                    </span>
                  </div>
                  <div className="classify-path-row">
                    <span className="classify-path-label">Destination</span>
                    <span className="mono-path">
                      {revertPreview.destinationAbsPath ?? revertPreview.destinationRelPath}
                    </span>
                  </div>
                </div>
                {revertPreview.error ? (
                  <p className="status-message status-message--error" role="alert">
                    {revertPreview.error}
                  </p>
                ) : null}
              </>
            ) : (
              <p className="page-subtitle">Checking move plan...</p>
            )}
            <div className="modal-actions">
              <button
                type="button"
                className="btn"
                disabled={revertBusy}
                onClick={() => {
                  setRevertTarget(null)
                  setRevertPreview(null)
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn--primary"
                disabled={revertBusy || !revertPreview || !revertPreview.ok}
                onClick={() => void handleConfirmRevert()}
              >
                {revertBusy ? 'Moving...' : 'Confirm revert'}
              </button>
            </div>
          </div>
        </FocusTrapDialog>
      ) : null}
    </section>
  )
}
