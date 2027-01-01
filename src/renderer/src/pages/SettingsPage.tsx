import { useCallback, useEffect, useMemo, useState } from 'react'
import { GITIGNORE_MANAGED_ENTRIES } from '../../../shared/browserSafe'
import type {
  AppInfo,
  CatalogueStatusPayload,
  CfAccountStatusPayload,
  CfSyncProgressEvent,
  GitStatusPayload,
  ReconcileStatePayload,
  ScanChangesSummary,
  WorkspaceScanPayload
} from '../../../shared/ipc'
import { RemindersCard } from '../components/RemindersCard'
import { StorageAndDataSection } from '../components/StorageAndDataSection'
import { SuggestedCommitMessage } from '../components/SuggestedCommitMessage'
import { UpdatesCard } from '../components/UpdatesCard'
import type { ThemePreference } from '../theme'

interface SettingsPageProps {
  theme: ThemePreference
  onChangeTheme: (next: ThemePreference) => void
  workspacePath: string
  onChangeWorkspace: () => Promise<string | null>
  onReconcileUpdated?: (state: ReconcileStatePayload) => void
  onDataChanged?: () => void
  onCfAccountChanged?: (handle: string | null) => void
  showTagsDuringPractice?: boolean
  onChangeShowTagsDuringPractice?: (next: boolean) => void
}

const THEME_OPTIONS: readonly { value: ThemePreference; label: string }[] = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' }
]

export function SettingsPage({
  theme,
  onChangeTheme,
  workspacePath,
  onChangeWorkspace,
  onReconcileUpdated,
  onDataChanged,
  onCfAccountChanged,
  showTagsDuringPractice = false,
  onChangeShowTagsDuringPractice
}: SettingsPageProps): React.JSX.Element {
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null)
  const [workspaceBusy, setWorkspaceBusy] = useState(false)
  const [workspaceError, setWorkspaceError] = useState<string | null>(null)
  const [scanPayload, setScanPayload] = useState<WorkspaceScanPayload | null>(null)
  const [scanChanges, setScanChanges] = useState<ScanChangesSummary | null>(null)
  const [gitStatus, setGitStatus] = useState<GitStatusPayload | null>(null)
  const [gitLoading, setGitLoading] = useState(false)
  const [gitError, setGitError] = useState<string | null>(null)
  const [selectedGitignoreEntries, setSelectedGitignoreEntries] = useState<string[]>([
    ...GITIGNORE_MANAGED_ENTRIES
  ])
  const [gitignoreApplying, setGitignoreApplying] = useState(false)
  const [gitignoreSuccess, setGitignoreSuccess] = useState<string | null>(null)
  const [catalogueStatus, setCatalogueStatus] = useState<CatalogueStatusPayload | null>(null)
  const [catalogueSyncing, setCatalogueSyncing] = useState(false)
  const [catalogueError, setCatalogueError] = useState<string | null>(null)
  const [catalogueNotice, setCatalogueNotice] = useState<string | null>(null)
  const [cfAccount, setCfAccount] = useState<CfAccountStatusPayload | null>(null)
  const [handleInput, setHandleInput] = useState('')
  const [handleBusy, setHandleBusy] = useState(false)
  const [handleError, setHandleError] = useState<string | null>(null)
  const [handleNotice, setHandleNotice] = useState<string | null>(null)
  const [pendingReplaceHandle, setPendingReplaceHandle] = useState<string | null>(null)
  const [confirmRemoveHandle, setConfirmRemoveHandle] = useState(false)
  const [submissionsSyncing, setSubmissionsSyncing] = useState(false)
  const [syncProgress, setSyncProgress] = useState<CfSyncProgressEvent | null>(null)
  const [submissionsError, setSubmissionsError] = useState<string | null>(null)
  const [submissionsNotice, setSubmissionsNotice] = useState<string | null>(null)
  const [overlayPin, setOverlayPin] = useState(false)
  const [overlayOpacity, setOverlayOpacity] = useState(0.6)
  const [shortcutInput, setShortcutInput] = useState('Ctrl+Alt+P')
  const [shortcutSaved, setShortcutSaved] = useState('Ctrl+Alt+P')
  const [shortcutError, setShortcutError] = useState<string | null>(null)
  const [shortcutNotice, setShortcutNotice] = useState<string | null>(null)
  const [shortcutBusy, setShortcutBusy] = useState(false)
  const [reportsEnabled, setReportsEnabled] = useState(true)
  const [reportsFolderInput, setReportsFolderInput] = useState('reports')
  const [reportsLastWrittenAt, setReportsLastWrittenAt] = useState<string | null>(null)
  const [reportsLastError, setReportsLastError] = useState<string | null>(null)
  const [reportsFormError, setReportsFormError] = useState<string | null>(null)
  const [reportsNotice, setReportsNotice] = useState<string | null>(null)
  const [reportsBusy, setReportsBusy] = useState(false)
  const [ignoredRatingFolders, setIgnoredRatingFolders] = useState<string[]>([])

  useEffect(() => {
    let active = true
    window.companion
      .getOverlayPrefs()
      .then((res) => {
        if (!active) return
        setOverlayPin(res.settings.pinOverlay)
        setOverlayOpacity(res.settings.opacity)
        setShortcutInput(res.settings.pauseShortcut)
        setShortcutSaved(res.settings.pauseShortcut)
        setShortcutError(res.shortcutError)
      })
      .catch(() => {
        // Non-fatal if overlay prefs fail to load.
      })
    window.companion
      .getReportsStatus()
      .then((status) => {
        if (!active) return
        setReportsEnabled(status.enabled)
        setReportsFolderInput(status.folderName)
        setReportsLastWrittenAt(status.lastWrittenAt)
        setReportsLastError(status.lastError)
      })
      .catch(() => {
        // Non-fatal if reports status fails to load.
      })
    return () => {
      active = false
    }
  }, [])

  const syncSelectedFromStatus = useCallback((status: GitStatusPayload): void => {
    setSelectedGitignoreEntries(status.gitignoreProposal.missingEntries)
  }, [])

  const loadGitStatus = useCallback(async (): Promise<void> => {
    setGitLoading(true)
    setGitError(null)
    try {
      const status = await window.companion.getGitStatus()
      setGitStatus(status)
      syncSelectedFromStatus(status)
    } catch (err) {
      setGitError(err instanceof Error ? err.message : 'Unable to load Git status.')
    } finally {
      setGitLoading(false)
    }
  }, [syncSelectedFromStatus])

  useEffect(() => {
    let active = true
    window.companion
      .getIgnoredFoldersNotice()
      .then((res) => {
        if (active) setIgnoredRatingFolders(res.ignoredFolders)
      })
      .catch(() => {
        if (active) setIgnoredRatingFolders([])
      })
    return () => {
      active = false
    }
  }, [workspacePath])

  useEffect(() => {
    let active = true
    window.companion
      .getGitStatus()
      .then((status) => {
        if (active) {
          setGitStatus(status)
          syncSelectedFromStatus(status)
          setGitError(null)
        }
      })
      .catch((err) => {
        if (active) {
          setGitError(err instanceof Error ? err.message : 'Unable to load Git status.')
        }
      })
    return () => {
      active = false
    }
  }, [syncSelectedFromStatus, workspacePath])

  useEffect(() => {
    let active = true
    window.companion
      .getCatalogueStatus()
      .then((status) => {
        if (active) {
          setCatalogueStatus(status)
          setCatalogueError(null)
        }
      })
      .catch((err) => {
        if (active) {
          setCatalogueError(err instanceof Error ? err.message : 'Unable to load catalogue status.')
        }
      })
    return () => {
      active = false
    }
  }, [workspacePath])

  useEffect(() => {
    let active = true
    window.companion
      .getCfAccountStatus()
      .then((status) => {
        if (active) {
          setCfAccount(status)
          setHandleInput(status.handle ?? '')
        }
      })
      .catch((err) => {
        if (active) {
          setHandleError(err instanceof Error ? err.message : 'Unable to load Codeforces account.')
        }
      })
    const unsubscribe = window.companion.onCfSyncProgress((event) => {
      if (active) {
        setSyncProgress(event)
      }
    })
    return () => {
      active = false
      unsubscribe()
    }
  }, [workspacePath])

  useEffect(() => {
    let active = true
    window.companion
      .getAppInfo()
      .then((info) => {
        if (active) setAppInfo(info)
      })
      .catch(() => {
        if (active) setAppInfo(null)
      })
    return () => {
      active = false
    }
  }, [workspacePath])

  const handleRescan = async (): Promise<void> => {
    setWorkspaceBusy(true)
    setWorkspaceError(null)
    try {
      const result = await window.companion.runReconcile({ clearIgnored: true })
      setScanPayload(result.scanPayload)
      setScanChanges(result.changesSinceLastScan)
      setIgnoredRatingFolders(result.scanPayload.scan.ignoredRatingFolders)
      onReconcileUpdated?.(result.state)
      await loadGitStatus()
    } catch (err) {
      setWorkspaceError(err instanceof Error ? err.message : 'Unable to rescan workspace.')
    } finally {
      setWorkspaceBusy(false)
    }
  }

  const handleToggleGitignoreEntry = (entry: string): void => {
    setSelectedGitignoreEntries((prev) =>
      prev.includes(entry) ? prev.filter((item) => item !== entry) : [...prev, entry]
    )
  }

  const displayedDiffLines = useMemo(() => {
    if (!gitStatus) return []
    const selectedMissing = gitStatus.gitignoreProposal.missingEntries.filter((entry) =>
      selectedGitignoreEntries.includes(entry)
    )
    if (selectedMissing.length === 0) return []
    const selectedSet = new Set(selectedMissing.map((entry) => `+${entry}`))
    return gitStatus.gitignoreProposal.diffLines.filter(
      (line) => line.type !== 'add' || selectedSet.has(line.text)
    )
  }, [gitStatus, selectedGitignoreEntries])

  const selectedMissingCount = useMemo(() => {
    if (!gitStatus) return 0
    return gitStatus.gitignoreProposal.missingEntries.filter((entry) =>
      selectedGitignoreEntries.includes(entry)
    ).length
  }, [gitStatus, selectedGitignoreEntries])

  const handleApplyGitignore = async (): Promise<void> => {
    setGitignoreApplying(true)
    setGitError(null)
    setGitignoreSuccess(null)
    try {
      const result = await window.companion.applyGitignore({ entries: selectedGitignoreEntries })
      setGitStatus(result.gitStatus)
      syncSelectedFromStatus(result.gitStatus)
      if (result.applied) {
        setGitignoreSuccess(`Appended ${result.addedEntries.join(', ')} to .gitignore.`)
      } else {
        setGitignoreSuccess('No entries were appended to .gitignore.')
      }
    } catch (err) {
      setGitError(err instanceof Error ? err.message : 'Unable to update .gitignore.')
    } finally {
      setGitignoreApplying(false)
    }
  }

  const handleVerifyAndSaveHandle = async (
    targetHandle: string,
    confirmReplace = false
  ): Promise<void> => {
    setHandleBusy(true)
    setHandleError(null)
    setHandleNotice(null)
    setSubmissionsError(null)
    setSubmissionsNotice(null)
    try {
      const result = await window.companion.verifyAndSaveHandle({
        handle: targetHandle,
        confirmReplace
      })
      setCfAccount(result.status)
      if (result.needsConfirmReplace && result.verifiedHandle) {
        setPendingReplaceHandle(result.verifiedHandle)
        return
      }
      setPendingReplaceHandle(null)
      if (!result.ok) {
        setHandleError(result.error ?? 'Could not verify Codeforces handle.')
        return
      }
      setHandleInput(result.verifiedHandle ?? targetHandle)
      setHandleNotice(
        `Linked handle ${result.verifiedHandle ?? targetHandle}${result.rating !== null ? ` (rating ${result.rating})` : ' (unrated)'}.`
      )
      onCfAccountChanged?.(result.status.handle)
    } catch (err) {
      setHandleError(err instanceof Error ? err.message : 'Could not verify Codeforces handle.')
    } finally {
      setHandleBusy(false)
    }
  }

  const handleRemoveHandle = async (): Promise<void> => {
    setHandleBusy(true)
    setHandleError(null)
    setHandleNotice(null)
    setSubmissionsError(null)
    setSubmissionsNotice(null)
    try {
      const status = await window.companion.removeCfHandle()
      setCfAccount(status)
      setHandleInput('')
      setConfirmRemoveHandle(false)
      setPendingReplaceHandle(null)
      setHandleNotice('Removed Codeforces handle and cleared stored submissions.')
      onCfAccountChanged?.(null)
    } catch (err) {
      setHandleError(err instanceof Error ? err.message : 'Failed to remove Codeforces handle.')
    } finally {
      setHandleBusy(false)
    }
  }

  const handleSyncSubmissions = async (): Promise<void> => {
    setSubmissionsSyncing(true)
    setSyncProgress(null)
    setSubmissionsError(null)
    setSubmissionsNotice(null)
    try {
      const result = await window.companion.syncSubmissions()
      setCfAccount(result.status)
      onCfAccountChanged?.(result.status.handle)
      if (!result.ok) {
        setSubmissionsError(result.error ?? 'Failed to sync submissions.')
      } else if (result.canceled) {
        setSubmissionsNotice(
          `Sync canceled after page ${result.pagesFetched} (${result.fetchedCount} fetched, ${result.insertedCount} new). Next sync will resume safely.`
        )
      } else {
        setSubmissionsNotice(
          `Synced ${result.insertedCount} new submissions (${result.fetchedCount} fetched across ${result.pagesFetched} ${result.pagesFetched === 1 ? 'page' : 'pages'}).`
        )
        if (result.error) {
          setSubmissionsError(result.error)
        }
      }
    } catch (err) {
      setSubmissionsError(err instanceof Error ? err.message : 'Failed to sync submissions.')
    } finally {
      setSubmissionsSyncing(false)
      setSyncProgress(null)
    }
  }

  const handleCancelSync = async (): Promise<void> => {
    try {
      await window.companion.cancelCfSync()
    } catch {
      // Ignore cancel IPC error.
    }
  }

  const handleSyncCatalogue = async (): Promise<void> => {
    setCatalogueSyncing(true)
    setCatalogueError(null)
    setCatalogueNotice(null)
    try {
      const result = await window.companion.syncCatalogue({ force: true })
      setCatalogueStatus(result.status)
      if (!result.ok) {
        setCatalogueError(result.error ?? 'Failed to sync Codeforces catalogue.')
      } else if (result.synced) {
        setCatalogueNotice(
          `Synced ${result.status.count.toLocaleString()} problems from Codeforces.`
        )
      } else {
        setCatalogueNotice('Catalogue is already up to date.')
      }
    } catch (err) {
      setCatalogueError(err instanceof Error ? err.message : 'Failed to sync Codeforces catalogue.')
    } finally {
      setCatalogueSyncing(false)
    }
  }

  const handleChangeWorkspace = async (): Promise<void> => {
    setWorkspaceBusy(true)
    setWorkspaceError(null)
    try {
      const nextPath = await onChangeWorkspace()
      if (nextPath) {
        const result = await window.companion.runReconcile({ clearIgnored: true })
        setScanPayload(result.scanPayload)
        setScanChanges(result.changesSinceLastScan)
        onReconcileUpdated?.(result.state)
      }
    } catch (err) {
      setWorkspaceError(err instanceof Error ? err.message : 'Unable to change workspace.')
    } finally {
      setWorkspaceBusy(false)
    }
  }

  return (
    <section className="page-container" aria-labelledby="page-title">
      <header className="page-header">
        <h1 id="page-title" className="page-title">
          Settings
        </h1>
        <p className="page-subtitle">Workspace, appearance, and application details</p>
      </header>

      <div className="settings-list">
        <div className="settings-card">
          <div className="settings-row-top">
            <div>
              <div className="settings-row-label">Workspace</div>
              <div className="settings-row-desc mono-path">{workspacePath}</div>
            </div>

            <div className="settings-actions">
              <button
                type="button"
                className="btn"
                disabled={workspaceBusy}
                onClick={() => void handleChangeWorkspace()}
              >
                Change workspace
              </button>
              <button
                type="button"
                className="btn btn--primary"
                disabled={workspaceBusy}
                onClick={() => void handleRescan()}
              >
                {workspaceBusy ? 'Scanning...' : 'Rescan'}
              </button>
            </div>
          </div>

          <p className="layout-hint">
            Expected layout: <code>&lt;workspace&gt;/r_800/</code> (solved files at the rating
            root), <code>r_800/todo</code>, <code>r_800/attempted</code>, <code>r_800/later</code>;{' '}
            <code>edu</code>, <code>reports</code>, <code>.git</code>, and <code>node_modules</code>{' '}
            are ignored. Tracked folders are <code>r_800</code> to <code>r_3500</code> in steps of
            100.
          </p>

          <div className="settings-row-top" style={{ marginTop: 10 }}>
            <div>
              <div className="settings-row-label">Ignored folders</div>
              <div className="settings-row-desc">
                {ignoredRatingFolders.length > 0
                  ? ignoredRatingFolders.join(', ')
                  : 'None detected'}
                {' — '}Tracked folders are r_800 to r_3500 in steps of 100.
              </div>
            </div>
          </div>

          {workspaceError ? (
            <p className="status-message status-message--error" role="alert">
              {workspaceError}
            </p>
          ) : null}

          {scanPayload ? (
            <div className="settings-scan-summary">
              <span>{scanPayload.scan.ratingFolders.length} rating folders</span>
              <span>·</span>
              <span>{scanPayload.scan.files.length} candidate files</span>
              <span>·</span>
              <span>{scanPayload.scan.conflicts.length} conflicts</span>
              <span>·</span>
              <span>.git {scanPayload.hasGit ? 'present' : 'not found'}</span>
              <span>·</span>
              <span>.gitignore {scanPayload.hasGitignore ? 'detected' : 'not found'}</span>
            </div>
          ) : null}

          {scanChanges ? (
            <p className="status-message status-message--ok" role="status">
              Changes since last scan: {scanChanges.summaryText} (new: {scanChanges.newFilesCount},
              missing: {scanChanges.missingFilesCount}, moved outside:{' '}
              {scanChanges.movedOutsideCount}).
            </p>
          ) : null}
        </div>

        <div className="settings-card" aria-label="Git settings">
          <div className="settings-row-top">
            <div>
              <div className="settings-row-label">Git</div>
              <div className="settings-row-desc">
                Read-only repository status and <code>.gitignore</code> helper
              </div>
            </div>

            <div className="settings-actions">
              <button
                type="button"
                className="btn"
                disabled={gitLoading || gitignoreApplying}
                onClick={() => void loadGitStatus()}
              >
                {gitLoading ? 'Refreshing...' : 'Refresh'}
              </button>
            </div>
          </div>

          {gitError ? (
            <p className="status-message status-message--error" role="alert">
              {gitError}
            </p>
          ) : null}

          {gitStatus ? (
            <div className="git-section-body">
              {gitStatus.error ? (
                <p className="status-message status-message--error" role="alert">
                  {gitStatus.error}
                </p>
              ) : null}

              {!gitStatus.gitInstalled ? (
                <p className="git-notice">
                  Git is not installed or not available on PATH. Repository status is unavailable.
                </p>
              ) : !gitStatus.isRepo ? (
                <p className="git-notice">
                  Workspace is not inside a Git repository ({gitStatus.gitVersion ?? 'Git ready'}).
                </p>
              ) : (
                <div className="git-status-grid">
                  {!gitStatus.isWorkspaceRepoRoot && gitStatus.repoRoot ? (
                    <div className="git-warning" role="alert">
                      Repository root is a parent folder, not the workspace. Status, ignore rules,
                      and future commits apply to the entire parent repository.
                    </div>
                  ) : null}

                  <div className="git-meta-row">
                    <span className="git-meta-label">Branch</span>
                    <span className="git-meta-value mono-path">
                      {gitStatus.branch ?? 'Unborn / detached'}
                    </span>
                  </div>

                  <div className="git-meta-row">
                    <span className="git-meta-label">Repository root</span>
                    <span className="git-meta-value mono-path">{gitStatus.repoRoot}</span>
                  </div>

                  <div className="git-meta-row">
                    <span className="git-meta-label">Ignored folders</span>
                    <span className="git-meta-value">
                      <code>todo/</code>:{' '}
                      <strong>{gitStatus.todoIgnored ? 'Ignored' : 'Not ignored'}</strong>
                      {' · '}
                      <code>attempted/</code>:{' '}
                      <strong>{gitStatus.attemptedIgnored ? 'Ignored' : 'Not ignored'}</strong>
                      {' · '}
                      <code>later/</code>:{' '}
                      <strong>{gitStatus.laterIgnored ? 'Ignored' : 'Not ignored'}</strong>
                      {' · '}
                      <code>{gitStatus.gitignoreProposal.reportsEntry}</code>:{' '}
                      <strong>{gitStatus.reportsIgnored ? 'Ignored' : 'Not ignored'}</strong>
                    </span>
                  </div>

                  <div className="git-meta-row">
                    <span className="git-meta-label">Working tree</span>
                    <span className="git-meta-value">
                      {gitStatus.changedFiles.length === 0 && gitStatus.untrackedFiles.length === 0
                        ? 'Clean'
                        : `${gitStatus.changedFiles.length} changed · ${gitStatus.untrackedFiles.length} untracked`}
                    </span>
                  </div>

                  {gitStatus.changedFiles.length > 0 || gitStatus.untrackedFiles.length > 0 ? (
                    <div className="git-files-box" aria-label="Changed and untracked files">
                      {gitStatus.changedFiles.map((file) => (
                        <div key={`changed:${file.status}:${file.path}`} className="git-file-row">
                          <span className="git-file-badge">{file.status.trim() || 'M'}</span>
                          <span className="mono-path">{file.path}</span>
                        </div>
                      ))}
                      {gitStatus.untrackedFiles.map((file) => (
                        <div key={`untracked:${file.path}`} className="git-file-row">
                          <span className="git-file-badge git-file-badge--untracked">??</span>
                          <span className="mono-path">{file.path}</span>
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
              )}

              <SuggestedCommitMessage
                gitUnavailableNote={
                  !gitStatus.gitInstalled
                    ? 'This message does not require Git and can still be copied while Git is unavailable.'
                    : !gitStatus.isRepo
                      ? 'This message does not require a Git repository and can still be copied.'
                      : null
                }
              />

              <div className="gitignore-box">
                <div className="gitignore-header">
                  <div>
                    <div className="settings-row-label">.gitignore</div>
                    <div className="settings-row-desc">
                      {gitStatus.gitignoreProposal.hasGitignore
                        ? `Detected (${gitStatus.gitignoreProposal.lineEnding})`
                        : 'Not found in workspace'}
                      {' · '}
                      Git does not track empty folders.
                    </div>
                  </div>
                </div>

                {gitStatus.gitignoreProposal.needsUpdate ? (
                  <>
                    <p className="git-notice">
                      Only solved files at rating roots are published; <code>todo/</code>,{' '}
                      <code>attempted/</code>, <code>later/</code>, and{' '}
                      <code>{gitStatus.gitignoreProposal.reportsEntry}</code> can stay local.
                      Existing lines (including <code>edu/</code>) are untouched.
                    </p>
                    <p className="git-notice">
                      If files in those folders are already tracked, <code>.gitignore</code> will
                      not untrack them — run <code>git rm -r --cached &lt;folder&gt;</code> yourself
                      (the app never runs it).
                    </p>

                    <div className="gitignore-selector" role="group" aria-label="Folders to ignore">
                      {gitStatus.gitignoreProposal.managedEntries.map((entry) => {
                        const alreadyPresent =
                          gitStatus.gitignoreProposal.alreadyPresentEntries.includes(entry)
                        const checked = alreadyPresent || selectedGitignoreEntries.includes(entry)
                        return (
                          <label key={entry} className="gitignore-check">
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={alreadyPresent || gitignoreApplying}
                              onChange={() => handleToggleGitignoreEntry(entry)}
                            />
                            <code>{entry}</code>
                            {alreadyPresent ? (
                              <span className="gitignore-check-note">(in .gitignore)</span>
                            ) : null}
                          </label>
                        )
                      })}
                    </div>

                    {displayedDiffLines.length > 0 ? (
                      <pre className="git-diff" aria-label="Proposed .gitignore diff">
                        {displayedDiffLines.map((line, index) => (
                          <div
                            key={`${index}:${line.text}`}
                            className={`git-diff-line git-diff-line--${line.type}`}
                          >
                            {line.text}
                          </div>
                        ))}
                      </pre>
                    ) : (
                      <p className="git-notice">
                        Select at least one folder above to preview and append to{' '}
                        <code>.gitignore</code>.
                      </p>
                    )}

                    <div className="gitignore-actions">
                      <button
                        type="button"
                        className="btn btn--primary"
                        disabled={gitignoreApplying || selectedMissingCount === 0}
                        onClick={() => void handleApplyGitignore()}
                      >
                        {gitignoreApplying ? 'Applying...' : 'Confirm & append to .gitignore'}
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    <p className="status-message status-message--ok">
                      <code>.gitignore</code> already includes <code>**/todo/</code>,{' '}
                      <code>**/attempted/</code>, <code>**/later/</code>, and{' '}
                      <code>{gitStatus.gitignoreProposal.reportsEntry}</code>.
                    </p>
                    <p className="git-notice">
                      If files in those folders are already tracked, <code>.gitignore</code> will
                      not untrack them — run <code>git rm -r --cached &lt;folder&gt;</code> yourself
                      (the app never runs it).
                    </p>
                  </>
                )}

                {gitignoreSuccess ? (
                  <p className="status-message status-message--ok" role="status">
                    {gitignoreSuccess}
                  </p>
                ) : null}
              </div>
            </div>
          ) : null}
        </div>

        <div className="settings-card" aria-label="Codeforces API settings">
          <div className="settings-row-top">
            <div>
              <div className="settings-row-label">Codeforces API</div>
              <div className="settings-row-desc">
                Public handle, submission history, rating (display only), and problemset catalogue
              </div>
            </div>

            <div className="settings-actions">
              <button
                type="button"
                className="btn"
                disabled={catalogueSyncing || submissionsSyncing}
                onClick={() => void handleSyncCatalogue()}
              >
                {catalogueSyncing ? 'Syncing...' : 'Sync catalogue'}
              </button>
              {cfAccount?.handle ? (
                submissionsSyncing ? (
                  <button type="button" className="btn" onClick={() => void handleCancelSync()}>
                    Cancel sync
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn btn--primary"
                    disabled={handleBusy}
                    onClick={() => void handleSyncSubmissions()}
                  >
                    Sync submissions
                  </button>
                )
              ) : null}
            </div>
          </div>

          <form
            className="add-problem-fields"
            style={{ marginTop: 12 }}
            onSubmit={(e) => {
              e.preventDefault()
              void handleVerifyAndSaveHandle(handleInput, false)
            }}
          >
            <div className="add-problem-field" style={{ flex: 1 }}>
              <label htmlFor="cf-handle-input" className="settings-row-label">
                Handle (global)
              </label>
              <input
                id="cf-handle-input"
                type="text"
                className="search-control"
                placeholder="e.g. tourist"
                value={handleInput}
                onChange={(e) => {
                  setHandleInput(e.target.value)
                  setPendingReplaceHandle(null)
                }}
                disabled={handleBusy || submissionsSyncing}
              />
            </div>
            <div className="add-problem-actions">
              <button
                type="submit"
                className="btn btn--primary"
                disabled={handleBusy || submissionsSyncing || handleInput.trim().length === 0}
              >
                {handleBusy ? 'Verifying...' : 'Verify and save'}
              </button>
              {cfAccount?.handle ? (
                <button
                  type="button"
                  className="btn"
                  disabled={handleBusy || submissionsSyncing}
                  onClick={() => setConfirmRemoveHandle(true)}
                >
                  Remove handle
                </button>
              ) : null}
            </div>
          </form>

          {pendingReplaceHandle ? (
            <div
              className="classify-alert classify-alert--warning"
              role="alert"
              style={{ marginTop: 10 }}
            >
              <div>
                Replace linked handle <strong>{cfAccount?.handle}</strong> with{' '}
                <strong>{pendingReplaceHandle}</strong>? This will replace all stored submissions
                and rating history for this workspace.
              </div>
              <div className="settings-actions" style={{ marginTop: 8 }}>
                <button
                  type="button"
                  className="btn btn--primary btn--small"
                  disabled={handleBusy}
                  onClick={() => void handleVerifyAndSaveHandle(pendingReplaceHandle, true)}
                >
                  Confirm & replace
                </button>
                <button
                  type="button"
                  className="btn btn--small"
                  disabled={handleBusy}
                  onClick={() => setPendingReplaceHandle(null)}
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : null}

          {confirmRemoveHandle ? (
            <div
              className="classify-alert classify-alert--warning"
              role="alert"
              style={{ marginTop: 10 }}
            >
              <div>
                Remove handle <strong>{cfAccount?.handle}</strong> and clear stored submissions and
                rating history?
              </div>
              <div className="settings-actions" style={{ marginTop: 8 }}>
                <button
                  type="button"
                  className="btn btn--primary btn--small"
                  disabled={handleBusy}
                  onClick={() => void handleRemoveHandle()}
                >
                  Confirm remove
                </button>
                <button
                  type="button"
                  className="btn btn--small"
                  disabled={handleBusy}
                  onClick={() => setConfirmRemoveHandle(false)}
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : null}

          {cfAccount?.handle ? (
            <div className="settings-scan-summary" style={{ marginTop: 10 }}>
              <span>
                Linked: <strong>{cfAccount.handle}</strong>
              </span>
              <span>·</span>
              <span>{cfAccount.submissionCount.toLocaleString()} submissions stored</span>
              <span>·</span>
              <span>
                Last submissions sync:{' '}
                {cfAccount.lastSyncedAt
                  ? new Date(cfAccount.lastSyncedAt).toLocaleString()
                  : 'Never'}
              </span>
            </div>
          ) : null}

          {cfAccount?.handle && (cfAccount.currentRating !== null || cfAccount.lastRatingChange) ? (
            <div className="settings-scan-summary" style={{ marginTop: 4 }}>
              <span>
                Current rating: <strong>{cfAccount.currentRating ?? 'Unrated'}</strong>
              </span>
              {cfAccount.lastRatingChange ? (
                <>
                  <span>·</span>
                  <span>
                    Last change:{' '}
                    <strong>
                      {cfAccount.lastRatingChange.newRating -
                        cfAccount.lastRatingChange.oldRating >=
                      0
                        ? '+'
                        : ''}
                      {cfAccount.lastRatingChange.newRating - cfAccount.lastRatingChange.oldRating}
                    </strong>{' '}
                    ({cfAccount.lastRatingChange.contestName},{' '}
                    {new Date(
                      cfAccount.lastRatingChange.ratingUpdateTime * 1000
                    ).toLocaleDateString()}
                    )
                  </span>
                </>
              ) : null}
              <span>·</span>
              <span>Display only</span>
            </div>
          ) : null}

          {submissionsSyncing ? (
            <p className="status-message" role="status">
              {syncProgress
                ? `Syncing page ${syncProgress.page} — ${syncProgress.fetched} submissions fetched (${syncProgress.inserted} new)...`
                : 'Starting submission sync...'}
            </p>
          ) : null}

          <div className="settings-scan-summary" style={{ marginTop: 8 }}>
            <span>
              Catalogue last sync:{' '}
              {catalogueStatus?.fetchedAt
                ? new Date(catalogueStatus.fetchedAt).toLocaleString()
                : 'Never'}
            </span>
            <span>·</span>
            <span>{(catalogueStatus?.count ?? 0).toLocaleString()} problems cached</span>
            <span>·</span>
            <span>
              {catalogueStatus?.fetchedAt
                ? catalogueStatus.isFresh
                  ? 'Fresh (< 24h)'
                  : 'Cache older than 24h'
                : 'Offline works once cached'}
            </span>
          </div>

          {handleError ? (
            <p className="status-message status-message--error" role="alert">
              {handleError}
            </p>
          ) : null}
          {handleNotice ? (
            <p className="status-message status-message--ok" role="status">
              {handleNotice}
            </p>
          ) : null}
          {submissionsError ? (
            <p className="status-message status-message--error" role="alert">
              {submissionsError}
            </p>
          ) : null}
          {submissionsNotice ? (
            <p className="status-message status-message--ok" role="status">
              {submissionsNotice}
            </p>
          ) : null}
          {catalogueError ? (
            <p className="status-message status-message--error" role="alert">
              {catalogueError}
            </p>
          ) : null}
          {catalogueNotice ? (
            <p className="status-message status-message--ok" role="status">
              {catalogueNotice}
            </p>
          ) : null}
        </div>

        <StorageAndDataSection
          workspacePath={workspacePath}
          onReconcileUpdated={onReconcileUpdated}
          onDataChanged={onDataChanged}
          onReportsRebuilt={() => {
            void window.companion
              .getReportsStatus()
              .then((status) => {
                setReportsLastWrittenAt(status.lastWrittenAt)
                setReportsLastError(status.lastError)
              })
              .catch(() => undefined)
          }}
        />

        <div className="settings-row">
          <div>
            <div className="settings-row-label">Show tags during practice</div>
            <div className="settings-row-desc">
              Off by default so problem tags stay hidden until you mark a problem solved.
            </div>
          </div>

          <label className="classify-checkbox-label">
            <input
              type="checkbox"
              checked={showTagsDuringPractice}
              onChange={(e) => onChangeShowTagsDuringPractice?.(e.target.checked)}
            />
            <span>{showTagsDuringPractice ? 'Shown' : 'Hidden'}</span>
          </label>
        </div>

        <div className="settings-row">
          <div>
            <div className="settings-row-label">Pin timer overlay</div>
            <div className="settings-row-desc">
              Keep the floating timer window visible even when no practice session is active.
            </div>
          </div>

          <label className="classify-checkbox-label">
            <input
              type="checkbox"
              checked={overlayPin}
              onChange={(e) => {
                const next = e.target.checked
                setOverlayPin(next)
                void window.companion.setOverlayPrefs({ pinOverlay: next }).then((res) => {
                  setOverlayPin(res.settings.pinOverlay)
                })
              }}
            />
            <span>{overlayPin ? 'Pinned' : 'Auto'}</span>
          </label>
        </div>

        <div className="settings-row">
          <div>
            <div className="settings-row-label">Overlay opacity</div>
            <div className="settings-row-desc">
              Adjust transparency of the floating timer ({Math.round(overlayOpacity * 100)}%).
              Applies live.
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <input
              type="range"
              min={25}
              max={100}
              step={5}
              value={Math.round(overlayOpacity * 100)}
              aria-label="Overlay opacity"
              onChange={(e) => {
                const next = Number(e.target.value) / 100
                setOverlayOpacity(next)
                void window.companion.setOverlayPrefs({ opacity: next }).then((res) => {
                  setOverlayOpacity(res.settings.opacity)
                })
              }}
            />
            <span>{Math.round(overlayOpacity * 100)}%</span>
          </div>
        </div>

        <div className="settings-row">
          <div>
            <div className="settings-row-label">Global pause shortcut</div>
            <div className="settings-row-desc">
              Pause or resume the active session from anywhere (default: Ctrl+Alt+P). Does nothing
              when no session is running.
            </div>
            {shortcutError ? (
              <p className="status-message status-message--error" role="alert">
                {shortcutError}
              </p>
            ) : null}
            {shortcutNotice && !shortcutError ? (
              <p className="status-message">{shortcutNotice}</p>
            ) : null}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <input
              type="text"
              className="settings-input"
              value={shortcutInput}
              aria-label="Global pause shortcut"
              placeholder="Ctrl+Alt+P"
              onChange={(e) => setShortcutInput(e.target.value)}
            />
            <button
              type="button"
              className="btn"
              disabled={shortcutBusy}
              onClick={() => {
                setShortcutBusy(true)
                setShortcutError(null)
                setShortcutNotice(null)
                void window.companion
                  .setOverlayPrefs({ pauseShortcut: shortcutInput })
                  .then((res) => {
                    setShortcutSaved(res.settings.pauseShortcut)
                    if (res.shortcutError) {
                      setShortcutError(res.shortcutError)
                    } else {
                      setShortcutInput(res.settings.pauseShortcut)
                      setShortcutNotice(`Shortcut registered: ${res.settings.pauseShortcut}`)
                    }
                  })
                  .catch((err: unknown) => {
                    setShortcutError(
                      err instanceof Error ? err.message : 'Could not update shortcut.'
                    )
                  })
                  .finally(() => {
                    setShortcutBusy(false)
                  })
              }}
            >
              Save
            </button>
            <button
              type="button"
              className="btn"
              disabled={shortcutBusy || shortcutSaved === 'Ctrl+Alt+P'}
              onClick={() => {
                setShortcutBusy(true)
                setShortcutError(null)
                setShortcutNotice(null)
                void window.companion
                  .setOverlayPrefs({ pauseShortcut: 'Ctrl+Alt+P' })
                  .then((res) => {
                    setShortcutSaved(res.settings.pauseShortcut)
                    setShortcutInput(res.settings.pauseShortcut)
                    if (res.shortcutError) {
                      setShortcutError(res.shortcutError)
                    } else {
                      setShortcutNotice('Reset to Ctrl+Alt+P')
                    }
                  })
                  .catch((err: unknown) => {
                    setShortcutError(
                      err instanceof Error ? err.message : 'Could not reset shortcut.'
                    )
                  })
                  .finally(() => {
                    setShortcutBusy(false)
                  })
              }}
            >
              Reset
            </button>
          </div>
        </div>

        <div className="settings-row">
          <div>
            <div className="settings-row-label">Theme</div>
            <div className="settings-row-desc">
              Choose light, warm charcoal dark, or match Windows.
            </div>
          </div>

          <div className="segmented" role="group" aria-label="Theme">
            {THEME_OPTIONS.map((opt) => {
              const isSelected = theme === opt.value
              return (
                <button
                  key={opt.value}
                  type="button"
                  className={`segmented-btn${isSelected ? ' segmented-btn--active' : ''}`}
                  aria-pressed={isSelected}
                  onClick={() => onChangeTheme(opt.value)}
                >
                  {opt.label}
                </button>
              )
            })}
          </div>
        </div>

        <div className="settings-row">
          <div>
            <div className="settings-row-label">Application</div>
            <div className="settings-row-desc">
              {appInfo
                ? `${appInfo.name} v${appInfo.version} · Electron ${appInfo.electronVersion}`
                : 'Loading application details'}
            </div>
          </div>
        </div>

        <UpdatesCard />

        <RemindersCard />

        <div className="settings-card" aria-label="Reports settings">
          <div className="settings-row">
            <div>
              <div className="settings-row-label">Daily Markdown reports</div>
              <div className="settings-row-desc">
                Write one report per local date to &lt;workspace&gt;/
                {reportsFolderInput || 'reports'}
                /markdown/YYYY-MM-DD.md and update index.md.
              </div>
              <div className="settings-row-desc">
                Last written:{' '}
                {reportsLastWrittenAt ? new Date(reportsLastWrittenAt).toLocaleString() : 'Never'}
              </div>
              {reportsLastError ? (
                <p className="status-message status-message--error" role="alert">
                  Last error: {reportsLastError}
                </p>
              ) : null}
              {reportsFormError ? (
                <p className="status-message status-message--error" role="alert">
                  {reportsFormError}
                </p>
              ) : null}
              {reportsNotice && !reportsFormError ? (
                <p className="status-message">{reportsNotice}</p>
              ) : null}
            </div>

            <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <input
                type="checkbox"
                checked={reportsEnabled}
                onChange={(e) => {
                  const next = e.target.checked
                  setReportsEnabled(next)
                  setReportsFormError(null)
                  setReportsNotice(null)
                  void window.companion
                    .setReportsPrefs({ enabled: next })
                    .then((prefs) => {
                      setReportsEnabled(prefs.enabled)
                      return window.companion.getReportsStatus()
                    })
                    .then((status) => {
                      setReportsLastWrittenAt(status.lastWrittenAt)
                      setReportsLastError(status.lastError)
                    })
                    .catch((err: unknown) => {
                      setReportsFormError(
                        err instanceof Error ? err.message : 'Could not update reports setting.'
                      )
                    })
                }}
              />
              <span>{reportsEnabled ? 'Enabled' : 'Disabled'}</span>
            </label>
          </div>

          <div className="settings-row">
            <div>
              <div className="settings-row-label">Reports folder name</div>
              <div className="settings-row-desc">
                Single folder name in the workspace root (default: reports). Cannot be edu, .git,
                node_modules, or a rating folder (r_NNN).
              </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <input
                type="text"
                className="settings-input"
                value={reportsFolderInput}
                aria-label="Reports folder name"
                placeholder="reports"
                onChange={(e) => setReportsFolderInput(e.target.value)}
              />
              <button
                type="button"
                className="btn"
                disabled={reportsBusy}
                onClick={() => {
                  setReportsBusy(true)
                  setReportsFormError(null)
                  setReportsNotice(null)
                  void window.companion
                    .setReportsPrefs({ folderName: reportsFolderInput })
                    .then((prefs) => {
                      setReportsFolderInput(prefs.folderName)
                      setReportsNotice(`Saved folder name: ${prefs.folderName}`)
                      void loadGitStatus()
                      return window.companion.getReportsStatus()
                    })
                    .then((status) => {
                      setReportsLastWrittenAt(status.lastWrittenAt)
                      setReportsLastError(status.lastError)
                    })
                    .catch((err: unknown) => {
                      setReportsFormError(
                        err instanceof Error ? err.message : 'Invalid reports folder name.'
                      )
                    })
                    .finally(() => {
                      setReportsBusy(false)
                    })
                }}
              >
                Save
              </button>
              <button
                type="button"
                className="btn"
                disabled={reportsBusy}
                onClick={() => {
                  setReportsBusy(true)
                  setReportsFormError(null)
                  setReportsNotice(null)
                  void window.companion
                    .rebuildAllReports()
                    .then((res) => {
                      if (res.skipped) {
                        setReportsNotice('Reports export is disabled.')
                      } else if (res.ok) {
                        setReportsNotice(
                          `Rebuilt ${res.writtenDates.length} ${res.writtenDates.length === 1 ? 'report' : 'reports'}.`
                        )
                      }
                      return window.companion.getReportsStatus()
                    })
                    .then((status) => {
                      setReportsLastWrittenAt(status.lastWrittenAt)
                      setReportsLastError(status.lastError)
                    })
                    .catch((err: unknown) => {
                      setReportsLastError(
                        err instanceof Error ? err.message : 'Failed to rebuild reports.'
                      )
                    })
                    .finally(() => {
                      setReportsBusy(false)
                    })
                }}
              >
                Rebuild reports
              </button>
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}
