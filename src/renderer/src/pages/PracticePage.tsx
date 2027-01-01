import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  buildCodeforcesProblemUrl,
  isValidRating,
  PRACTICE_OUTCOME_SHORTCUT_HINT,
  type PracticeSessionSnapshot,
  type ProblemAttemptHistorySummary,
  type SessionOutcome
} from '../../../shared/browserSafe'
import type { CatalogueSearchItem, ProblemListItem, ProblemStatus } from '../../../shared/ipc'
import { ClassifyDialog } from '../components/ClassifyDialog'
import { FocusTrapDialog } from '../components/FocusTrapDialog'
import { RecoveryReviewDialog, type ProblemLabelInfo } from '../components/RecoveryReviewDialog'
import {
  computeDisplayProblemElapsedMs,
  computeDisplaySessionElapsedMs,
  formatElapsedTime,
  formatShortDuration,
  getNextPendingProblemId,
  getSessionProgressCounts,
  mapPracticeShortcutKey,
  shouldShowProblemTags
} from '../features/practice/practiceModel'

const BUILDER_STATUS_OPTIONS: readonly {
  value: 'all' | 'todo' | 'attempted' | 'later'
  label: string
}[] = [
  { value: 'all', label: 'Todo, Attempted & Later' },
  { value: 'todo', label: 'Todo' },
  { value: 'attempted', label: 'Attempted' },
  { value: 'later', label: 'Later' }
]

const STATUS_LABELS: Record<ProblemStatus, string> = {
  unreviewed: 'Unreviewed',
  todo: 'Todo',
  attempted: 'Attempted',
  later: 'Later',
  solved: 'Solved'
}

const OUTCOME_LABELS: Record<SessionOutcome, string> = {
  pending: 'Pending',
  solved: 'Solved',
  attempted: 'Attempted',
  later: 'Later',
  skipped: 'Skipped'
}

interface PracticePageProps {
  session: PracticeSessionSnapshot | null
  sessionLoaded: boolean
  showTagsDuringPractice: boolean
  onSessionChange: (next: PracticeSessionSnapshot | null) => void
  onProblemsChanged: () => void
  refreshToken: number
  preselectRating?: number | null
  preAddProblemId?: number | null
}

function getEffectiveRating(problem: ProblemListItem): number | null {
  return problem.catalogueRating ?? problem.groupRating ?? null
}

function getSessionTitle(
  snapshot: PracticeSessionSnapshot,
  problemsById: Map<number, ProblemListItem>
): string {
  const ratings = new Set<number>()
  for (const entry of snapshot.queue) {
    const p = problemsById.get(entry.problemId)
    const r = p ? getEffectiveRating(p) : null
    if (r !== null) ratings.add(r)
  }
  if (ratings.size === 1) {
    return `Session · rating ${Array.from(ratings)[0]}`
  }
  return `Session · #${snapshot.session.id}`
}

export function PracticePage({
  session,
  sessionLoaded,
  showTagsDuringPractice,
  onSessionChange,
  onProblemsChanged,
  refreshToken,
  preselectRating = null,
  preAddProblemId = null
}: PracticePageProps): React.JSX.Element {
  const [problems, setProblems] = useState<ProblemListItem[]>([])
  const [loadingProblems, setLoadingProblems] = useState(true)
  const [problemsError, setProblemsError] = useState<string | null>(null)

  // Builder state
  const [selectedRating, setSelectedRating] = useState<number | null>(() => preselectRating)
  const [builderStatusFilter, setBuilderStatusFilter] = useState<
    'all' | 'todo' | 'attempted' | 'later'
  >('all')
  const [builderQueueIds, setBuilderQueueIds] = useState<number[]>(() =>
    preAddProblemId !== null ? [preAddProblemId] : []
  )
  const [targetCountInput, setTargetCountInput] = useState('')
  const [targetMinutesInput, setTargetMinutesInput] = useState('')
  const [startingSession, setStartingSession] = useState(false)

  // Add by ID state
  const [addIdInput, setAddIdInput] = useState('')
  const [addRatingInput, setAddRatingInput] = useState('')
  const [addBusy, setAddBusy] = useState(false)
  const [pendingVerifyWarning, setPendingVerifyWarning] = useState<{
    problemId: string
    groupRating: number
    message: string
  } | null>(null)
  const [pendingFolderConfirm, setPendingFolderConfirm] = useState<{
    problemId: string
    groupRating: number
    ratingFolderName: string
  } | null>(null)

  // Catalogue search state
  const [catalogueQuery, setCatalogueQuery] = useState('')
  const [catalogueResults, setCatalogueResults] = useState<CatalogueSearchItem[]>([])
  const [catalogueLoading, setCatalogueLoading] = useState(false)
  const [catalogueError, setCatalogueError] = useState<string | null>(null)

  // View state inside Practice
  const [inSessionView, setInSessionView] = useState(false)
  const [showRecoveryReview, setShowRecoveryReview] = useState(false)
  const [showAddInSession, setShowAddInSession] = useState(false)
  const [finishModalOpen, setFinishModalOpen] = useState(false)
  const [pendingOutcomeDialog, setPendingOutcomeDialog] = useState<{
    problem: ProblemListItem
    toStatus: 'solved' | 'attempted' | 'later'
  } | null>(null)

  // Feedback
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busyAction, setBusyAction] = useState(false)

  // Attempt history for current problem
  const [attemptHistory, setAttemptHistory] = useState<ProblemAttemptHistorySummary | null>(null)

  // Display tick (renderer display only; DB segments stay source of truth)
  const [nowMs, setNowMs] = useState(() => Date.now())

  const isRunningActive = session !== null && session.session.status === 'active'
  useEffect(() => {
    if (!isRunningActive) return
    const timer = window.setInterval(() => {
      setNowMs(Date.now())
    }, 1000)
    return () => window.clearInterval(timer)
  }, [isRunningActive])

  const loadProblems = useCallback(async (): Promise<ProblemListItem[]> => {
    setLoadingProblems(true)
    setProblemsError(null)
    try {
      const payload = await window.companion.listProblems()
      setProblems(payload.problems)
      return payload.problems
    } catch (err) {
      setProblemsError(err instanceof Error ? err.message : 'Unable to load problems.')
      return []
    } finally {
      setLoadingProblems(false)
    }
  }, [])

  useEffect(() => {
    let active = true
    window.companion
      .listProblems()
      .then((payload) => {
        if (active) {
          setProblems(payload.problems)
          setProblemsError(null)
          setLoadingProblems(false)
        }
      })
      .catch((err) => {
        if (active) {
          setProblemsError(err instanceof Error ? err.message : 'Unable to load problems.')
          setLoadingProblems(false)
        }
      })
    return () => {
      active = false
    }
  }, [refreshToken])

  const problemsById = useMemo(() => {
    const map = new Map<number, ProblemListItem>()
    for (const p of problems) {
      map.set(p.id, p)
    }
    return map
  }, [problems])

  const problemLabels = useMemo<Record<number, ProblemLabelInfo>>(() => {
    const out: Record<number, ProblemLabelInfo> = {}
    for (const p of problems) {
      out[p.id] = { displayId: p.displayId, name: p.name }
    }
    return out
  }, [problems])

  const availableRatings = useMemo(() => {
    const set = new Set<number>()
    for (const p of problems) {
      if (p.status === 'todo' || p.status === 'attempted' || p.status === 'later') {
        const r = getEffectiveRating(p)
        if (r !== null) set.add(r)
      }
    }
    return Array.from(set).sort((a, b) => a - b)
  }, [problems])

  const builderCandidates = useMemo(() => {
    return problems.filter((p) => {
      if (p.status !== 'todo' && p.status !== 'attempted' && p.status !== 'later') {
        return false
      }
      if (builderStatusFilter !== 'all' && p.status !== builderStatusFilter) {
        return false
      }
      if (selectedRating !== null && getEffectiveRating(p) !== selectedRating) {
        return false
      }
      return true
    })
  }, [problems, builderStatusFilter, selectedRating])

  const ensureCurrentTodoFileIfNeeded = useCallback(
    async (snapshot: PracticeSessionSnapshot, problemId: number | null): Promise<void> => {
      if (!problemId || snapshot.session.status !== 'active') return
      const res = await window.companion.ensureTodoFile({
        problemId,
        sessionId: snapshot.session.id
      })
      if (!res.ok) {
        setError(res.error ?? 'Could not create the empty starter file for this problem.')
        return
      }
      if (res.problem) {
        setProblems((prev) =>
          prev.map((item) => (item.id === res.problem!.id ? res.problem! : item))
        )
        onProblemsChanged()
      }
      if (res.created && res.relPath) {
        setNotice(`Created empty file ${res.relPath}.`)
      } else if (res.reusedExisting && res.skippedReason !== 'already_linked' && res.relPath) {
        setNotice(`Linked existing file ${res.relPath}.`)
      }
    },
    [onProblemsChanged]
  )

  // Load attempt history whenever current problem changes
  const currentProblemId = session?.session.currentProblemId ?? null
  useEffect(() => {
    if (!currentProblemId) {
      return
    }
    let active = true
    window.companion
      .getAttemptHistory({ problemId: currentProblemId })
      .then((hist) => {
        if (active) setAttemptHistory(hist)
      })
      .catch(() => {
        if (active) setAttemptHistory(null)
      })
    return () => {
      active = false
    }
  }, [currentProblemId, session?.queue])

  const visibleAttemptHistory =
    attemptHistory && attemptHistory.problemId === currentProblemId ? attemptHistory : null

  const currentProblem =
    currentProblemId !== null ? (problemsById.get(currentProblemId) ?? null) : null
  const currentQueueEntry = useMemo(() => {
    if (!session || currentProblemId === null) return null
    return session.queue.find((q) => q.problemId === currentProblemId) ?? null
  }, [session, currentProblemId])

  const addProblemToQueue = useCallback(
    async (problemId: number): Promise<void> => {
      setError(null)
      if (session && inSessionView) {
        try {
          const next = await window.companion.updateSessionQueue({
            sessionId: session.session.id,
            type: 'add',
            problemIds: [problemId]
          })
          onSessionChange(next)
          setNotice('Added problem to session queue.')
        } catch (err) {
          setError(err instanceof Error ? err.message : 'Could not add problem to queue.')
        }
        return
      }
      setBuilderQueueIds((prev) => (prev.includes(problemId) ? prev : [...prev, problemId]))
    },
    [inSessionView, onSessionChange, session]
  )

  const handleAddById = async (
    confirmCreateRatingFolder = false,
    skipVerify = false
  ): Promise<void> => {
    const trimmedId = addIdInput.trim()
    const parsedRating = Number.parseInt(addRatingInput.trim(), 10)
    if (!trimmedId) {
      setError('Enter a Codeforces problem ID (for example 1367B).')
      return
    }
    if (!isValidRating(parsedRating)) {
      setError('Enter a valid rating folder between 800 and 3500 in steps of 100.')
      return
    }

    setAddBusy(true)
    setError(null)
    setNotice(null)
    try {
      const existing = problems.find(
        (p) => p.displayId.toLowerCase() === trimmedId.replace(/\s+/g, '').toLowerCase()
      )
      if (existing) {
        await addProblemToQueue(existing.id)
        setAddIdInput('')
        setPendingFolderConfirm(null)
        setPendingVerifyWarning(null)
        return
      }

      let effectiveRating = parsedRating
      if (!skipVerify && !confirmCreateRatingFolder) {
        const lookup = await window.companion.lookupCatalogueProblem({ problemId: trimmedId })
        if (lookup.status === 'invalid_id') {
          setError(lookup.message)
          return
        }
        if (lookup.status === 'not_found' || lookup.status === 'catalogue_empty') {
          setPendingVerifyWarning({
            problemId: trimmedId,
            groupRating: parsedRating,
            message: lookup.message
          })
          return
        }
        if (lookup.entry.rating !== null && isValidRating(lookup.entry.rating)) {
          effectiveRating = lookup.entry.rating
          setAddRatingInput(String(effectiveRating))
        }
      }

      const res = await window.companion.addProblem({
        problemId: trimmedId,
        groupRating: effectiveRating,
        confirmCreateRatingFolder
      })
      if (res.needsRatingFolderConfirm) {
        setPendingFolderConfirm({
          problemId: trimmedId,
          groupRating: effectiveRating,
          ratingFolderName: res.ratingFolderName
        })
        return
      }
      setPendingFolderConfirm(null)
      setPendingVerifyWarning(null)
      if (res.problem) {
        await loadProblems()
        onProblemsChanged()
        await addProblemToQueue(res.problem.id)
        setAddIdInput('')
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add problem.')
    } finally {
      setAddBusy(false)
    }
  }

  const handleSearchCatalogue = async (): Promise<void> => {
    setCatalogueLoading(true)
    setCatalogueError(null)
    try {
      const results = await window.companion.searchCatalogue({
        query: catalogueQuery.trim() || undefined,
        rating: selectedRating ?? undefined,
        limit: 20
      })
      setCatalogueResults(results)
      if (results.length === 0) {
        setCatalogueError(
          'No matching problems in the cached catalogue. Sync catalogue in Settings if empty.'
        )
      }
    } catch (err) {
      setCatalogueError(err instanceof Error ? err.message : 'Could not search catalogue.')
    } finally {
      setCatalogueLoading(false)
    }
  }

  const handleAddFromCatalogue = async (entry: CatalogueSearchItem): Promise<void> => {
    setError(null)
    setNotice(null)
    const existing = problems.find(
      (p) =>
        p.contestId === entry.contestId && p.idx?.toUpperCase() === entry.problemIndex.toUpperCase()
    )
    if (existing) {
      await addProblemToQueue(existing.id)
      return
    }
    const targetRating = entry.rating ?? selectedRating
    if (!targetRating) {
      setError(`Choose a rating before adding ${entry.displayId} (no rating in catalogue).`)
      return
    }
    try {
      const res = await window.companion.addProblem({
        problemId: entry.displayId,
        groupRating: targetRating,
        confirmCreateRatingFolder: false
      })
      if (res.needsRatingFolderConfirm) {
        setAddIdInput(entry.displayId)
        setAddRatingInput(String(targetRating))
        setPendingFolderConfirm({
          problemId: entry.displayId,
          groupRating: targetRating,
          ratingFolderName: res.ratingFolderName
        })
        return
      }
      if (res.problem) {
        await loadProblems()
        onProblemsChanged()
        await addProblemToQueue(res.problem.id)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : `Could not add ${entry.displayId}.`)
    }
  }

  const moveBuilderItem = (index: number, delta: number): void => {
    setBuilderQueueIds((prev) => {
      const nextIndex = index + delta
      if (nextIndex < 0 || nextIndex >= prev.length) return prev
      const copy = [...prev]
      const [moved] = copy.splice(index, 1)
      copy.splice(nextIndex, 0, moved)
      return copy
    })
  }

  const handleStartSession = async (): Promise<void> => {
    if (builderQueueIds.length === 0) {
      setError('Add at least one problem to the queue before starting a session.')
      return
    }
    const targetCount = targetCountInput.trim()
      ? Number.parseInt(targetCountInput.trim(), 10)
      : null
    const targetMinutes = targetMinutesInput.trim()
      ? Number.parseInt(targetMinutesInput.trim(), 10)
      : null
    if (targetCount !== null && (!Number.isInteger(targetCount) || targetCount <= 0)) {
      setError('Target problem count must be a positive whole number.')
      return
    }
    if (targetMinutes !== null && (!Number.isInteger(targetMinutes) || targetMinutes <= 0)) {
      setError('Target minutes must be a positive whole number.')
      return
    }

    setStartingSession(true)
    setError(null)
    setNotice(null)
    try {
      const snapshot = await window.companion.startSession({
        problemIds: builderQueueIds,
        currentProblemId: builderQueueIds[0],
        targetCount,
        targetMinutes
      })
      onSessionChange(snapshot)
      setNowMs(Date.now())
      setInSessionView(true)
      setBuilderQueueIds([])
      await ensureCurrentTodoFileIfNeeded(snapshot, snapshot.session.currentProblemId)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start practice session.')
    } finally {
      setStartingSession(false)
    }
  }

  const handleRecoveryDecision = async (decision: 'resume' | 'review' | 'end'): Promise<void> => {
    if (!session) return
    setBusyAction(true)
    setError(null)
    setNotice(null)
    try {
      const next = await window.companion.recoverSessionDecision({
        sessionId: session.session.id,
        decision
      })
      setNowMs(Date.now())
      if (decision === 'end') {
        onSessionChange(null)
        setInSessionView(false)
        setShowRecoveryReview(false)
        setNotice(`Ended session #${session.session.id} at last recorded time.`)
        return
      }
      onSessionChange(next)
      if (decision === 'review') {
        setShowRecoveryReview(true)
      } else {
        setShowRecoveryReview(false)
        setInSessionView(true)
        await ensureCurrentTodoFileIfNeeded(next, next.session.currentProblemId)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not apply recovery choice.')
    } finally {
      setBusyAction(false)
    }
  }

  const handlePauseOrResume = async (): Promise<void> => {
    if (!session) return
    setBusyAction(true)
    setError(null)
    try {
      const next =
        session.session.status === 'active'
          ? await window.companion.pauseSession({ sessionId: session.session.id })
          : await window.companion.resumeSession({ sessionId: session.session.id })
      setNowMs(window.Date.now())
      onSessionChange(next)
      if (next.session.status === 'active') {
        await ensureCurrentTodoFileIfNeeded(next, next.session.currentProblemId)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update session state.')
    } finally {
      setBusyAction(false)
    }
  }

  const handleFinishSession = async (): Promise<void> => {
    if (!session) return
    setBusyAction(true)
    setError(null)
    try {
      const finished = await window.companion.finishSession({ sessionId: session.session.id })
      const counts = getSessionProgressCounts(finished)
      onSessionChange(null)
      setInSessionView(false)
      setFinishModalOpen(false)
      setShowRecoveryReview(false)
      setNotice(
        `Finished session #${finished.session.id}: ${counts.solvedCount} solved, ${counts.attemptedCount} attempted, ${counts.laterCount} later · ${formatShortDuration(finished.totalActiveTimeMs)} active.`
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not finish session.')
    } finally {
      setBusyAction(false)
    }
  }

  const handleSwitchQueueProblem = async (problemId: number): Promise<void> => {
    if (!session) return
    setError(null)
    try {
      const next = await window.companion.setSessionCurrentProblem({
        sessionId: session.session.id,
        problemId
      })
      setNowMs(window.Date.now())
      onSessionChange(next)
      if (next.session.status === 'active') {
        await ensureCurrentTodoFileIfNeeded(next, problemId)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not switch problem.')
    }
  }

  const advanceAfterOutcome = useCallback(
    async (
      afterOutcomeSnapshot: PracticeSessionSnapshot,
      previousProblemId: number
    ): Promise<void> => {
      const nextProblemId = getNextPendingProblemId(afterOutcomeSnapshot.queue, previousProblemId)
      if (nextProblemId === null) {
        onSessionChange(afterOutcomeSnapshot)
        return
      }
      const advanced = await window.companion.setSessionCurrentProblem({
        sessionId: afterOutcomeSnapshot.session.id,
        problemId: nextProblemId
      })
      setNowMs(Date.now())
      onSessionChange(advanced)
      if (advanced.session.status === 'active') {
        await ensureCurrentTodoFileIfNeeded(advanced, nextProblemId)
      }
    },
    [ensureCurrentTodoFileIfNeeded, onSessionChange]
  )

  const recordOutcomeAndAdvance = useCallback(
    async (
      outcome: Exclude<SessionOutcome, 'pending'>,
      previousProblemId: number
    ): Promise<void> => {
      if (!session) return
      const afterOutcome = await window.companion.recordSessionOutcome({
        sessionId: session.session.id,
        outcome
      })
      await advanceAfterOutcome(afterOutcome, previousProblemId)
    },
    [advanceAfterOutcome, session]
  )

  const handleOutcomeClick = useCallback(
    async (outcome: Exclude<SessionOutcome, 'pending'>): Promise<void> => {
      if (!session || !currentProblem) return
      setError(null)
      setNotice(null)

      if (outcome === 'skipped') {
        setBusyAction(true)
        try {
          await recordOutcomeAndAdvance('skipped', currentProblem.id)
          setNotice(`Skipped ${currentProblem.displayId}. Status and file unchanged.`)
        } catch (err) {
          setError(err instanceof Error ? err.message : 'Could not skip problem.')
        } finally {
          setBusyAction(false)
        }
        return
      }

      const targetStatus: 'solved' | 'attempted' | 'later' = outcome
      if (currentProblem.status === targetStatus) {
        setBusyAction(true)
        try {
          await recordOutcomeAndAdvance(outcome, currentProblem.id)
          setNotice(`Recorded ${OUTCOME_LABELS[outcome]} for ${currentProblem.displayId}.`)
        } catch (err) {
          setError(err instanceof Error ? err.message : 'Could not record outcome.')
        } finally {
          setBusyAction(false)
        }
        return
      }

      if (currentProblem.relPath === null) {
        // Status-only change (no file on disk)
        setBusyAction(true)
        try {
          const classified = await window.companion.classifyProblem({
            problemId: currentProblem.id,
            toStatus: targetStatus,
            sessionId: session.session.id
          })
          if (!classified.ok || !classified.problem) {
            setError(classified.error ?? 'Could not update problem status.')
            return
          }
          setProblems((prev) =>
            prev.map((item) => (item.id === classified.problem!.id ? classified.problem! : item))
          )
          onProblemsChanged()
          await recordOutcomeAndAdvance(outcome, currentProblem.id)
          setNotice(
            `Marked ${currentProblem.displayId} as ${STATUS_LABELS[targetStatus]} (status only, no local file).`
          )
        } catch (err) {
          setError(err instanceof Error ? err.message : 'Could not update problem status.')
        } finally {
          setBusyAction(false)
        }
        return
      }

      // Problem has a file and status changes: open move confirmation dialog first.
      setPendingOutcomeDialog({ problem: currentProblem, toStatus: targetStatus })
    },
    [currentProblem, onProblemsChanged, recordOutcomeAndAdvance, session]
  )

  const handleOpenOnCodeforces = async (): Promise<void> => {
    if (!currentProblem) return
    const url = buildCodeforcesProblemUrl(currentProblem.contestId, currentProblem.idx)
    if (!url) {
      setError('This problem has no valid Codeforces contest ID and index.')
      return
    }
    try {
      await window.companion.openExternal({ url })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not open Codeforces link.')
    }
  }

  const handleRevealCurrentFile = async (): Promise<void> => {
    if (!currentProblem?.relPath) return
    try {
      await window.companion.revealFile({ path: currentProblem.relPath })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not reveal file in Explorer.')
    }
  }

  // Keyboard shortcuts: S, A, L, K (only in running view, not in inputs, no modals open)
  useEffect(() => {
    if (!inSessionView || !session || !currentProblem || pendingOutcomeDialog || finishModalOpen) {
      return
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      const action = mapPracticeShortcutKey(event)
      if (!action) return
      event.preventDefault()
      if (action === 'skip') {
        void handleOutcomeClick('skipped')
      } else {
        void handleOutcomeClick(action)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [
    currentProblem,
    finishModalOpen,
    handleOutcomeClick,
    inSessionView,
    pendingOutcomeDialog,
    session
  ])

  if (!sessionLoaded) {
    return (
      <section className="page-container">
        <header className="page-header">
          <h1 className="page-title">Practice</h1>
          <p className="page-subtitle">Loading session state...</p>
        </header>
      </section>
    )
  }

  // 1) Running / in-session view
  if (session && inSessionView) {
    const progress = getSessionProgressCounts(session)
    const sessionElapsedMs = computeDisplaySessionElapsedMs(session, nowMs)
    const problemElapsedMs = currentProblem
      ? computeDisplayProblemElapsedMs(session, currentProblem.id, nowMs)
      : 0
    const isPaused = session.session.status === 'paused'
    const cfUrl = currentProblem
      ? buildCodeforcesProblemUrl(currentProblem.contestId, currentProblem.idx)
      : null
    const revealDisabled = !currentProblem?.relPath
    const tagsVisible = currentProblem
      ? shouldShowProblemTags({
          problemStatus: currentProblem.status,
          sessionOutcome: currentQueueEntry?.outcome,
          showTagsDuringPractice
        })
      : false

    return (
      <div className="practice-frame">
        <div className="practice-topbar">
          <b className="practice-session-name">{getSessionTitle(session, problemsById)}</b>
          <span className="practice-meta">
            {progress.doneCount} of {progress.totalCount} done
            {session.session.targetCount ? ` · goal ${session.session.targetCount}` : ''}
          </span>
          <span className="practice-spacer" />
          <span className="practice-timer" aria-label="Session timer">
            {formatElapsedTime(sessionElapsedMs)}
          </span>
          <button
            type="button"
            className="btn"
            disabled={busyAction}
            onClick={() => void handlePauseOrResume()}
          >
            {isPaused ? 'Resume' : 'Pause'}
          </button>
          <button
            type="button"
            className="btn"
            disabled={busyAction}
            onClick={() => setFinishModalOpen(true)}
          >
            Finish
          </button>
        </div>

        <div className="practice-body">
          <aside className="practice-queue" aria-label="Session queue">
            <div className="practice-queue-label">Queue</div>
            {session.queue.map((entry) => {
              const p = problemsById.get(entry.problemId)
              const isCurrent = entry.problemId === currentProblemId
              const isDone = entry.outcome !== 'pending' && entry.outcome !== 'skipped'
              return (
                <button
                  key={entry.problemId}
                  type="button"
                  className={`practice-q-item${isCurrent ? ' practice-q-item--current' : ''}${isDone ? ' practice-q-item--done' : ''}`}
                  aria-current={isCurrent ? 'true' : undefined}
                  onClick={() => void handleSwitchQueueProblem(entry.problemId)}
                >
                  {isCurrent ? <span className="practice-dot" aria-hidden="true" /> : null}
                  <span className="practice-q-id">{p ? p.displayId : `#${entry.problemId}`}</span>
                  {entry.outcome !== 'pending' ? (
                    <span className="practice-q-outcome">{OUTCOME_LABELS[entry.outcome]}</span>
                  ) : null}
                </button>
              )
            })}
            <button
              type="button"
              className="practice-q-item practice-q-add"
              onClick={() => setShowAddInSession((prev) => !prev)}
            >
              + Add problem
            </button>

            {showAddInSession ? (
              <div className="practice-inline-add">
                <input
                  type="text"
                  className="text-input"
                  placeholder="e.g. 1367B"
                  aria-label="Problem ID to add"
                  value={addIdInput}
                  onChange={(e) => setAddIdInput(e.target.value)}
                />
                <input
                  type="number"
                  className="text-input"
                  placeholder="Rating (e.g. 1000)"
                  aria-label="Rating for new problem"
                  value={addRatingInput}
                  onChange={(e) => setAddRatingInput(e.target.value)}
                />
                <button
                  type="button"
                  className="btn btn--small btn--primary"
                  disabled={addBusy}
                  onClick={() => void handleAddById(false)}
                >
                  {addBusy ? 'Adding...' : 'Add'}
                </button>
              </div>
            ) : null}
          </aside>

          <section className="practice-main">
            {isPaused ? (
              <div className="classify-alert classify-alert--warning" role="status">
                <strong>Session paused.</strong> Timers are stopped until you press Resume.
              </div>
            ) : null}

            {notice ? (
              <p className="status-message status-message--ok" role="status">
                {notice}
              </p>
            ) : null}

            {error ? (
              <p className="status-message status-message--error" role="alert">
                {error}
              </p>
            ) : null}

            {currentProblem ? (
              <>
                <div className="practice-meta">
                  {getEffectiveRating(currentProblem) !== null
                    ? `Rating ${getEffectiveRating(currentProblem)}`
                    : 'Unrated'}
                  {' · '}
                  {visibleAttemptHistory && visibleAttemptHistory.attemptCount > 0
                    ? `attempted ${visibleAttemptHistory.attemptCount} ${visibleAttemptHistory.attemptCount === 1 ? 'time' : 'times'} before`
                    : 'no previous session attempts'}
                </div>

                <h1 className="page-title practice-problem-title">
                  {currentProblem.displayId}
                  {currentProblem.name ? ` · ${currentProblem.name}` : ''}
                </h1>

                <div className="practice-tags-row">
                  {tagsVisible ? (
                    currentProblem.tags.length > 0 ? (
                      currentProblem.tags.map((tag) => (
                        <span key={tag} className="pill">
                          {tag}
                        </span>
                      ))
                    ) : (
                      <span className="pill">No tags available</span>
                    )
                  ) : (
                    <span className="pill">Tags hidden until solved</span>
                  )}
                </div>

                <div className="practice-timer-row">
                  <span className="practice-big-timer" aria-label="Current problem timer">
                    {formatElapsedTime(problemElapsedMs)}
                  </span>
                  <span className="practice-meta">
                    on this problem (approx.)
                    {visibleAttemptHistory && visibleAttemptHistory.totalActiveTimeMs > 0
                      ? ` · ${formatShortDuration(visibleAttemptHistory.totalActiveTimeMs)} total recorded`
                      : ''}
                  </span>
                </div>

                <div className="practice-links-row">
                  <button
                    type="button"
                    className="btn"
                    disabled={!cfUrl}
                    title={cfUrl ? `Open ${cfUrl}` : 'No Codeforces problem ID available'}
                    onClick={() => void handleOpenOnCodeforces()}
                  >
                    Open on Codeforces
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={revealDisabled}
                    title={
                      revealDisabled
                        ? 'No local file is linked to this problem yet.'
                        : `Reveal ${currentProblem.relPath}`
                    }
                    onClick={() => void handleRevealCurrentFile()}
                  >
                    Reveal file
                  </button>
                </div>

                <div className="practice-actions">
                  <button
                    type="button"
                    className="btn btn--primary"
                    disabled={busyAction}
                    onClick={() => void handleOutcomeClick('solved')}
                  >
                    Solved
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={busyAction}
                    onClick={() => void handleOutcomeClick('attempted')}
                  >
                    Attempted
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={busyAction}
                    onClick={() => void handleOutcomeClick('later')}
                  >
                    Later
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={busyAction}
                    onClick={() => void handleOutcomeClick('skipped')}
                  >
                    Skip
                  </button>
                  <span className="practice-spacer" />
                  <span className="practice-meta">{PRACTICE_OUTCOME_SHORTCUT_HINT}</span>
                </div>

                <p className="practice-hint">
                  {currentProblem.relPath
                    ? `Marking Solved, Attempted, or Later asks to confirm before moving ${currentProblem.relPath}. Skip leaves status and file unchanged.`
                    : 'No local file yet: outcomes update status only. Skip leaves status unchanged.'}
                </p>
              </>
            ) : (
              <div className="empty-panel">
                <h2 className="empty-panel-title">Queue finished</h2>
                <p className="empty-panel-body">
                  All pending problems in this session have been handled. Finish the session or pick
                  a problem from the queue on the left to revisit.
                </p>
                <div className="settings-actions" style={{ marginTop: 14 }}>
                  <button
                    type="button"
                    className="btn btn--primary"
                    onClick={() => setFinishModalOpen(true)}
                  >
                    Finish session
                  </button>
                </div>
              </div>
            )}
          </section>
        </div>

        {pendingOutcomeDialog ? (
          <ClassifyDialog
            problem={pendingOutcomeDialog.problem}
            lockedToStatus={pendingOutcomeDialog.toStatus}
            sessionId={session.session.id}
            title={`Mark ${pendingOutcomeDialog.problem.displayId} as ${STATUS_LABELS[pendingOutcomeDialog.toStatus]}`}
            subtitle="Confirm the exact file move before recording this session outcome."
            onClose={() => setPendingOutcomeDialog(null)}
            onClassified={(updated) => {
              const targetStatus = pendingOutcomeDialog.toStatus
              setPendingOutcomeDialog(null)
              setProblems((prev) => prev.map((item) => (item.id === updated.id ? updated : item)))
              onProblemsChanged()
              void recordOutcomeAndAdvance(targetStatus, updated.id)
                .then(() => {
                  setNotice(`Marked ${updated.displayId} as ${STATUS_LABELS[targetStatus]}.`)
                })
                .catch((err) => {
                  setError(err instanceof Error ? err.message : 'Could not record outcome.')
                })
            }}
          />
        ) : null}

        {finishModalOpen ? (
          <div className="modal-backdrop" role="presentation">
            <FocusTrapDialog
              className="modal-dialog"
              ariaLabelledBy="finish-session-title"
              onClose={() => setFinishModalOpen(false)}
              disableEscape={busyAction}
            >
              <div className="modal-header">
                <h2 id="finish-session-title" className="modal-title">
                  Finish session?
                </h2>
                <p className="modal-subtitle">
                  Review the session summary before ending. Daily reports are generated later.
                </p>
              </div>
              <div className="modal-body">
                <div className="classify-summary">
                  <div className="classify-summary-row">
                    <span className="classify-summary-label">Problems in queue</span>
                    <span className="classify-summary-value">{progress.totalCount}</span>
                  </div>
                  <div className="classify-summary-row">
                    <span className="classify-summary-label">Outcomes</span>
                    <span className="classify-summary-value">
                      {progress.solvedCount} solved · {progress.attemptedCount} attempted ·{' '}
                      {progress.laterCount} later · {progress.skippedCount} skipped
                    </span>
                  </div>
                  <div className="classify-summary-row">
                    <span className="classify-summary-label">Active time</span>
                    <span className="classify-summary-value">
                      {formatShortDuration(sessionElapsedMs)}
                    </span>
                  </div>
                </div>
              </div>
              <div className="modal-footer">
                <button
                  type="button"
                  className="btn"
                  disabled={busyAction}
                  onClick={() => setFinishModalOpen(false)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn btn--primary"
                  disabled={busyAction}
                  onClick={() => void handleFinishSession()}
                >
                  {busyAction ? 'Finishing...' : 'Finish session'}
                </button>
              </div>
            </FocusTrapDialog>
          </div>
        ) : null}
      </div>
    )
  }

  // 2) No-session state OR unfinished / recovery session banner
  return (
    <section className="page-container">
      <header className="page-header">
        <h1 className="page-title">Practice</h1>
        <p className="page-subtitle">
          Pick a rating or browse freely, build a queue, and start a timed practice session.
        </p>
      </header>

      {notice ? (
        <p className="status-message status-message--ok" role="status">
          {notice}
        </p>
      ) : null}

      {error ? (
        <p className="status-message status-message--error" role="alert">
          {error}
        </p>
      ) : null}

      {session ? (
        <div className="empty-panel">
          {session.session.needsRecoveryDecision ? (
            <>
              <h2 className="empty-panel-title">Session paused after recovery</h2>
              <p className="empty-panel-body">
                An unfinished session (#{session.session.id}) was paused at its last recorded
                heartbeat so closed or sleep time was not counted. Recorded active time:{' '}
                <strong>{formatShortDuration(session.totalActiveTimeMs)}</strong>.
              </p>
              <div className="settings-actions" style={{ marginTop: 14 }}>
                <button
                  type="button"
                  className="btn btn--primary"
                  disabled={busyAction}
                  onClick={() => void handleRecoveryDecision('resume')}
                >
                  Resume
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={busyAction}
                  onClick={() => setShowRecoveryReview(true)}
                >
                  Review
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={busyAction}
                  onClick={() => void handleRecoveryDecision('end')}
                >
                  End
                </button>
              </div>
              {showRecoveryReview ? (
                <RecoveryReviewDialog
                  session={session}
                  problemLabels={problemLabels}
                  busy={busyAction}
                  onSessionChange={onSessionChange}
                  onResume={() => void handleRecoveryDecision('resume')}
                  onEnd={() => void handleRecoveryDecision('end')}
                  onClose={() => setShowRecoveryReview(false)}
                />
              ) : null}
            </>
          ) : (
            <>
              <h2 className="empty-panel-title">
                Unfinished session · {getSessionTitle(session, problemsById)}
              </h2>
              <p className="empty-panel-body">
                {getSessionProgressCounts(session).doneCount} of {session.queue.length} done ·{' '}
                {formatShortDuration(session.totalActiveTimeMs)} active ·{' '}
                {session.session.status === 'paused' ? 'paused' : 'active'}.
              </p>
              {showRecoveryReview ? (
                <div className="classify-summary" style={{ marginTop: 12 }}>
                  {session.queue.map((entry) => {
                    const p = problemsById.get(entry.problemId)
                    const t = session.problemActiveTimeMs[entry.problemId] ?? 0
                    return (
                      <div key={entry.problemId} className="classify-summary-row">
                        <span className="classify-summary-label">
                          {p
                            ? `${p.displayId}${p.name ? ` · ${p.name}` : ''}`
                            : `#${entry.problemId}`}
                        </span>
                        <span className="classify-summary-value">
                          {OUTCOME_LABELS[entry.outcome]} · {formatShortDuration(t)}
                        </span>
                      </div>
                    )
                  })}
                </div>
              ) : null}
              <div className="settings-actions" style={{ marginTop: 14 }}>
                <button
                  type="button"
                  className="btn btn--primary"
                  onClick={() => {
                    setNowMs(Date.now())
                    setInSessionView(true)
                  }}
                >
                  Continue session
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={busyAction}
                  onClick={() => setFinishModalOpen(true)}
                >
                  End session
                </button>
              </div>
            </>
          )}

          {finishModalOpen ? (
            <div className="modal-backdrop" role="presentation">
              <FocusTrapDialog
                className="modal-dialog"
                ariaLabelledBy="end-unfinished-title"
                onClose={() => setFinishModalOpen(false)}
                disableEscape={busyAction}
              >
                <div className="modal-header">
                  <h2 id="end-unfinished-title" className="modal-title">
                    End session?
                  </h2>
                  <p className="modal-subtitle">
                    {session.queue.length} problems ·{' '}
                    {formatShortDuration(session.totalActiveTimeMs)} active time recorded.
                  </p>
                </div>
                <div className="modal-footer">
                  <button
                    type="button"
                    className="btn"
                    disabled={busyAction}
                    onClick={() => setFinishModalOpen(false)}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="btn btn--primary"
                    disabled={busyAction}
                    onClick={() => void handleFinishSession()}
                  >
                    End session
                  </button>
                </div>
              </FocusTrapDialog>
            </div>
          ) : null}
        </div>
      ) : (
        <div className="practice-builder-grid">
          <div className="empty-panel">
            <h2 className="empty-panel-title">Build your queue</h2>

            <div className="practice-filter-row" role="group" aria-label="Filter by rating">
              <button
                type="button"
                className={`pill-btn${selectedRating === null ? ' pill-btn--selected' : ''}`}
                onClick={() => setSelectedRating(null)}
              >
                All ratings
              </button>
              {availableRatings.map((rating) => (
                <button
                  key={rating}
                  type="button"
                  className={`pill-btn${selectedRating === rating ? ' pill-btn--selected' : ''}`}
                  onClick={() => setSelectedRating(rating)}
                >
                  {rating}
                </button>
              ))}
            </div>

            <div className="practice-filter-row" role="group" aria-label="Filter by status">
              {BUILDER_STATUS_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  className={`pill-btn${builderStatusFilter === opt.value ? ' pill-btn--selected' : ''}`}
                  onClick={() => setBuilderStatusFilter(opt.value)}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            {loadingProblems ? (
              <p className="settings-row-desc">Loading problems...</p>
            ) : problemsError ? (
              <p className="status-message status-message--error" role="alert">
                {problemsError}
              </p>
            ) : builderCandidates.length === 0 ? (
              <p className="settings-row-desc">
                No Todo, Attempted, or Later problems match this filter. Add one by ID or from the
                cached catalogue below.
              </p>
            ) : (
              <div className="practice-picker-list">
                {builderCandidates.map((p) => {
                  const inQueue = builderQueueIds.includes(p.id)
                  return (
                    <div key={p.id} className="practice-picker-row">
                      <span className="practice-picker-id">{p.displayId}</span>
                      <span className="practice-picker-name">{p.name ?? '—'}</span>
                      <span className={`chip chip--${p.status}`}>{STATUS_LABELS[p.status]}</span>
                      <button
                        type="button"
                        className="btn btn--small"
                        disabled={inQueue}
                        onClick={() => void addProblemToQueue(p.id)}
                      >
                        {inQueue ? 'In queue' : 'Add'}
                      </button>
                    </div>
                  )
                })}
              </div>
            )}

            <div className="practice-sub-section">
              <div className="settings-row-label">Add by Codeforces ID</div>
              <div className="practice-inline-form">
                <input
                  type="text"
                  className="text-input"
                  placeholder="e.g. 1367B"
                  aria-label="Codeforces problem ID"
                  value={addIdInput}
                  onChange={(e) => setAddIdInput(e.target.value)}
                />
                <input
                  type="number"
                  className="text-input"
                  placeholder="Rating"
                  aria-label="Problem rating"
                  value={addRatingInput}
                  onChange={(e) => setAddRatingInput(e.target.value)}
                />
                <button
                  type="button"
                  className="btn"
                  disabled={addBusy}
                  onClick={() => void handleAddById(false)}
                >
                  {addBusy ? 'Adding...' : 'Add to queue'}
                </button>
              </div>
              {pendingVerifyWarning ? (
                <div
                  className="classify-alert classify-alert--warning"
                  role="alert"
                  style={{ marginTop: 8 }}
                >
                  <div>{pendingVerifyWarning.message}</div>
                  <div className="settings-actions" style={{ marginTop: 6 }}>
                    <button
                      type="button"
                      className="btn btn--small btn--primary"
                      disabled={addBusy}
                      onClick={() => void handleAddById(false, true)}
                    >
                      Add anyway
                    </button>
                    <button
                      type="button"
                      className="btn btn--small"
                      disabled={addBusy}
                      onClick={() => setPendingVerifyWarning(null)}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ) : null}
              {pendingFolderConfirm ? (
                <div className="classify-alert classify-alert--warning" style={{ marginTop: 8 }}>
                  <span>
                    Create missing folder <code>{pendingFolderConfirm.ratingFolderName}</code> and
                    add {pendingFolderConfirm.problemId}?
                  </span>
                  <div className="settings-actions" style={{ marginTop: 6 }}>
                    <button
                      type="button"
                      className="btn btn--small btn--primary"
                      onClick={() => void handleAddById(true)}
                    >
                      Create folder & add
                    </button>
                    <button
                      type="button"
                      className="btn btn--small"
                      onClick={() => setPendingFolderConfirm(null)}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ) : null}
            </div>

            <div className="practice-sub-section">
              <div className="settings-row-label">Add from cached catalogue</div>
              <div className="practice-inline-form">
                <input
                  type="text"
                  className="text-input"
                  placeholder="Search ID or name"
                  aria-label="Search cached catalogue"
                  value={catalogueQuery}
                  onChange={(e) => setCatalogueQuery(e.target.value)}
                />
                <button
                  type="button"
                  className="btn"
                  disabled={catalogueLoading}
                  onClick={() => void handleSearchCatalogue()}
                >
                  {catalogueLoading ? 'Searching...' : 'Search'}
                </button>
              </div>
              {catalogueError ? <p className="settings-row-desc">{catalogueError}</p> : null}
              {catalogueResults.length > 0 ? (
                <div className="practice-picker-list" style={{ marginTop: 8 }}>
                  {catalogueResults.map((entry) => (
                    <div key={entry.displayId} className="practice-picker-row">
                      <span className="practice-picker-id">{entry.displayId}</span>
                      <span className="practice-picker-name">{entry.name}</span>
                      <span className="pill">{entry.rating ?? '—'}</span>
                      <button
                        type="button"
                        className="btn btn--small"
                        onClick={() => void handleAddFromCatalogue(entry)}
                      >
                        Add
                      </button>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          </div>

          <div className="empty-panel">
            <h2 className="empty-panel-title">Session queue ({builderQueueIds.length})</h2>
            {builderQueueIds.length === 0 ? (
              <p className="settings-row-desc">
                Your queue is empty. Adding problems never creates files; an empty .py file is only
                created when a Todo problem with no file becomes current in a running session.
              </p>
            ) : (
              <div className="practice-picker-list">
                {builderQueueIds.map((id, idx) => {
                  const p = problemsById.get(id)
                  return (
                    <div key={id} className="practice-picker-row">
                      <span className="practice-picker-id">{p ? p.displayId : `#${id}`}</span>
                      <span className="practice-picker-name">{p?.name ?? '—'}</span>
                      <button
                        type="button"
                        className="btn btn--small"
                        aria-label={`Move ${p?.displayId ?? id} up`}
                        disabled={idx === 0}
                        onClick={() => moveBuilderItem(idx, -1)}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        className="btn btn--small"
                        aria-label={`Move ${p?.displayId ?? id} down`}
                        disabled={idx === builderQueueIds.length - 1}
                        onClick={() => moveBuilderItem(idx, 1)}
                      >
                        ↓
                      </button>
                      <button
                        type="button"
                        className="btn btn--small"
                        aria-label={`Remove ${p?.displayId ?? id}`}
                        onClick={() =>
                          setBuilderQueueIds((prev) => prev.filter((item) => item !== id))
                        }
                      >
                        Remove
                      </button>
                    </div>
                  )
                })}
              </div>
            )}

            <div className="practice-sub-section">
              <div className="practice-inline-form">
                <input
                  type="number"
                  min={1}
                  className="text-input"
                  placeholder="Target count (optional)"
                  aria-label="Target problem count"
                  value={targetCountInput}
                  onChange={(e) => setTargetCountInput(e.target.value)}
                />
                <input
                  type="number"
                  min={1}
                  className="text-input"
                  placeholder="Target minutes (optional)"
                  aria-label="Target minutes"
                  value={targetMinutesInput}
                  onChange={(e) => setTargetMinutesInput(e.target.value)}
                />
              </div>
            </div>

            <div className="settings-actions" style={{ marginTop: 14 }}>
              <button
                type="button"
                className="btn btn--primary"
                disabled={startingSession || builderQueueIds.length === 0}
                onClick={() => void handleStartSession()}
              >
                {startingSession ? 'Starting...' : 'Start session'}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  )
}
