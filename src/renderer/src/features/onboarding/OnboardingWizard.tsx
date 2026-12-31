import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ManualBackupInfoPayload, WorkspaceScanPayload } from '../../../../shared/ipc'
import { ImportReviewPanel } from './ImportReviewPanel'
import {
  buildReviewGroups,
  createInitialDecisions,
  summarizeImportPlan,
  type ReviewStatus
} from './reviewModel'

type WizardStep = 0 | 1 | 2 | 3 | 4

const STEP_LABELS = [
  'Welcome',
  'Choose workspace',
  'Scan & preview',
  'Import review',
  'Summary'
] as const

interface OnboardingWizardProps {
  onComplete: (workspacePath: string) => Promise<void>
}

export function OnboardingWizard({ onComplete }: OnboardingWizardProps): React.JSX.Element {
  const [step, setStep] = useState<WizardStep>(0)
  const [selectedPath, setSelectedPath] = useState<string | null>(null)
  const [pickError, setPickError] = useState<string | null>(null)
  const [scanning, setScanning] = useState(false)
  const [scanError, setScanError] = useState<string | null>(null)
  const [scanPayload, setScanPayload] = useState<WorkspaceScanPayload | null>(null)
  const [decisions, setDecisions] = useState<Record<string, ReviewStatus>>({})
  const [savingWorkspace, setSavingWorkspace] = useState(false)
  const [finishError, setFinishError] = useState<string | null>(null)
  const [latestBackup, setLatestBackup] = useState<ManualBackupInfoPayload | null>(null)

  useEffect(() => {
    let active = true
    window.companion
      .listManualBackups()
      .then((list) => {
        if (!active) return
        const docs = list.filter((b) => b.location === 'documents')
        setLatestBackup(docs[0] ?? null)
      })
      .catch(() => {
        // Non-fatal during onboarding.
      })
    return () => {
      active = false
    }
  }, [])

  const reviewGroups = useMemo(
    () => (scanPayload ? buildReviewGroups(scanPayload.scan) : []),
    [scanPayload]
  )

  const importPlan = useMemo(
    () => summarizeImportPlan(reviewGroups, scanPayload?.scan ?? null, decisions),
    [reviewGroups, scanPayload, decisions]
  )

  const runScan = useCallback(async (targetPath: string): Promise<void> => {
    setScanning(true)
    setScanError(null)
    try {
      const payload = await window.companion.scanWorkspace({ path: targetPath })
      setScanPayload(payload)
      const groups = buildReviewGroups(payload.scan)
      setDecisions(createInitialDecisions(groups))
    } catch (err) {
      setScanPayload(null)
      setScanError(err instanceof Error ? err.message : 'Unable to scan folder.')
    } finally {
      setScanning(false)
    }
  }, [])

  const handleGoToScan = (): void => {
    setStep(2)
    if (selectedPath && !scanPayload && !scanning) {
      void runScan(selectedPath)
    }
  }

  const handlePickFolder = async (): Promise<void> => {
    setPickError(null)
    try {
      const result = await window.companion.pickWorkspaceFolder()
      if (result.canceled) {
        return
      }
      if (!result.valid) {
        setSelectedPath(null)
        setScanPayload(null)
        setPickError(result.reason ?? 'Selected folder is not accessible.')
        return
      }
      setSelectedPath(result.path)
      setScanPayload(null)
      setScanError(null)
      setDecisions({})
      void runScan(result.path)
    } catch (err) {
      setPickError(err instanceof Error ? err.message : 'Failed to open folder picker.')
    }
  }

  const handleFinish = async (): Promise<void> => {
    if (!selectedPath) return
    setSavingWorkspace(true)
    setFinishError(null)
    try {
      await window.companion.commitImport({
        workspacePath: selectedPath,
        decisions
      })
      await onComplete(selectedPath)
    } catch (err) {
      setFinishError(err instanceof Error ? err.message : 'Unable to import problems.')
      setSavingWorkspace(false)
    }
  }

  const workflowFoldersCount = scanPayload
    ? scanPayload.scan.ratingFolders.reduce((acc, f) => acc + f.subfoldersFound.length, 0)
    : 0
  const unparseableCount = scanPayload
    ? scanPayload.scan.files.filter((f) => f.parseResult.kind === 'unrecognised').length
    : 0

  return (
    <div className="wizard-shell">
      <div className="wizard-container">
        <header className="wizard-header">
          <div className="wizard-brand">Codeforces Companion</div>
          {latestBackup ? (
            <p className="status-message" role="status" style={{ marginTop: 8 }}>
              Existing backup found at <code className="mono-path">{latestBackup.filePath}</code>.
              After setup, go to{' '}
              <strong>Settings &gt; Storage and data &gt; Restore from file</strong> to bring it
              back.
            </p>
          ) : null}
          <ol className="wizard-steps" aria-label="Onboarding steps">
            {STEP_LABELS.map((label, idx) => {
              const stateClass =
                idx === step
                  ? 'wizard-step--active'
                  : idx < step
                    ? 'wizard-step--done'
                    : 'wizard-step--pending'
              return (
                <li key={label} className={`wizard-step ${stateClass}`}>
                  <span className="wizard-step-num">{idx + 1}</span>
                  <span>{label}</span>
                </li>
              )
            })}
          </ol>
        </header>

        {step === 0 && (
          <section className="wizard-panel" aria-labelledby="wizard-welcome-title">
            <h1 id="wizard-welcome-title" className="page-title">
              Welcome to Codeforces Companion
            </h1>
            <p className="page-subtitle">
              A calm, local-first desk for practicing Codeforces problems in your existing folder.
            </p>
            <ul className="wizard-points">
              <li>Works offline; Codeforces API features are optional.</li>
              <li>Never submits code or edits the contents of your solution files.</li>
              <li>App data and settings are stored locally outside your solutions repository.</li>
              <li>Daily practice reports are written only into your workspace reports/ folder.</li>
            </ul>
            <div className="wizard-actions">
              <div />
              <button type="button" className="btn btn--primary" onClick={() => setStep(1)}>
                Get started
              </button>
            </div>
          </section>
        )}

        {step === 1 && (
          <section className="wizard-panel" aria-labelledby="wizard-choose-title">
            <h1 id="wizard-choose-title" className="page-title">
              Choose your workspace
            </h1>
            <p className="page-subtitle">
              Select the root folder containing your rating directories (such as r_800, r_1200).
              Nothing will be modified or written inside this folder.
            </p>
            <p className="layout-hint">
              Expected layout: <code>&lt;workspace&gt;/r_800/</code> (solved files at the rating
              root), <code>r_800/todo</code>, <code>r_800/attempted</code>, <code>r_800/later</code>
              ; <code>edu</code>, <code>reports</code>, <code>.git</code>, and{' '}
              <code>node_modules</code> are ignored. Tracked folders are <code>r_800</code> to{' '}
              <code>r_3500</code> in steps of 100.
            </p>

            <div className="workspace-picker-box">
              <div>
                <div className="settings-row-label">Selected folder</div>
                <div className="settings-row-desc mono-path">
                  {selectedPath ?? 'No folder selected yet'}
                </div>
              </div>
              <button type="button" className="btn" onClick={() => void handlePickFolder()}>
                {selectedPath ? 'Change folder' : 'Choose folder'}
              </button>
            </div>

            {pickError ? (
              <p className="status-message status-message--error" role="alert">
                {pickError}
              </p>
            ) : null}

            {selectedPath ? (
              <p className="status-message status-message--ok">Folder exists and is readable.</p>
            ) : null}

            {selectedPath && scanning ? (
              <p className="empty-panel-note">Checking folders...</p>
            ) : null}

            {selectedPath && scanPayload ? (
              <div style={{ marginTop: 8 }}>
                <p className="empty-panel-note">
                  Valid folders found:{' '}
                  {scanPayload.scan.ratingFolders.length > 0
                    ? scanPayload.scan.ratingFolders.map((f) => f.name).join(', ')
                    : 'None'}
                </p>
                {scanPayload.scan.ignoredRatingFolders.length > 0 ? (
                  <p className="empty-panel-note">
                    Ignored {scanPayload.scan.ignoredRatingFolders.length}{' '}
                    {scanPayload.scan.ignoredRatingFolders.length === 1 ? 'folder' : 'folders'}:{' '}
                    {scanPayload.scan.ignoredRatingFolders.join(', ')}. Tracked folders are r_800 to
                    r_3500 in steps of 100.
                  </p>
                ) : null}
              </div>
            ) : null}

            <div className="wizard-actions">
              <button type="button" className="btn" onClick={() => setStep(0)}>
                Back
              </button>
              <button
                type="button"
                className="btn btn--primary"
                disabled={!selectedPath}
                onClick={handleGoToScan}
              >
                Scan and preview
              </button>
            </div>
          </section>
        )}

        {step === 2 && (
          <section className="wizard-panel" aria-labelledby="wizard-scan-title">
            <h1 id="wizard-scan-title" className="page-title">
              Scan and preview
            </h1>
            <p className="page-subtitle">
              Read-only scan of <span className="mono-path">{selectedPath}</span>
            </p>

            {scanning ? (
              <div className="empty-panel">
                <p className="empty-panel-body">Scanning workspace folders...</p>
              </div>
            ) : scanError ? (
              <div className="empty-panel">
                <p className="status-message status-message--error" role="alert">
                  {scanError}
                </p>
                <div style={{ marginTop: 12 }}>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => selectedPath && void runScan(selectedPath)}
                  >
                    Retry scan
                  </button>
                </div>
              </div>
            ) : scanPayload ? (
              <div className="scan-summary-grid">
                <div className="scan-stat">
                  <div className="scan-stat-label">Rating folders</div>
                  <div className="scan-stat-value">{scanPayload.scan.ratingFolders.length}</div>
                </div>
                <div className="scan-stat">
                  <div className="scan-stat-label">Workflow folders</div>
                  <div className="scan-stat-value">{workflowFoldersCount}</div>
                </div>
                <div className="scan-stat">
                  <div className="scan-stat-label">Candidate .py files</div>
                  <div className="scan-stat-value">{scanPayload.scan.files.length}</div>
                </div>
                <div className="scan-stat">
                  <div className="scan-stat-label">Conflicts / duplicates</div>
                  <div className="scan-stat-value">{scanPayload.scan.conflicts.length}</div>
                </div>
                <div className="scan-stat">
                  <div className="scan-stat-label">Unrecognised names</div>
                  <div className="scan-stat-value">{unparseableCount}</div>
                </div>
                <div className="scan-stat">
                  <div className="scan-stat-label">Unsupported extensions</div>
                  <div className="scan-stat-value">{scanPayload.scan.unsupportedFiles.length}</div>
                </div>
                <div className="scan-stat">
                  <div className="scan-stat-label">.gitignore</div>
                  <div className="scan-stat-value">
                    {scanPayload.hasGitignore ? 'Detected' : 'Not found'}
                  </div>
                </div>
                <div className="scan-stat">
                  <div className="scan-stat-label">.git repository</div>
                  <div className="scan-stat-value">
                    {scanPayload.hasGit ? 'Present (read-only)' : 'Not found'}
                  </div>
                </div>
              </div>
            ) : null}

            {scanPayload && scanPayload.scan.ignoredRatingFolders.length > 0 ? (
              <p className="empty-panel-note">
                Ignored {scanPayload.scan.ignoredRatingFolders.length}{' '}
                {scanPayload.scan.ignoredRatingFolders.length === 1 ? 'folder' : 'folders'}:{' '}
                {scanPayload.scan.ignoredRatingFolders.join(', ')}. Tracked folders are r_800 to
                r_3500 in steps of 100.
              </p>
            ) : null}

            <div className="wizard-actions">
              <button type="button" className="btn" onClick={() => setStep(1)}>
                Back
              </button>
              <button
                type="button"
                className="btn btn--primary"
                disabled={!scanPayload || scanning}
                onClick={() => setStep(3)}
              >
                Review files
              </button>
            </div>
          </section>
        )}

        {step === 3 && selectedPath && scanPayload && (
          <ImportReviewPanel
            workspacePath={selectedPath}
            scanPayload={scanPayload}
            decisions={decisions}
            onChangeDecisions={setDecisions}
            onBack={() => setStep(2)}
            onContinue={() => setStep(4)}
            primaryActionLabel="Continue to summary"
          />
        )}

        {step === 4 && (
          <section className="wizard-panel" aria-labelledby="wizard-summary-title">
            <h1 id="wizard-summary-title" className="page-title">
              Import summary
            </h1>
            <p className="page-subtitle">
              Confirm to import your reviewed problems into the local database. Importing writes
              only to the database; nothing in your workspace folder changes.
            </p>

            <div className="summary-list">
              <div className="summary-row">
                <span className="summary-label">Workspace path</span>
                <span className="mono-path">{selectedPath}</span>
              </div>
              <div className="summary-row">
                <span className="summary-label">Rating folders detected</span>
                <span>{scanPayload?.scan.ratingFolders.length ?? 0}</span>
              </div>
              <div className="summary-row">
                <span className="summary-label">Problems to import</span>
                <span>
                  {importPlan.importableCount} total ({importPlan.byStatus.solved} Solved ·{' '}
                  {importPlan.byStatus.attempted} Attempted · {importPlan.byStatus.later} Later ·{' '}
                  {importPlan.byStatus.todo} Todo · {importPlan.byStatus.unreviewed} Unreviewed)
                </span>
              </div>
              <div className="summary-row">
                <span className="summary-label">Duplicate-key conflicts (skipped)</span>
                <span>
                  {importPlan.conflictKeyCount} conflicts ({importPlan.conflictFileCount} files)
                </span>
              </div>
              <div className="summary-row">
                <span className="summary-label">Unrecognised files (local:&lt;path&gt;)</span>
                <span>{importPlan.unrecognisedCount} Unreviewed</span>
              </div>
              <div className="summary-row">
                <span className="summary-label">Git &amp; .gitignore</span>
                <span>
                  .git {scanPayload?.hasGit ? 'present' : 'not found'} · .gitignore{' '}
                  {scanPayload?.hasGitignore ? 'detected' : 'not found'}
                </span>
              </div>
            </div>

            {finishError ? (
              <p className="status-message status-message--error" role="alert">
                {finishError}
              </p>
            ) : null}

            <div className="wizard-actions">
              <button type="button" className="btn" onClick={() => setStep(3)}>
                Back
              </button>
              <button
                type="button"
                className="btn btn--primary"
                disabled={savingWorkspace}
                onClick={() => void handleFinish()}
              >
                {savingWorkspace ? 'Importing...' : 'Import & open app'}
              </button>
            </div>
          </section>
        )}
      </div>
    </div>
  )
}
