import { useCallback, useEffect, useMemo, useState } from 'react'
import type { PracticeSessionSnapshot } from '../../shared/browserSafe'
import type {
  ReconcileStatePayload,
  SyncSuggestionItem,
  WorkspaceScanPayload,
  WorkspaceStatus
} from '../../shared/ipc'
import { Sidebar, type RouteId } from './components/Sidebar'
import { ImportReviewPanel } from './features/onboarding/ImportReviewPanel'
import { OnboardingWizard } from './features/onboarding/OnboardingWizard'
import { ReconnectScreen } from './features/onboarding/ReconnectScreen'
import {
  buildReviewGroups,
  createInitialDecisions,
  type ReviewStatus
} from './features/onboarding/reviewModel'
import { AnalyticsPage } from './pages/AnalyticsPage'
import { DashboardPage } from './pages/DashboardPage'
import { HelpPage } from './pages/HelpPage'
import { PracticePage } from './pages/PracticePage'
import { ProblemsPage } from './pages/ProblemsPage'
import { ReportsPage } from './pages/ReportsPage'
import { ReviewPage } from './pages/ReviewPage'
import { getReviewBadgeCount } from './pages/reviewGrouping'
import { SettingsPage } from './pages/SettingsPage'
import { setThemePreference, type ThemePreference } from './theme'

const EMPTY_RECONCILE_STATE: ReconcileStatePayload = {
  items: [],
  movedCount: 0,
  missingCount: 0,
  newFileCount: 0,
  cameBackCount: 0,
  conflictCount: 0,
  totalCount: 0,
  needsInitialImport: false,
  looksEmptyWarning: false,
  lastCheckedAt: null
}

interface AppProps {
  initialTheme: ThemePreference
}

function App({ initialTheme }: AppProps): React.JSX.Element {
  const [activeRoute, setActiveRoute] = useState<RouteId>('dashboard')
  const [theme, setTheme] = useState<ThemePreference>(initialTheme)
  const [workspaceStatus, setWorkspaceStatus] = useState<WorkspaceStatus | null>(null)
  const [statusError, setStatusError] = useState<string | null>(null)
  const [reconcileState, setReconcileState] = useState<ReconcileStatePayload>(EMPTY_RECONCILE_STATE)
  const [cfHandle, setCfHandle] = useState<string | null>(null)
  const [syncSuggestions, setSyncSuggestions] = useState<SyncSuggestionItem[]>([])
  const [problemsRefreshToken, setProblemsRefreshToken] = useState(0)
  const [initialScanPayload, setInitialScanPayload] = useState<WorkspaceScanPayload | null>(null)
  const [initialDecisions, setInitialDecisions] = useState<Record<string, ReviewStatus>>({})
  const [initialScanLoading, setInitialScanLoading] = useState(false)
  const [initialScanError, setInitialScanError] = useState<string | null>(null)
  const [manualReimportOpen, setManualReimportOpen] = useState(false)
  const [currentSession, setCurrentSession] = useState<PracticeSessionSnapshot | null>(null)
  const [sessionLoaded, setSessionLoaded] = useState(false)
  const [showTagsDuringPractice, setShowTagsDuringPractice] = useState(false)
  const [oneDriveNotice, setOneDriveNotice] = useState<{
    isOneDrivePath: boolean
    dismissed: boolean
  }>({ isOneDrivePath: false, dismissed: true })
  const [practiceIntent, setPracticeIntent] = useState<{
    key: number
    preselectRating: number | null
    preAddProblemId: number | null
  }>({ key: 0, preselectRating: null, preAddProblemId: null })

  const handleOpenPractice = useCallback(
    (opts?: { preselectRating?: number | null; preAddProblemId?: number | null }): void => {
      setPracticeIntent((prev) => ({
        key: prev.key + 1,
        preselectRating: opts?.preselectRating ?? null,
        preAddProblemId: opts?.preAddProblemId ?? null
      }))
      setActiveRoute('practice')
    },
    []
  )

  const refreshWorkspaceStatus = useCallback(async (): Promise<void> => {
    setStatusError(null)
    try {
      const status = await window.companion.getWorkspaceStatus()
      setWorkspaceStatus(status)
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : 'Unable to check workspace status.')
    }
  }, [])

  useEffect(() => {
    let active = true
    window.companion
      .getWorkspaceStatus()
      .then((status) => {
        if (active) {
          setWorkspaceStatus(status)
        }
      })
      .catch((err) => {
        if (active) {
          setStatusError(err instanceof Error ? err.message : 'Unable to check workspace status.')
        }
      })
    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    let active = true
    window.companion
      .getReconcileState()
      .then((state) => {
        if (active) {
          setReconcileState(state)
        }
      })
      .catch(() => {
        // Non-fatal if initial reconcile state cannot be fetched.
      })

    const unsubscribe = window.companion.onReconcileUpdated((nextState) => {
      if (active) {
        setReconcileState(nextState)
        setProblemsRefreshToken((t) => t + 1)
      }
    })

    return () => {
      active = false
      unsubscribe()
    }
  }, [])

  const readyWorkspacePath = workspaceStatus?.state === 'ready' ? workspaceStatus.path : null

  useEffect(() => {
    if (!readyWorkspacePath || (!reconcileState.needsInitialImport && !manualReimportOpen)) {
      return
    }
    let active = true
    window.companion
      .scanWorkspace({ path: readyWorkspacePath })
      .then((payload) => {
        if (!active) return
        setInitialScanPayload(payload)
        const groups = buildReviewGroups(payload.scan)
        setInitialDecisions(createInitialDecisions(groups))
        setInitialScanError(null)
        setInitialScanLoading(false)
      })
      .catch((err) => {
        if (active) {
          setInitialScanError(err instanceof Error ? err.message : 'Unable to scan workspace.')
          setInitialScanLoading(false)
        }
      })
    return () => {
      active = false
    }
  }, [readyWorkspacePath, reconcileState.needsInitialImport, manualReimportOpen])

  useEffect(() => {
    let active = true
    window.companion
      .getCfAccountStatus()
      .then((status) => {
        if (active) setCfHandle(status.handle)
      })
      .catch(() => {
        // Non-fatal.
      })
    window.companion
      .getSyncSuggestions()
      .then((items) => {
        if (active) setSyncSuggestions(items)
      })
      .catch(() => {
        // Non-fatal.
      })
    window.companion
      .getCurrentSession()
      .then((snap) => {
        if (active) {
          setCurrentSession(snap)
          setSessionLoaded(true)
        }
      })
      .catch(() => {
        if (active) {
          setCurrentSession(null)
          setSessionLoaded(true)
        }
      })
    window.companion
      .getPracticePrefs()
      .then((prefs) => {
        if (active) setShowTagsDuringPractice(prefs.showTagsDuringPractice)
      })
      .catch(() => {
        // Non-fatal.
      })
    window.companion
      .getOneDriveNotice()
      .then((notice) => {
        if (active) setOneDriveNotice(notice)
      })
      .catch(() => {
        // Non-fatal.
      })
    const unsubscribeSession = window.companion.onSessionUpdated((snap) => {
      if (active) {
        setCurrentSession(snap)
        setSessionLoaded(true)
      }
    })
    const unsubscribeNavigateDashboard = window.companion.onNavigateDashboard(() => {
      if (active) {
        setActiveRoute('dashboard')
      }
    })
    return () => {
      active = false
      unsubscribeSession()
      unsubscribeNavigateDashboard()
    }
  }, [readyWorkspacePath, problemsRefreshToken])

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'F1' && !event.ctrlKey && !event.altKey && !event.metaKey) {
        event.preventDefault()
        setActiveRoute('help')
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [])

  const reviewBadgeCount = useMemo(() => {
    const reconcileCount = getReviewBadgeCount(reconcileState)
    if (reconcileState.needsInitialImport) return 0
    const actionableSuggestions = syncSuggestions.filter((s) => s.kind !== 'solved_no_ok_note')
    if (actionableSuggestions.length === 0) return reconcileCount
    if (actionableSuggestions.length > 10) {
      const hasSolved = actionableSuggestions.some((s) => s.kind === 'suggest_solved')
      const hasAttempted = actionableSuggestions.some((s) => s.kind === 'suggest_attempted')
      return reconcileCount + (hasSolved ? 1 : 0) + (hasAttempted ? 1 : 0)
    }
    return reconcileCount + actionableSuggestions.length
  }, [reconcileState, syncSuggestions])

  const handleChangeTheme = (next: ThemePreference): void => {
    setTheme(next)
    setThemePreference(next)
  }

  const handleCompleteOnboarding = async (workspacePath: string): Promise<void> => {
    const nextStatus = await window.companion.setWorkspacePath({ path: workspacePath })
    setWorkspaceStatus(nextStatus)
    const nextReconcile = await window.companion.getReconcileState()
    setReconcileState(nextReconcile)
    setProblemsRefreshToken((t) => t + 1)
    setActiveRoute('problems')
  }

  const handlePickAndSaveWorkspace = async (): Promise<string | null> => {
    const picked = await window.companion.pickWorkspaceFolder()
    if (picked.canceled) {
      return null
    }
    if (!picked.valid) {
      throw new Error(picked.reason ?? 'Selected folder is not accessible.')
    }
    const nextStatus = await window.companion.setWorkspacePath({ path: picked.path })
    setWorkspaceStatus(nextStatus)
    const nextReconcile = await window.companion.getReconcileState()
    setReconcileState(nextReconcile)
    setProblemsRefreshToken((t) => t + 1)
    if (nextReconcile.needsInitialImport) {
      setActiveRoute('review')
    }
    return nextStatus.state === 'ready' ? nextStatus.path : null
  }

  if (statusError) {
    return (
      <div className="wizard-shell">
        <div className="wizard-container wizard-container--narrow">
          <section className="wizard-panel">
            <h1 className="page-title">Unable to start</h1>
            <p className="status-message status-message--error" role="alert">
              {statusError}
            </p>
            <div className="wizard-actions">
              <div />
              <button
                type="button"
                className="btn btn--primary"
                onClick={() => void refreshWorkspaceStatus()}
              >
                Retry
              </button>
            </div>
          </section>
        </div>
      </div>
    )
  }

  if (!workspaceStatus) {
    return (
      <div className="wizard-shell">
        <div className="wizard-container wizard-container--narrow">
          <section className="wizard-panel">
            <p className="page-subtitle">Checking workspace...</p>
          </section>
        </div>
      </div>
    )
  }

  if (workspaceStatus.state === 'unconfigured') {
    return <OnboardingWizard onComplete={handleCompleteOnboarding} />
  }

  if (workspaceStatus.state === 'missing') {
    return (
      <ReconnectScreen
        missingPath={workspaceStatus.path}
        reason={workspaceStatus.reason}
        onRetry={refreshWorkspaceStatus}
        onChooseNewFolder={async () => {
          await handlePickAndSaveWorkspace()
        }}
      />
    )
  }

  return (
    <div className="app-shell">
      <Sidebar
        activeRoute={activeRoute}
        onSelectRoute={setActiveRoute}
        workspaceStatus={workspaceStatus}
        cfHandle={cfHandle}
        reviewCount={reviewBadgeCount}
        practicePaused={currentSession?.session.status === 'paused'}
      />
      <main className="main-area">
        {oneDriveNotice.isOneDrivePath && !oneDriveNotice.dismissed ? (
          <div className="page-container" style={{ paddingBottom: 0 }}>
            <div className="classify-alert classify-alert--warning" role="status">
              <div
                style={{
                  display: 'flex',
                  alignItems: 'flex-start',
                  justifyContent: 'space-between',
                  gap: 12
                }}
              >
                <div>
                  <strong>Workspace is inside OneDrive.</strong> OneDrive can briefly lock files
                  during sync, turn files into online-only placeholders, or disturb{' '}
                  <code>.git</code> folders. Consider moving your workspace outside OneDrive or
                  marking the folder as <strong>Always keep on this device</strong>. Your app
                  database stays safely in AppData.
                </div>
                <button
                  type="button"
                  className="btn btn--small"
                  style={{ flex: 'none' }}
                  onClick={() => {
                    setOneDriveNotice((prev) => ({ ...prev, dismissed: true }))
                    void window.companion.dismissOneDriveNotice().catch(() => undefined)
                  }}
                >
                  Dismiss
                </button>
              </div>
            </div>
          </div>
        ) : null}
        {reconcileState.looksEmptyWarning && !manualReimportOpen && activeRoute !== 'settings' ? (
          <div className="page-container" style={{ paddingBottom: 0 }}>
            <div className="classify-alert classify-alert--warning" role="alert">
              <div>
                <strong>This database looks empty.</strong> This workspace was previously imported,
                but the database currently has 0 problems. Nothing was re-imported automatically.
              </div>
              <div className="settings-actions" style={{ marginTop: 8 }}>
                <button
                  type="button"
                  className="btn btn--primary btn--small"
                  onClick={() => setActiveRoute('settings')}
                >
                  Restore from snapshot
                </button>
                <button
                  type="button"
                  className="btn btn--small"
                  onClick={() => setManualReimportOpen(true)}
                >
                  Re-import
                </button>
              </div>
            </div>
          </div>
        ) : null}
        {(reconcileState.needsInitialImport || manualReimportOpen) && activeRoute !== 'settings' ? (
          <div className="page-container">
            {initialScanLoading ? (
              <section className="wizard-panel">
                <p className="page-subtitle">Scanning workspace for initial import...</p>
              </section>
            ) : initialScanError ? (
              <section className="wizard-panel">
                <p className="status-message status-message--error" role="alert">
                  {initialScanError}
                </p>
              </section>
            ) : initialScanPayload ? (
              <ImportReviewPanel
                workspacePath={workspaceStatus.path}
                scanPayload={initialScanPayload}
                decisions={initialDecisions}
                onChangeDecisions={setInitialDecisions}
                primaryActionLabel="Import all"
                onBack={manualReimportOpen ? () => setManualReimportOpen(false) : undefined}
                backLabel="Cancel"
                onImportSuccess={async () => {
                  setManualReimportOpen(false)
                  const nextReconcile = await window.companion.getReconcileState()
                  setReconcileState(nextReconcile)
                  setProblemsRefreshToken((t) => t + 1)
                  setActiveRoute('problems')
                }}
              />
            ) : null}
          </div>
        ) : activeRoute === 'dashboard' ? (
          <DashboardPage
            session={currentSession}
            cfHandle={cfHandle}
            refreshToken={problemsRefreshToken}
            onSessionChange={setCurrentSession}
            onProblemsChanged={() => setProblemsRefreshToken((t) => t + 1)}
            onOpenPractice={handleOpenPractice}
            onOpenProblems={() => setActiveRoute('problems')}
            onOpenSettings={() => setActiveRoute('settings')}
          />
        ) : activeRoute === 'practice' ? (
          <PracticePage
            key={practiceIntent.key}
            session={currentSession}
            sessionLoaded={sessionLoaded}
            showTagsDuringPractice={showTagsDuringPractice}
            onSessionChange={setCurrentSession}
            onProblemsChanged={() => setProblemsRefreshToken((t) => t + 1)}
            refreshToken={problemsRefreshToken}
            preselectRating={practiceIntent.preselectRating}
            preAddProblemId={practiceIntent.preAddProblemId}
          />
        ) : activeRoute === 'problems' ? (
          <ProblemsPage refreshToken={problemsRefreshToken} />
        ) : activeRoute === 'review' ? (
          <ReviewPage
            reconcileState={reconcileState}
            onStateChange={setReconcileState}
            syncSuggestions={syncSuggestions}
            onSyncSuggestionsChange={setSyncSuggestions}
            onProblemsChanged={() => setProblemsRefreshToken((t) => t + 1)}
          />
        ) : activeRoute === 'analytics' ? (
          <AnalyticsPage refreshToken={problemsRefreshToken} />
        ) : activeRoute === 'reports' ? (
          <ReportsPage refreshToken={problemsRefreshToken} />
        ) : activeRoute === 'help' ? (
          <HelpPage />
        ) : activeRoute === 'settings' ? (
          <SettingsPage
            theme={theme}
            onChangeTheme={handleChangeTheme}
            workspacePath={workspaceStatus.path}
            onChangeWorkspace={handlePickAndSaveWorkspace}
            onReconcileUpdated={setReconcileState}
            onDataChanged={() => setProblemsRefreshToken((t) => t + 1)}
            onCfAccountChanged={(nextHandle) => {
              setCfHandle(nextHandle)
              setProblemsRefreshToken((t) => t + 1)
            }}
            showTagsDuringPractice={showTagsDuringPractice}
            onChangeShowTagsDuringPractice={(next) => {
              setShowTagsDuringPractice(next)
              void window.companion.setPracticePrefs({ showTagsDuringPractice: next })
            }}
          />
        ) : null}
      </main>
    </div>
  )
}

export default App
