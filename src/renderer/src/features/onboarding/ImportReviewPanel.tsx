import { useMemo, useState } from 'react'
import type { CommitImportResult, WorkspaceScanPayload } from '../../../../shared/ipc'
import {
  buildReviewGroups,
  getCommonAllowedImportStatuses,
  REVIEW_STATUS_OPTIONS,
  summarizeImportPlan,
  type ReviewStatus
} from './reviewModel'

interface ImportReviewPanelProps {
  workspacePath: string
  scanPayload: WorkspaceScanPayload
  decisions: Record<string, ReviewStatus>
  onChangeDecisions: React.Dispatch<React.SetStateAction<Record<string, ReviewStatus>>>
  onImportSuccess?: (result: CommitImportResult) => Promise<void> | void
  onContinue?: () => void
  onBack?: () => void
  backLabel?: string
  primaryActionLabel?: string
}

export function ImportReviewPanel({
  workspacePath,
  scanPayload,
  decisions,
  onChangeDecisions,
  onImportSuccess,
  onContinue,
  onBack,
  backLabel = 'Back',
  primaryActionLabel = 'Import all'
}: ImportReviewPanelProps): React.JSX.Element {
  const [reviewSearch, setReviewSearch] = useState('')
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(() => new Set())
  const [bulkSelectedTarget, setBulkSelectedTarget] = useState<ReviewStatus>('unreviewed')
  const [bulkUnreviewedTarget, setBulkUnreviewedTarget] = useState<ReviewStatus>('unreviewed')
  const [bulkFeedback, setBulkFeedback] = useState<string | null>(null)
  const [committing, setCommitting] = useState(false)
  const [commitError, setCommitError] = useState<string | null>(null)

  const reviewGroups = useMemo(() => buildReviewGroups(scanPayload.scan), [scanPayload])

  const filteredReviewGroups = useMemo(() => {
    const query = reviewSearch.trim().toLowerCase()
    if (!query) return reviewGroups
    return reviewGroups
      .map((group) => ({
        ...group,
        rows: group.rows.filter(
          (row) =>
            row.filename.toLowerCase().includes(query) ||
            row.detectedId.toLowerCase().includes(query) ||
            row.currentFolder.toLowerCase().includes(query) ||
            row.reason.toLowerCase().includes(query)
        )
      }))
      .filter((group) => group.rows.length > 0)
  }, [reviewGroups, reviewSearch])

  const importPlan = useMemo(
    () => summarizeImportPlan(reviewGroups, scanPayload.scan, decisions),
    [reviewGroups, scanPayload.scan, decisions]
  )

  const allReviewRows = useMemo(() => reviewGroups.flatMap((g) => g.rows), [reviewGroups])

  const selectedRows = useMemo(
    () => allReviewRows.filter((r) => selectedPaths.has(r.relativePath) && !r.isConflict),
    [allReviewRows, selectedPaths]
  )

  const selectedValidStatuses = useMemo(
    () => getCommonAllowedImportStatuses(selectedRows),
    [selectedRows]
  )

  const unreviewedRows = useMemo(
    () =>
      allReviewRows.filter(
        (r) => !r.isConflict && (decisions[r.relativePath] ?? r.suggestedStatus) === 'unreviewed'
      ),
    [allReviewRows, decisions]
  )

  const unreviewedValidStatuses = useMemo(
    () => getCommonAllowedImportStatuses(unreviewedRows),
    [unreviewedRows]
  )

  const effectiveBulkSelectedTarget = selectedValidStatuses.includes(bulkSelectedTarget)
    ? bulkSelectedTarget
    : (selectedValidStatuses[0] ?? 'unreviewed')

  const effectiveBulkUnreviewedTarget = unreviewedValidStatuses.includes(bulkUnreviewedTarget)
    ? bulkUnreviewedTarget
    : (unreviewedValidStatuses[0] ?? 'unreviewed')

  const selectedOnlyUnreviewed =
    selectedRows.length > 0 &&
    selectedValidStatuses.length === 1 &&
    selectedValidStatuses[0] === 'unreviewed'

  const handleRowDecision = (relativePath: string, status: ReviewStatus): void => {
    setBulkFeedback(null)
    onChangeDecisions((prev) => ({
      ...prev,
      [relativePath]: status
    }))
  }

  const handleGroupBulkSet = (rating: number, status: ReviewStatus): void => {
    const group = reviewGroups.find((g) => g.rating === rating)
    if (!group) return
    let updatedCount = 0
    onChangeDecisions((prev) => {
      const next = { ...prev }
      for (const row of group.rows) {
        if (!row.isConflict && row.allowedStatuses.includes(status)) {
          next[row.relativePath] = status
          updatedCount += 1
        }
      }
      return next
    })
    const label = REVIEW_STATUS_OPTIONS.find((o) => o.value === status)?.label ?? status
    setBulkFeedback(`Updated ${updatedCount} files in r_${rating} to ${label}.`)
  }

  const handleToggleRowSelected = (relativePath: string): void => {
    setSelectedPaths((prev) => {
      const next = new Set(prev)
      if (next.has(relativePath)) {
        next.delete(relativePath)
      } else {
        next.add(relativePath)
      }
      return next
    })
  }

  const handleToggleGroupSelected = (groupPaths: string[], allSelected: boolean): void => {
    setSelectedPaths((prev) => {
      const next = new Set(prev)
      if (allSelected) {
        for (const p of groupPaths) {
          next.delete(p)
        }
      } else {
        for (const p of groupPaths) {
          next.add(p)
        }
      }
      return next
    })
  }

  const handleApplySelected = (): void => {
    if (selectedPaths.size === 0 || selectedValidStatuses.length === 0) return
    const target = effectiveBulkSelectedTarget
    let updatedCount = 0
    onChangeDecisions((prev) => {
      const next = { ...prev }
      for (const row of selectedRows) {
        if (row.allowedStatuses.includes(target)) {
          next[row.relativePath] = target
          updatedCount += 1
        }
      }
      return next
    })
    const label = REVIEW_STATUS_OPTIONS.find((o) => o.value === target)?.label ?? target
    setBulkFeedback(`Updated ${updatedCount} selected files to ${label}.`)
  }

  const handleBulkSetUnreviewed = (): void => {
    if (unreviewedValidStatuses.length === 0) return
    const target = effectiveBulkUnreviewedTarget
    let updatedCount = 0
    onChangeDecisions((prev) => {
      const next = { ...prev }
      for (const row of unreviewedRows) {
        if (row.allowedStatuses.includes(target)) {
          next[row.relativePath] = target
          updatedCount += 1
        }
      }
      return next
    })
    const label = REVIEW_STATUS_OPTIONS.find((o) => o.value === target)?.label ?? target
    setBulkFeedback(`Updated ${updatedCount} unreviewed files to ${label}.`)
  }

  const handleImportAll = async (): Promise<void> => {
    setCommitting(true)
    setCommitError(null)
    try {
      const filteredDecisions: Record<string, ReviewStatus> = {}
      for (const row of allReviewRows) {
        if (!row.isConflict) {
          filteredDecisions[row.relativePath] = decisions[row.relativePath] ?? row.suggestedStatus
        }
      }
      const result = await window.companion.commitImport({
        workspacePath,
        decisions: filteredDecisions
      })
      await onImportSuccess?.(result)
    } catch (err) {
      setCommitError(err instanceof Error ? err.message : 'Failed to import workspace problems.')
    } finally {
      setCommitting(false)
    }
  }

  return (
    <section className="wizard-panel" aria-labelledby="wizard-review-title">
      <h1 id="wizard-review-title" className="page-title">
        Import review
      </h1>
      <p className="page-subtitle">
        Statuses are prefilled from each file&apos;s current folder (rating root → Solved,{' '}
        <code>todo/</code> → Todo, <code>attempted/</code> → Attempted, <code>later/</code> →
        Later). Nothing is written to the database until you confirm.
      </p>
      <p className="layout-hint">
        Expected layout: <code>&lt;workspace&gt;/r_800/</code> (solved files at the rating root),{' '}
        <code>r_800/todo</code>, <code>r_800/attempted</code>, <code>r_800/later</code>;{' '}
        <code>edu</code>, <code>reports</code>, <code>.git</code>, and <code>node_modules</code> are
        ignored; rating folders must match <code>r_NNN</code> (3–4 digits).
      </p>

      <div className="scan-summary-grid" style={{ marginTop: 12, marginBottom: 16 }}>
        <div className="scan-stat">
          <div className="scan-stat-value">{importPlan.byStatus.solved}</div>
          <div className="scan-stat-label">Solved</div>
        </div>
        <div className="scan-stat">
          <div className="scan-stat-value">{importPlan.byStatus.attempted}</div>
          <div className="scan-stat-label">Attempted</div>
        </div>
        <div className="scan-stat">
          <div className="scan-stat-value">{importPlan.byStatus.later}</div>
          <div className="scan-stat-label">Later</div>
        </div>
        <div className="scan-stat">
          <div className="scan-stat-value">{importPlan.byStatus.todo}</div>
          <div className="scan-stat-label">Todo</div>
        </div>
        <div className="scan-stat">
          <div className="scan-stat-value">{importPlan.byStatus.unreviewed}</div>
          <div className="scan-stat-label">Unreviewed</div>
        </div>
      </div>

      {scanPayload.scan.conflicts.length > 0 ? (
        <div className="info-banner" role="note" style={{ marginBottom: 16 }}>
          <strong>
            Duplicate-key conflicts ({scanPayload.scan.conflicts.length}) — never importable until
            resolved:
          </strong>{' '}
          {scanPayload.scan.conflicts
            .map((c) => `${c.key} (${c.files.map((f) => f.relativePath).join(', ')})`)
            .join(' · ')}
        </div>
      ) : null}

      {reviewGroups.length === 0 ? (
        <div className="empty-panel">
          <p className="empty-panel-body">
            No candidate solution files were found in rating folders.
          </p>
        </div>
      ) : (
        <>
          <div className="review-toolbar">
            <div className="review-toolbar-group">
              <input
                type="search"
                aria-label="Search files in import review"
                className="search-control"
                placeholder="Search by file, ID, or folder..."
                value={reviewSearch}
                onChange={(e) => setReviewSearch(e.target.value)}
              />
            </div>
            <div className="review-toolbar-group">
              <label htmlFor="bulk-selected-select" className="settings-row-desc">
                Selected ({selectedPaths.size}):
              </label>
              {selectedOnlyUnreviewed ? (
                <span className="settings-row-desc">
                  Only Unreviewed is valid for all selected files (mixed folders or unrecognised
                  names).
                </span>
              ) : (
                <>
                  <select
                    id="bulk-selected-select"
                    className="select-control"
                    value={effectiveBulkSelectedTarget}
                    disabled={selectedPaths.size === 0 || selectedValidStatuses.length === 0}
                    onChange={(e) => setBulkSelectedTarget(e.target.value as ReviewStatus)}
                  >
                    {selectedValidStatuses.length === 0 ? (
                      <option value="">Select files...</option>
                    ) : (
                      REVIEW_STATUS_OPTIONS.filter((opt) =>
                        selectedValidStatuses.includes(opt.value)
                      ).map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))
                    )}
                  </select>
                  <button
                    type="button"
                    className="btn"
                    disabled={selectedPaths.size === 0 || selectedValidStatuses.length === 0}
                    onClick={handleApplySelected}
                  >
                    Set selected to...
                  </button>
                </>
              )}
            </div>
            <div className="review-toolbar-group">
              <label htmlFor="bulk-unreviewed-select" className="settings-row-desc">
                Bulk-classify all Unreviewed ({importPlan.byStatus.unreviewed}):
              </label>
              {unreviewedValidStatuses.length === 1 &&
              unreviewedValidStatuses[0] === 'unreviewed' ? (
                <span className="settings-row-desc">
                  Only Unreviewed is valid across all unreviewed files (mixed folders or
                  unrecognised names).
                </span>
              ) : (
                <>
                  <select
                    id="bulk-unreviewed-select"
                    className="select-control"
                    value={effectiveBulkUnreviewedTarget}
                    disabled={unreviewedValidStatuses.length === 0}
                    onChange={(e) => setBulkUnreviewedTarget(e.target.value as ReviewStatus)}
                  >
                    {unreviewedValidStatuses.length === 0 ? (
                      <option value="">None unreviewed</option>
                    ) : (
                      REVIEW_STATUS_OPTIONS.filter((opt) =>
                        unreviewedValidStatuses.includes(opt.value)
                      ).map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))
                    )}
                  </select>
                  <button
                    type="button"
                    className="btn"
                    disabled={unreviewedValidStatuses.length === 0}
                    onClick={handleBulkSetUnreviewed}
                  >
                    Apply to unreviewed
                  </button>
                </>
              )}
            </div>
          </div>

          {bulkFeedback ? (
            <p
              className="status-message status-message--ok"
              role="status"
              style={{ marginBottom: 12 }}
            >
              {bulkFeedback}
            </p>
          ) : null}

          {filteredReviewGroups.length === 0 ? (
            <div className="empty-panel">
              <p className="empty-panel-body">No files match &ldquo;{reviewSearch}&rdquo;.</p>
            </div>
          ) : (
            <div className="review-groups">
              {filteredReviewGroups.map((group) => {
                const groupPaths = group.rows
                  .filter((r) => !r.isConflict)
                  .map((r) => r.relativePath)
                const allGroupSelected =
                  groupPaths.length > 0 && groupPaths.every((p) => selectedPaths.has(p))
                const groupValidStatuses = getCommonAllowedImportStatuses(group.rows)
                return (
                  <div key={group.rating} className="review-group">
                    <div className="review-group-header">
                      <div>
                        <span className="review-group-title">Rating {group.rating}</span>
                        <span className="review-group-meta">
                          {' '}
                          · {group.folderNames.join(', ')} · {group.rows.length} files
                        </span>
                      </div>
                      <div className="review-group-actions">
                        <button
                          type="button"
                          className="btn btn--small"
                          disabled={groupPaths.length === 0}
                          onClick={() => handleGroupBulkSet(group.rating, 'unreviewed')}
                        >
                          Switch group to Unreviewed
                        </button>
                        {groupValidStatuses
                          .filter((s) => s !== 'unreviewed')
                          .map((s) => (
                            <button
                              key={s}
                              type="button"
                              className="btn btn--small"
                              onClick={() => handleGroupBulkSet(group.rating, s)}
                            >
                              {REVIEW_STATUS_OPTIONS.find((o) => o.value === s)?.label}
                            </button>
                          ))}
                      </div>
                    </div>

                    <div className="review-table-wrap">
                      <table className="review-table">
                        <thead>
                          <tr>
                            <th className="review-checkbox-col">
                              <input
                                type="checkbox"
                                aria-label={`Select all in rating ${group.rating}`}
                                checked={allGroupSelected}
                                onChange={() =>
                                  handleToggleGroupSelected(groupPaths, allGroupSelected)
                                }
                              />
                            </th>
                            <th>File</th>
                            <th>Detected ID</th>
                            <th>Rating</th>
                            <th>Current folder</th>
                            <th>Suggested</th>
                            <th>Confidence &amp; reason</th>
                            <th>Decision</th>
                          </tr>
                        </thead>
                        <tbody>
                          {group.rows.map((row) => {
                            const currentDecision =
                              decisions[row.relativePath] ?? row.suggestedStatus
                            const isChecked = selectedPaths.has(row.relativePath)
                            return (
                              <tr key={row.relativePath}>
                                <td className="review-checkbox-col">
                                  {row.isConflict ? (
                                    <input
                                      type="checkbox"
                                      disabled
                                      checked={false}
                                      aria-label={`Conflict row ${row.relativePath} cannot be selected`}
                                      title="Conflict rows cannot be selected"
                                    />
                                  ) : (
                                    <input
                                      type="checkbox"
                                      aria-label={`Select ${row.relativePath}`}
                                      checked={isChecked}
                                      onChange={() => handleToggleRowSelected(row.relativePath)}
                                    />
                                  )}
                                </td>
                                <td className="mono-path">{row.filename}</td>
                                <td>{row.detectedId}</td>
                                <td>{row.rating}</td>
                                <td className="mono-path">{row.currentFolder}</td>
                                <td>
                                  <span className={`chip chip--${row.suggestedStatus}`}>
                                    {
                                      REVIEW_STATUS_OPTIONS.find(
                                        (o) => o.value === row.suggestedStatus
                                      )?.label
                                    }
                                  </span>
                                </td>
                                <td className="review-reason">
                                  {row.confidenceLabel} · {row.reason}
                                </td>
                                <td>
                                  {row.isConflict ? (
                                    <span className="review-reason">Conflict · not imported</span>
                                  ) : (
                                    <select
                                      aria-label={`Decision for ${row.relativePath}`}
                                      className="select-control"
                                      value={currentDecision}
                                      onChange={(e) =>
                                        handleRowDecision(
                                          row.relativePath,
                                          e.target.value as ReviewStatus
                                        )
                                      }
                                    >
                                      {REVIEW_STATUS_OPTIONS.filter((opt) =>
                                        row.allowedStatuses.includes(opt.value)
                                      ).map((opt) => (
                                        <option key={opt.value} value={opt.value}>
                                          {opt.label}
                                        </option>
                                      ))}
                                    </select>
                                  )}
                                </td>
                              </tr>
                            )
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </>
      )}

      {commitError ? (
        <p className="status-message status-message--error" role="alert">
          {commitError}
        </p>
      ) : null}

      <div className="wizard-actions">
        {onBack ? (
          <button type="button" className="btn" disabled={committing} onClick={onBack}>
            {backLabel}
          </button>
        ) : (
          <div />
        )}
        {onContinue ? (
          <button type="button" className="btn btn--primary" onClick={onContinue}>
            {primaryActionLabel}
          </button>
        ) : (
          <button
            type="button"
            className="btn btn--primary"
            disabled={committing || importPlan.importableCount === 0}
            onClick={() => void handleImportAll()}
          >
            {committing ? 'Importing...' : primaryActionLabel}
          </button>
        )}
      </div>
    </section>
  )
}
