import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  buildCodeforcesProblemUrl,
  formatIgnoredFoldersNotice,
  type MoveTargetStatus,
  type PracticeSessionSnapshot
} from '../../../shared/browserSafe'
import type {
  DashboardPickUpItem,
  DashboardSummary,
  IgnoredFoldersNoticePayload,
  ProblemListItem
} from '../../../shared/ipc'
import { ClassifyDialog } from '../components/ClassifyDialog'
import { RecoveryReviewDialog, type ProblemLabelInfo } from '../components/RecoveryReviewDialog'
import { formatShortDuration } from '../features/practice/practiceModel'

export interface DashboardPageProps {
  session: PracticeSessionSnapshot | null
  cfHandle: string | null
  refreshToken: number
  onSessionChange: (next: PracticeSessionSnapshot | null) => void
  onProblemsChanged: () => void
  onOpenPractice: (opts?: {
    preselectRating?: number | null
    preAddProblemId?: number | null
  }) => void
  onOpenProblems: () => void
  onOpenSettings: () => void
}

function getGreeting(now: Date): string {
  const hour = now.getHours()
  if (hour < 12) return 'Good morning'
  if (hour < 17) return 'Good afternoon'
  return 'Good evening'
}

function formatTodayDate(now: Date): string {
  return now.toLocaleDateString(undefined, {
    weekday: 'long',
    day: 'numeric',
    month: 'long'
  })
}

function formatRelativeDay(iso: string | null): string {
  if (!iso) return 'no recorded attempt'
  const ts = Date.parse(iso)
  if (!Number.isFinite(ts)) return ''
  const diffMs = Math.max(0, Date.now() - ts)
  const diffDays = Math.floor(diffMs / 86_400_000)
  if (diffDays === 0) return 'today'
  if (diffDays === 1) return 'yesterday'
  return `${diffDays}d ago`
}

function formatAttempts(count: number): string {
  if (count <= 0) return 'attempted'
  return count === 1 ? '1 attempt' : `${count} attempts`
}

function toClassifyProblemFallback(item: DashboardPickUpItem): ProblemListItem {
  return {
    id: item.problemId,
    key:
      item.contestId !== null && item.idx !== null
        ? `${item.contestId}:${item.idx}`
        : item.displayId,
    displayId: item.displayId,
    contestId: item.contestId,
    idx: item.idx,
    name: item.name,
    groupRating: item.groupRating,
    catalogueRating: item.rating,
    status: item.status,
    relPath: item.relPath,
    folder: null,
    tags: [],
    createdAt: item.firstAttemptedAt ?? item.lastAttemptAt ?? new Date(0).toISOString(),
    cfAttempts: 0,
    cfSolvedOnCf: false,
    cfFirstAcceptedAt: null,
    cfLastVerdict: null
  }
}

export function DashboardPage({
  session,
  cfHandle,
  refreshToken,
  onSessionChange,
  onProblemsChanged,
  onOpenPractice,
  onOpenProblems,
  onOpenSettings
}: DashboardPageProps): React.JSX.Element {
  const [summary, setSummary] = useState<DashboardSummary | null>(null)
  const [problemsById, setProblemsById] = useState<Record<number, ProblemListItem>>({})
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [selectedRating, setSelectedRating] = useState<number | null>(null)
  const [ignoredFoldersNotice, setIgnoredFoldersNotice] =
    useState<IgnoredFoldersNoticePayload | null>(null)
  const [showRecoveryReview, setShowRecoveryReview] = useState(false)
  const [pendingClassify, setPendingClassify] = useState<{
    problem: ProblemListItem
    toStatus: MoveTargetStatus
  } | null>(null)

  const loadDashboard = useCallback(async (): Promise<void> => {
    setError(null)
    try {
      const [nextSummary, lib] = await Promise.all([
        window.companion.getDashboardSummary(),
        window.companion.listProblems()
      ])
      const map: Record<number, ProblemListItem> = {}
      for (const p of lib.problems) {
        map[p.id] = p
      }
      setSummary(nextSummary)
      setProblemsById(map)
      setSelectedRating((prev) => {
        if (prev !== null && nextSummary.todoCountsByRating.some((c) => c.rating === prev)) {
          return prev
        }
        return nextSummary.todoCountsByRating[0]?.rating ?? null
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load dashboard.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    let active = true
    Promise.all([window.companion.getDashboardSummary(), window.companion.listProblems()])
      .then(([nextSummary, lib]) => {
        if (!active) return
        const map: Record<number, ProblemListItem> = {}
        for (const p of lib.problems) {
          map[p.id] = p
        }
        setSummary(nextSummary)
        setProblemsById(map)
        setError(null)
        setSelectedRating((prev) => {
          if (prev !== null && nextSummary.todoCountsByRating.some((c) => c.rating === prev)) {
            return prev
          }
          return nextSummary.todoCountsByRating[0]?.rating ?? null
        })
      })
      .catch((err) => {
        if (active) {
          setError(err instanceof Error ? err.message : 'Unable to load dashboard.')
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
  }, [
    refreshToken,
    session?.session.id,
    session?.session.status,
    session?.session.needsRecoveryDecision
  ])

  useEffect(() => {
    let active = true
    window.companion
      .getIgnoredFoldersNotice()
      .then((res) => {
        if (active) setIgnoredFoldersNotice(res)
      })
      .catch(() => {
        if (active) setIgnoredFoldersNotice(null)
      })
    return () => {
      active = false
    }
  }, [refreshToken])

  const handleDismissIgnoredFolders = async (): Promise<void> => {
    if (!ignoredFoldersNotice) return
    try {
      const updated = await window.companion.dismissIgnoredFoldersNotice({
        signature: ignoredFoldersNotice.signature
      })
      setIgnoredFoldersNotice(updated)
    } catch {
      // Non-fatal UI dismissal failure.
    }
  }

  const problemLabels = useMemo<Record<number, ProblemLabelInfo>>(() => {
    const out: Record<number, ProblemLabelInfo> = {}
    for (const [idStr, p] of Object.entries(problemsById)) {
      out[Number(idStr)] = { displayId: p.displayId, name: p.name }
    }
    return out
  }, [problemsById])

  const now = new Date()
  const greeting = getGreeting(now)
  const todayLabel = formatTodayDate(now)

  const handleRecoveryDecision = async (decision: 'resume' | 'end'): Promise<void> => {
    const targetSessionId = session?.session.id ?? summary?.unfinishedSession?.sessionId
    if (!targetSessionId) return
    setBusy(true)
    setActionError(null)
    setNotice(null)
    try {
      const next = await window.companion.recoverSessionDecision({
        sessionId: targetSessionId,
        decision
      })
      setShowRecoveryReview(false)
      if (decision === 'end') {
        onSessionChange(null)
        setNotice(`Ended session #${targetSessionId} at its last recorded time.`)
      } else {
        onSessionChange(next)
        onOpenPractice()
      }
      await loadDashboard()
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not apply recovery choice.')
    } finally {
      setBusy(false)
    }
  }

  const handleEndUnfinished = async (): Promise<void> => {
    const targetSessionId = session?.session.id ?? summary?.unfinishedSession?.sessionId
    if (!targetSessionId) return
    setBusy(true)
    setActionError(null)
    setNotice(null)
    try {
      await window.companion.finishSession({ sessionId: targetSessionId })
      onSessionChange(null)
      setNotice(`Ended session #${targetSessionId}.`)
      await loadDashboard()
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not end session.')
    } finally {
      setBusy(false)
    }
  }

  const handleResumeProblem = async (item: DashboardPickUpItem): Promise<void> => {
    setActionError(null)
    setNotice(null)
    if (session && session.session.status !== 'ended') {
      setBusy(true)
      try {
        const updated = await window.companion.updateSessionQueue({
          sessionId: session.session.id,
          type: 'add',
          problemIds: [item.problemId]
        })
        onSessionChange(updated)
        onOpenPractice()
      } catch (err) {
        setActionError(err instanceof Error ? err.message : 'Could not add problem to session.')
      } finally {
        setBusy(false)
      }
      return
    }
    onOpenPractice({ preAddProblemId: item.problemId })
  }

  const handleDismiss = async (item: DashboardPickUpItem): Promise<void> => {
    setBusy(true)
    setActionError(null)
    setNotice(null)
    try {
      await window.companion.dismissAttempted({ problemId: item.problemId })
      setNotice(`Dismissed ${item.displayId} from this list (status unchanged).`)
      await loadDashboard()
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not dismiss problem.')
    } finally {
      setBusy(false)
    }
  }

  const handleOpenExternal = async (item: DashboardPickUpItem): Promise<void> => {
    const url = buildCodeforcesProblemUrl(item.contestId, item.idx)
    if (!url) return
    setActionError(null)
    try {
      await window.companion.openExternal({ url })
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not open Codeforces link.')
    }
  }

  const handleStartPractice = (): void => {
    onOpenPractice({ preselectRating: selectedRating })
  }

  if (loading) {
    return (
      <div className="page-container">
        <header className="page-header">
          <h1 className="page-title">{greeting}</h1>
          <p className="page-subtitle">{todayLabel}</p>
        </header>
        <section className="empty-panel" aria-live="polite">
          <p className="empty-panel-body">Loading dashboard...</p>
        </section>
      </div>
    )
  }

  if (error || !summary) {
    return (
      <div className="page-container">
        <header className="page-header">
          <h1 className="page-title">{greeting}</h1>
          <p className="page-subtitle">{todayLabel}</p>
        </header>
        <section className="empty-panel" role="alert">
          <h2 className="empty-panel-title">Could not load dashboard</h2>
          <p className="empty-panel-body">{error ?? 'Unexpected error loading summary.'}</p>
          <div className="settings-actions" style={{ marginTop: 12 }}>
            <button type="button" className="btn btn--primary" onClick={() => void loadDashboard()}>
              Retry
            </button>
          </div>
        </section>
      </div>
    )
  }

  const isBrandNewUser = summary.totalProblemCount === 0 && !cfHandle && !summary.unfinishedSession

  if (isBrandNewUser) {
    return (
      <div className="page-container dashboard-page">
        <header className="page-header">
          <h1 className="page-title">{greeting}</h1>
          <p className="page-subtitle">{todayLabel}</p>
        </header>

        <section className="empty-panel dashboard-empty-state">
          <h2 className="empty-panel-title">Welcome to Codeforces Companion</h2>
          <p className="empty-panel-body">
            Your workspace has no problems tracked yet and no Codeforces handle is linked. Add a
            problem to start a practice queue, or link your Codeforces handle in Settings to enrich
            names, ratings, and submission history.
          </p>
          <div className="settings-actions" style={{ marginTop: 16 }}>
            <button type="button" className="btn btn--primary" onClick={onOpenProblems}>
              Add problems
            </button>
            <button type="button" className="btn" onClick={() => onOpenPractice()}>
              Open practice
            </button>
            <button type="button" className="btn" onClick={onOpenSettings}>
              Link Codeforces handle
            </button>
          </div>
        </section>
      </div>
    )
  }

  const unfinished = summary.unfinishedSession
  const needsRecovery = Boolean(unfinished?.needsRecoveryDecision)
  const ratingTitle =
    unfinished && unfinished.ratings.length === 1
      ? `rating ${unfinished.ratings[0]}`
      : unfinished
        ? `session #${unfinished.sessionId}`
        : ''

  return (
    <div className="page-container dashboard-page">
      <header className="page-header">
        <h1 className="page-title">{greeting}</h1>
        <p className="page-subtitle">{todayLabel}</p>
      </header>

      {ignoredFoldersNotice &&
      ignoredFoldersNotice.ignoredFolders.length > 0 &&
      !ignoredFoldersNotice.dismissed ? (
        <div
          className="classify-alert"
          role="status"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            marginBottom: 14
          }}
        >
          <span>{formatIgnoredFoldersNotice(ignoredFoldersNotice.ignoredFolders)}</span>
          <button
            type="button"
            className="btn btn--small"
            onClick={() => void handleDismissIgnoredFolders()}
          >
            Dismiss
          </button>
        </div>
      ) : null}

      {actionError ? (
        <p className="status-message status-message--error" role="alert">
          {actionError}
        </p>
      ) : null}
      {notice ? (
        <p className="status-message" role="status">
          {notice}
        </p>
      ) : null}

      <section className="dashboard-stats" aria-label="Today's stats">
        <div className="dashboard-stat">
          <strong>{summary.solvedToday}</strong>
          <span className="dashboard-stat-label">solved today</span>
        </div>
        <div className="dashboard-stat">
          <strong>{formatShortDuration(summary.activeTimeTodayMs)}</strong>
          <span className="dashboard-stat-label">active time today</span>
        </div>
        <div className="dashboard-stat">
          <strong>
            {summary.currentStreak} {summary.currentStreak === 1 ? 'day' : 'days'}
          </strong>
          <span className="dashboard-stat-label">
            current streak
            <span className="dashboard-streak-def">
              {' '}
              — a day with at least one solved or attempted outcome
            </span>
          </span>
        </div>
      </section>

      {unfinished ? (
        <section
          className={`dashboard-resume-row${needsRecovery ? ' dashboard-resume-row--recovery' : ''}`}
          aria-label={needsRecovery ? 'Session recovery prompt' : 'Unfinished session'}
        >
          <span className="dashboard-pause-icon" aria-hidden="true">
            &#10073;&#10073;
          </span>
          <div className="dashboard-resume-copy">
            <strong>
              {needsRecovery
                ? `Session paused after recovery · ${ratingTitle}`
                : `Unfinished session · ${ratingTitle}`}
            </strong>
            <div className="page-subtitle">
              {unfinished.doneCount} of {unfinished.totalCount} done ·{' '}
              {formatShortDuration(unfinished.activeTimeMs)} active ·{' '}
              {needsRecovery
                ? `paused at last recorded time (${formatRelativeDay(unfinished.lastSeenAt)})`
                : `${unfinished.status} · started ${formatRelativeDay(unfinished.startedAt)}`}
            </div>
          </div>
          <div className="dashboard-resume-actions">
            {needsRecovery ? (
              <>
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={() => void handleRecoveryDecision('end')}
                >
                  End
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={busy || !session}
                  onClick={() => setShowRecoveryReview(true)}
                >
                  Review
                </button>
                <button
                  type="button"
                  className="btn btn--primary"
                  disabled={busy}
                  onClick={() => void handleRecoveryDecision('resume')}
                >
                  Resume
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={() => void handleEndUnfinished()}
                >
                  End
                </button>
                <button
                  type="button"
                  className="btn btn--primary"
                  disabled={busy}
                  onClick={() => onOpenPractice()}
                >
                  Resume
                </button>
              </>
            )}
          </div>
        </section>
      ) : null}

      <section aria-labelledby="dashboard-pickup-heading">
        <h2 id="dashboard-pickup-heading" className="dashboard-section-label">
          Pick up where you left off
        </h2>
        {summary.pickUpList.length === 0 ? (
          <div className="dashboard-empty-inline">
            No attempted problems waiting right now. Start a practice session below or review your
            library.
          </div>
        ) : (
          <div className="dashboard-list">
            {summary.pickUpList.map((item) => {
              const cfUrl = buildCodeforcesProblemUrl(item.contestId, item.idx)
              const fullProblem = problemsById[item.problemId] ?? toClassifyProblemFallback(item)
              return (
                <div key={item.problemId} className="dashboard-row">
                  <span className="dashboard-row-id">{item.displayId}</span>
                  <span className="dashboard-row-name">{item.name ?? '—'}</span>
                  {item.rating !== null ? (
                    <span className="pill">{item.rating}</span>
                  ) : (
                    <span className="pill">—</span>
                  )}
                  <span className="dashboard-row-meta">
                    {formatAttempts(item.attempts)} · {formatRelativeDay(item.lastAttemptAt)}
                  </span>
                  <div className="dashboard-row-actions">
                    <button
                      type="button"
                      className="btn btn--small"
                      disabled={busy}
                      onClick={() => void handleResumeProblem(item)}
                    >
                      Resume
                    </button>
                    <button
                      type="button"
                      className="btn btn--small"
                      disabled={busy}
                      onClick={() =>
                        setPendingClassify({ problem: fullProblem, toStatus: 'later' })
                      }
                    >
                      Later
                    </button>
                    <button
                      type="button"
                      className="btn btn--small"
                      disabled={busy}
                      onClick={() => setPendingClassify({ problem: fullProblem, toStatus: 'todo' })}
                    >
                      Todo
                    </button>
                    <button
                      type="button"
                      className="btn btn--small"
                      disabled={busy}
                      onClick={() =>
                        setPendingClassify({ problem: fullProblem, toStatus: 'solved' })
                      }
                    >
                      Solved
                    </button>
                    <button
                      type="button"
                      className="btn btn--small"
                      disabled={busy}
                      onClick={() => void handleDismiss(item)}
                    >
                      Dismiss
                    </button>
                    {cfUrl ? (
                      <button
                        type="button"
                        className="btn btn--small"
                        onClick={() => void handleOpenExternal(item)}
                      >
                        Open
                      </button>
                    ) : null}
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </section>

      <section aria-labelledby="dashboard-start-heading">
        <h2 id="dashboard-start-heading" className="dashboard-section-label">
          Start practice
        </h2>
        <div className="dashboard-start-row">
          {summary.todoCountsByRating.length === 0 ? (
            <span className="page-subtitle">No todo problems with a rating yet.</span>
          ) : (
            summary.todoCountsByRating.map((entry) => {
              const isSelected = selectedRating === entry.rating
              return (
                <button
                  key={entry.rating}
                  type="button"
                  className={`pill pill-btn${isSelected ? ' pill-btn--selected' : ''}`}
                  aria-pressed={isSelected}
                  onClick={() => setSelectedRating(entry.rating)}
                >
                  {entry.rating} · {entry.count} todo
                </button>
              )
            })
          )}
          <div className="dashboard-start-spacer" />
          <button type="button" className="btn btn--primary" onClick={handleStartPractice}>
            Start
          </button>
        </div>
      </section>

      {pendingClassify ? (
        <ClassifyDialog
          problem={pendingClassify.problem}
          lockedToStatus={pendingClassify.toStatus}
          title={`Mark ${pendingClassify.problem.displayId} as ${pendingClassify.toStatus}`}
          subtitle="Confirm the status update and file move before applying."
          onClose={() => setPendingClassify(null)}
          onClassified={async (_updated, message) => {
            setPendingClassify(null)
            setNotice(message)
            onProblemsChanged()
            await loadDashboard()
          }}
        />
      ) : null}

      {showRecoveryReview && session ? (
        <RecoveryReviewDialog
          session={session}
          problemLabels={problemLabels}
          busy={busy}
          onSessionChange={(next) => {
            onSessionChange(next)
            void loadDashboard()
          }}
          onResume={() => void handleRecoveryDecision('resume')}
          onEnd={() => void handleRecoveryDecision('end')}
          onClose={() => setShowRecoveryReview(false)}
        />
      ) : null}
    </div>
  )
}
