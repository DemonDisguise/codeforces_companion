import { useCallback, useEffect, useMemo, useState } from 'react'
import { getValidRatingsList, isValidRating } from '../../../shared/browserSafe'
import { ClassifyDialog } from '../components/ClassifyDialog'
import type {
  ProblemLibraryPayload,
  ProblemListFilter,
  ProblemListItem,
  ProblemStatus,
  StartupRecoveryReport
} from '../../../shared/ipc'

type StatusTabValue = 'all' | ProblemStatus

const STATUS_TABS: readonly { value: StatusTabValue; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'todo', label: 'Todo' },
  { value: 'attempted', label: 'Attempted' },
  { value: 'later', label: 'Later' },
  { value: 'solved', label: 'Solved' },
  { value: 'unreviewed', label: 'Unreviewed' }
]

const STATUS_LABELS: Record<ProblemStatus, string> = {
  todo: 'Todo',
  attempted: 'Attempted',
  later: 'Later',
  solved: 'Solved',
  unreviewed: 'Unreviewed'
}

const STANDARD_RATINGS = getValidRatingsList()

function formatProblemId(problem: ProblemListItem): string {
  if (problem.contestId !== null && problem.idx !== null) {
    return `${problem.contestId}${problem.idx}`
  }
  return problem.key.startsWith('local:') ? problem.key.slice('local:'.length) : problem.key
}

interface ProblemsPageProps {
  refreshToken?: number
}

export function ProblemsPage({ refreshToken = 0 }: ProblemsPageProps): React.JSX.Element {
  const [statusTab, setStatusTab] = useState<StatusTabValue>('all')
  const [search, setSearch] = useState('')
  const [ratingFilter, setRatingFilter] = useState<string>('')
  const [tagFilter, setTagFilter] = useState<string>('')

  const [library, setLibrary] = useState<ProblemLibraryPayload | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const [showAddForm, setShowAddForm] = useState(false)
  const [newProblemId, setNewProblemId] = useState('')
  const [newGroupRating, setNewGroupRating] = useState<number>(800)
  const [pendingFolderConfirm, setPendingFolderConfirm] = useState<string | null>(null)
  const [pendingVerifyWarning, setPendingVerifyWarning] = useState<{
    problemId: string
    message: string
    suggestedRating: number | null
  } | null>(null)
  const [adding, setAdding] = useState(false)
  const [addError, setAddError] = useState<string | null>(null)
  const [addNotice, setAddNotice] = useState<string | null>(null)
  const [classifyTarget, setClassifyTarget] = useState<ProblemListItem | null>(null)
  const [recoveryReport, setRecoveryReport] = useState<StartupRecoveryReport | null>(null)
  const [recoveryDismissed, setRecoveryDismissed] = useState(false)

  const currentFilter = useMemo<ProblemListFilter>(() => {
    const filter: ProblemListFilter = {}
    if (statusTab !== 'all') {
      filter.status = statusTab
    }
    if (ratingFilter !== '') {
      const parsedRating = Number.parseInt(ratingFilter, 10)
      if (!Number.isNaN(parsedRating)) {
        filter.rating = parsedRating
      }
    }
    if (tagFilter !== '') {
      filter.tag = tagFilter
    }
    if (search.trim().length > 0) {
      filter.search = search.trim()
    }
    return filter
  }, [statusTab, ratingFilter, tagFilter, search])

  const loadProblems = useCallback(async (filter: ProblemListFilter): Promise<void> => {
    setLoading(true)
    setError(null)
    try {
      const result = await window.companion.listProblems(filter)
      setLibrary(result)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load problems.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    let active = true
    window.companion
      .listProblems(currentFilter)
      .then((result) => {
        if (active) {
          setError(null)
          setLibrary(result)
        }
      })
      .catch((err) => {
        if (active) {
          setError(err instanceof Error ? err.message : 'Unable to load problems.')
        }
      })
      .finally(() => {
        if (active) {
          setLoading(false)
        }
      })
    return () => {
      active = false
    }
  }, [currentFilter, refreshToken])

  useEffect(() => {
    const handleFocus = (): void => {
      void loadProblems(currentFilter)
    }
    window.addEventListener('focus', handleFocus)
    return () => {
      window.removeEventListener('focus', handleFocus)
    }
  }, [currentFilter, loadProblems])

  useEffect(() => {
    let active = true
    window.companion
      .getStartupRecovery()
      .then((report) => {
        if (active && report.items.length > 0) {
          setRecoveryReport(report)
        }
      })
      .catch(() => {
        // Non-fatal if startup recovery report cannot be fetched.
      })
    return () => {
      active = false
    }
  }, [])

  const ratingChoices = useMemo(() => STANDARD_RATINGS, [])

  const hasActiveFilters =
    statusTab !== 'all' || search.trim().length > 0 || ratingFilter !== '' || tagFilter !== ''

  const handleClearFilters = (): void => {
    setStatusTab('all')
    setSearch('')
    setRatingFilter('')
    setTagFilter('')
  }

  const submitAddProblem = async (
    confirmCreateRatingFolder: boolean,
    overrideRating?: number
  ): Promise<void> => {
    const targetRating = overrideRating ?? newGroupRating
    setAddError(null)
    setAddNotice(null)
    setAdding(true)
    try {
      const result = await window.companion.addProblem({
        problemId: newProblemId,
        groupRating: targetRating,
        confirmCreateRatingFolder
      })
      if (result.needsRatingFolderConfirm) {
        setPendingFolderConfirm(result.ratingFolderName)
        return
      }
      setPendingFolderConfirm(null)
      setPendingVerifyWarning(null)
      setNewProblemId('')
      setShowAddForm(false)
      if (result.problem) {
        setAddNotice(
          `Added ${result.problem.displayId} to Todo (r_${targetRating}, no file created).`
        )
      }
      await loadProblems(currentFilter)
    } catch (err) {
      setAddError(err instanceof Error ? err.message : 'Unable to add problem.')
    } finally {
      setAdding(false)
    }
  }

  const handleAddSubmit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()
    setAddError(null)
    setAddNotice(null)
    setPendingVerifyWarning(null)
    setPendingFolderConfirm(null)

    setAdding(true)
    try {
      const lookup = await window.companion.lookupCatalogueProblem({ problemId: newProblemId })
      if (lookup.status === 'invalid_id') {
        setAddError(lookup.message)
        return
      }
      if (lookup.status === 'not_found' || lookup.status === 'catalogue_empty') {
        setPendingVerifyWarning({
          problemId: newProblemId.trim(),
          message: lookup.message,
          suggestedRating: null
        })
        return
      }
      const catRating =
        lookup.entry.rating !== null && isValidRating(lookup.entry.rating)
          ? lookup.entry.rating
          : newGroupRating
      if (catRating !== newGroupRating) {
        setNewGroupRating(catRating)
      }
      await submitAddProblem(false, catRating)
    } catch (err) {
      setAddError(err instanceof Error ? err.message : 'Unable to verify problem ID.')
    } finally {
      setAdding(false)
    }
  }

  return (
    <div className="page">
      <div className="problems-header">
        <div>
          <h1 className="page-title">Problems</h1>
          <p className="page-subtitle">
            Your local problem library sorted numerically by contest and index.
          </p>
        </div>
        <button
          type="button"
          className="btn btn--primary"
          onClick={() => {
            setShowAddForm((prev) => !prev)
            setPendingFolderConfirm(null)
            setAddError(null)
          }}
        >
          {showAddForm ? 'Close' : 'Add problem'}
        </button>
      </div>

      {addNotice ? (
        <p className="status-message status-message--ok" role="status">
          {addNotice}
        </p>
      ) : null}

      {recoveryReport && recoveryReport.items.length > 0 && !recoveryDismissed ? (
        <div
          className="classify-alert classify-alert--warning"
          role="status"
          style={{ marginTop: 12 }}
        >
          <div className="problems-header">
            <strong>Startup move recovery ({recoveryReport.items.length})</strong>
            <button
              type="button"
              className="btn btn--small"
              onClick={() => setRecoveryDismissed(true)}
            >
              Dismiss
            </button>
          </div>
          <ul style={{ margin: '6px 0 0 18px', padding: 0 }}>
            {recoveryReport.items.map((item) => (
              <li key={item.journalId}>{item.message}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {showAddForm ? (
        <form className="add-problem-card" onSubmit={(e) => void handleAddSubmit(e)}>
          <div className="add-problem-fields">
            <div className="add-problem-field">
              <label htmlFor="add-problem-id" className="settings-row-label">
                Codeforces ID
              </label>
              <input
                id="add-problem-id"
                type="text"
                className="search-control"
                placeholder="e.g. 1367B or 1900C1"
                value={newProblemId}
                onChange={(e) => setNewProblemId(e.target.value)}
                disabled={adding}
              />
            </div>
            <div className="add-problem-field">
              <label htmlFor="add-problem-rating" className="settings-row-label">
                Rating folder
              </label>
              <select
                id="add-problem-rating"
                className="select-control"
                value={newGroupRating}
                onChange={(e) => {
                  setNewGroupRating(Number.parseInt(e.target.value, 10))
                  setPendingFolderConfirm(null)
                }}
                disabled={adding}
              >
                {ratingChoices.map((rating) => (
                  <option key={rating} value={rating}>
                    r_{rating} ({rating})
                  </option>
                ))}
              </select>
            </div>
            <div className="add-problem-actions">
              <button type="submit" className="btn btn--primary" disabled={adding}>
                {adding ? 'Adding...' : 'Add to Todo'}
              </button>
              <button
                type="button"
                className="btn"
                disabled={adding}
                onClick={() => {
                  setShowAddForm(false)
                  setPendingVerifyWarning(null)
                  setPendingFolderConfirm(null)
                  setAddError(null)
                }}
              >
                Cancel
              </button>
            </div>
          </div>
          <p className="settings-row-desc" style={{ marginTop: 8 }}>
            Adds a Todo record in SQLite without creating any file in your workspace.
          </p>
          {pendingVerifyWarning ? (
            <div className="classify-alert classify-alert--warning" role="alert">
              <div>{pendingVerifyWarning.message}</div>
              <div className="review-item-actions" style={{ marginTop: 8 }}>
                <button
                  type="button"
                  className="btn btn--primary btn--small"
                  disabled={adding}
                  onClick={() => void submitAddProblem(false)}
                >
                  Add anyway
                </button>
                <button
                  type="button"
                  className="btn btn--small"
                  disabled={adding}
                  onClick={() => setPendingVerifyWarning(null)}
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : null}
          {pendingFolderConfirm ? (
            <div className="classify-alert classify-alert--warning" role="alert">
              <div>
                Folder <code>{pendingFolderConfirm}/</code> does not exist in your workspace. Create{' '}
                <code>{pendingFolderConfirm}/</code> and add the problem?
              </div>
              <div className="review-item-actions" style={{ marginTop: 8 }}>
                <button
                  type="button"
                  className="btn btn--primary btn--small"
                  disabled={adding}
                  onClick={() => void submitAddProblem(true)}
                >
                  Confirm & create {pendingFolderConfirm}/
                </button>
                <button
                  type="button"
                  className="btn btn--small"
                  disabled={adding}
                  onClick={() => setPendingFolderConfirm(null)}
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : null}
          {addError ? (
            <p className="status-message status-message--error" role="alert">
              {addError}
            </p>
          ) : null}
        </form>
      ) : null}

      <div className="status-tabs" role="tablist" aria-label="Problem status tabs">
        {STATUS_TABS.map((tab) => {
          const count = library?.counts[tab.value] ?? 0
          const isActive = statusTab === tab.value
          return (
            <button
              key={tab.value}
              type="button"
              role="tab"
              aria-selected={isActive}
              className={`status-tab ${isActive ? 'status-tab--active' : ''}`}
              onClick={() => setStatusTab(tab.value)}
            >
              <span>{tab.label}</span>
              <span className="status-tab-count">{count}</span>
            </button>
          )
        })}
      </div>

      <div className="problems-toolbar">
        <input
          type="search"
          aria-label="Search problems by ID or name"
          className="search-control"
          placeholder="Search by ID or name (e.g. 1367B)..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <select
          aria-label="Filter by rating"
          className="select-control"
          value={ratingFilter}
          onChange={(e) => setRatingFilter(e.target.value)}
        >
          <option value="">All ratings</option>
          {(library?.availableRatings ?? []).map((rating) => (
            <option key={rating} value={String(rating)}>
              Rating {rating}
            </option>
          ))}
        </select>
        {library && library.availableTags.length > 0 ? (
          <select
            aria-label="Filter by tag"
            className="select-control"
            value={tagFilter}
            onChange={(e) => setTagFilter(e.target.value)}
          >
            <option value="">All tags</option>
            {library.availableTags.map((tag) => (
              <option key={tag} value={tag}>
                {tag}
              </option>
            ))}
          </select>
        ) : null}
        {hasActiveFilters ? (
          <button type="button" className="btn btn--small" onClick={handleClearFilters}>
            Clear filters
          </button>
        ) : null}
      </div>

      {error ? (
        <div className="empty-panel" role="alert">
          <h2 className="empty-panel-title">Could not load problems</h2>
          <p className="status-message status-message--error">{error}</p>
          <div style={{ marginTop: 12 }}>
            <button type="button" className="btn" onClick={() => void loadProblems(currentFilter)}>
              Retry
            </button>
          </div>
        </div>
      ) : loading && !library ? (
        <div className="empty-panel">
          <p className="empty-panel-body">Loading problems...</p>
        </div>
      ) : library && library.problems.length === 0 ? (
        <div className="empty-panel">
          <h2 className="empty-panel-title">
            {library.counts.all === 0 ? 'No problems in your library yet' : 'No matching problems'}
          </h2>
          <p className="empty-panel-body">
            {library.counts.all === 0
              ? 'Use Add problem above to queue a Codeforces problem, or import your workspace.'
              : 'Try clearing your search or status/rating filters.'}
          </p>
        </div>
      ) : library ? (
        <div className="problems-table-wrap">
          <table className="review-table">
            <thead>
              <tr>
                <th>ID</th>
                <th>Name</th>
                <th>Rating</th>
                <th>Status</th>
                <th>CF</th>
                <th>Folder</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {library.problems.map((problem) => {
                const effectiveRating = problem.catalogueRating ?? problem.groupRating
                return (
                  <tr key={problem.id}>
                    <td className="mono-path">{formatProblemId(problem)}</td>
                    <td>{problem.name ?? <span className="review-reason">—</span>}</td>
                    <td>
                      {effectiveRating !== null ? (
                        <span className="rating-chip">{effectiveRating}</span>
                      ) : (
                        <span className="review-reason">—</span>
                      )}
                    </td>
                    <td>
                      <span className={`chip chip--${problem.status}`}>
                        {STATUS_LABELS[problem.status]}
                      </span>
                    </td>
                    <td>
                      {problem.cfAttempts > 0 ? (
                        <div className="cf-stats-cell">
                          <span>
                            {problem.cfAttempts} {problem.cfAttempts === 1 ? 'attempt' : 'attempts'}
                          </span>
                          {problem.cfSolvedOnCf ? (
                            <span className="chip chip--solved" style={{ marginLeft: 6 }}>
                              Solved on CF
                            </span>
                          ) : problem.cfLastVerdict ? (
                            <span className="review-reason" style={{ marginLeft: 6 }}>
                              {problem.cfLastVerdict}
                            </span>
                          ) : null}
                        </div>
                      ) : (
                        <span className="review-reason">—</span>
                      )}
                    </td>
                    <td className="mono-path" title={problem.relPath ?? undefined}>
                      {problem.folder ?? <span className="review-reason">no file yet</span>}
                    </td>
                    <td>
                      <button
                        type="button"
                        className="btn btn--small"
                        onClick={() => setClassifyTarget(problem)}
                      >
                        Classify
                      </button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      ) : null}

      {classifyTarget ? (
        <ClassifyDialog
          problem={classifyTarget}
          onClose={() => setClassifyTarget(null)}
          onClassified={(_updated, message) => {
            setClassifyTarget(null)
            setAddNotice(message)
            void loadProblems(currentFilter)
          }}
        />
      ) : null}
    </div>
  )
}
