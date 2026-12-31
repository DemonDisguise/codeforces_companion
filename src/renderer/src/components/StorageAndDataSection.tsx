import { useCallback, useEffect, useState } from 'react'
import { FocusTrapDialog } from './FocusTrapDialog'
import type {
  DatabaseInfoPayload,
  IntegrityCheckFullResponse,
  ManualBackupInfoPayload,
  ReconcileStatePayload,
  StorageOverviewPayload,
  ValidateRestoreTargetResponse
} from '../../../shared/ipc'

interface StorageAndDataSectionProps {
  workspacePath: string
  onReconcileUpdated?: (state: ReconcileStatePayload) => void
  onReportsRebuilt?: () => void
  onDataChanged?: () => void
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  const kb = bytes / 1024
  if (kb < 1024) return `${kb.toFixed(1)} KB`
  const mb = kb / 1024
  return `${mb.toFixed(2)} MB`
}

function formatTimestamp(iso: string | null): string {
  if (!iso) return 'Never'
  const ts = Date.parse(iso)
  return Number.isFinite(ts) ? new Date(ts).toLocaleString() : iso
}

type PendingRestore = {
  label: string
  backupId?: string
  filePath?: string
  validation: ValidateRestoreTargetResponse
}

export function StorageAndDataSection({
  workspacePath,
  onReconcileUpdated,
  onReportsRebuilt,
  onDataChanged
}: StorageAndDataSectionProps): React.JSX.Element {
  const [overview, setOverview] = useState<StorageOverviewPayload | null>(null)
  const [overviewLoading, setOverviewLoading] = useState(true)
  const [overviewError, setOverviewError] = useState<string | null>(null)

  const [dbInfo, setDbInfo] = useState<DatabaseInfoPayload | null>(null)
  const [backups, setBackups] = useState<ManualBackupInfoPayload[]>([])

  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [lastBackupSaved, setLastBackupSaved] = useState<ManualBackupInfoPayload | null>(null)
  const [error, setError] = useState<string | null>(null)

  const [pendingRestore, setPendingRestore] = useState<PendingRestore | null>(null)
  const [integrityResult, setIntegrityResult] = useState<IntegrityCheckFullResponse | null>(null)

  const [showClearCacheConfirm, setShowClearCacheConfirm] = useState(false)
  const [clearCacheIncludeSubs, setClearCacheIncludeSubs] = useState(false)

  const [exportIncludeSubs, setExportIncludeSubs] = useState(false)

  const [showDeleteAllDialog, setShowDeleteAllDialog] = useState(false)
  const [deleteAllTyped, setDeleteAllTyped] = useState('')
  const [deleteAllSaveBackup, setDeleteAllSaveBackup] = useState(true)

  const refreshAll = useCallback(async (): Promise<void> => {
    setOverviewLoading(true)
    setOverviewError(null)
    try {
      const [ov, info, backupList] = await Promise.all([
        window.companion.getStorageOverview(),
        window.companion.getDatabaseInfo(),
        window.companion.listManualBackups()
      ])
      setOverview(ov)
      setDbInfo(info)
      setBackups(backupList)
    } catch (err) {
      setOverviewError(err instanceof Error ? err.message : 'Unable to load storage overview.')
    } finally {
      setOverviewLoading(false)
    }
  }, [])

  useEffect(() => {
    let active = true
    Promise.all([
      window.companion.getStorageOverview(),
      window.companion.getDatabaseInfo(),
      window.companion.listManualBackups()
    ])
      .then(([ov, info, backupList]) => {
        if (!active) return
        setOverview(ov)
        setDbInfo(info)
        setBackups(backupList)
        setOverviewError(null)
      })
      .catch((err) => {
        if (!active) return
        setOverviewError(err instanceof Error ? err.message : 'Unable to load storage overview.')
      })
      .finally(() => {
        if (active) setOverviewLoading(false)
      })
    return () => {
      active = false
    }
  }, [workspacePath])

  const isBusy = busyAction !== null

  const handleBackupNow = async (): Promise<void> => {
    if (isBusy) return
    setBusyAction('backup')
    setError(null)
    setNotice(null)
    setLastBackupSaved(null)
    try {
      const backup = await window.companion.backupNow()
      setLastBackupSaved(backup)
      await refreshAll()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create backup.')
    } finally {
      setBusyAction(null)
    }
  }

  const handlePrepareRestore = async (input: {
    label: string
    backupId?: string
    filePath?: string
  }): Promise<void> => {
    if (isBusy) return
    setBusyAction('validate-restore')
    setError(null)
    setNotice(null)
    setLastBackupSaved(null)
    try {
      const validation = await window.companion.validateRestoreTarget({
        backupId: input.backupId,
        filePath: input.filePath
      })
      if (!validation.ok) {
        setPendingRestore(null)
        setError(validation.error ?? 'Backup validation failed.')
        return
      }
      setPendingRestore({
        label: input.label,
        backupId: input.backupId,
        filePath: input.filePath,
        validation
      })
    } catch (err) {
      setPendingRestore(null)
      setError(err instanceof Error ? err.message : 'Unable to validate backup file.')
    } finally {
      setBusyAction(null)
    }
  }

  const handlePickRestoreFile = async (): Promise<void> => {
    if (isBusy) return
    setError(null)
    setNotice(null)
    try {
      const picked = await window.companion.pickRestoreFile()
      if (picked.canceled) return
      await handlePrepareRestore({
        label: picked.filePath,
        filePath: picked.filePath
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to open file picker.')
    }
  }

  const handleConfirmRestore = async (): Promise<void> => {
    if (!pendingRestore || isBusy) return
    setBusyAction('restore')
    setError(null)
    setNotice(null)
    setLastBackupSaved(null)
    try {
      const res = await window.companion.restoreFromBackup({
        backupId: pendingRestore.backupId,
        filePath: pendingRestore.filePath
      })
      setDbInfo(res.dbInfo)
      onReconcileUpdated?.(res.reconcileState)
      onDataChanged?.()
      setPendingRestore(null)
      const adoptNote = res.adoptedWorkspaceId
        ? ` Workspace ID updated to ${res.adoptedWorkspaceId}.`
        : ''
      setNotice(
        `Restored database (${res.problemCount} problems, ${res.sessionCount} sessions)${res.safetySnapshotId ? '. A safety snapshot of your previous database was saved first.' : '.'}${adoptNote}`
      )
      await refreshAll()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Restore failed. Current database untouched.')
    } finally {
      setBusyAction(null)
    }
  }

  const handleIntegrityCheck = async (): Promise<void> => {
    if (isBusy) return
    setBusyAction('integrity')
    setError(null)
    setNotice(null)
    try {
      const result = await window.companion.checkIntegrityFull()
      setIntegrityResult(result)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to run integrity check.')
    } finally {
      setBusyAction(null)
    }
  }

  const handleClearApiCache = async (): Promise<void> => {
    if (isBusy) return
    setBusyAction('clear-cache')
    setError(null)
    setNotice(null)
    try {
      const res = await window.companion.clearApiCache({
        clearSubmissions: clearCacheIncludeSubs
      })
      setShowClearCacheConfirm(false)
      const extra = clearCacheIncludeSubs
        ? ` Also cleared ${res.submissionsRemoved.toLocaleString()} submissions and ${res.ratingHistoryRemoved.toLocaleString()} rating entries.`
        : ''
      setNotice(
        `Cleared ${res.catalogueRowsRemoved.toLocaleString()} cached catalogue entries. Practice progress, sessions, and notes were kept.${extra}`
      )
      setClearCacheIncludeSubs(false)
      onDataChanged?.()
      await refreshAll()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to clear API cache.')
    } finally {
      setBusyAction(null)
    }
  }

  const handleRebuildReports = async (): Promise<void> => {
    if (isBusy) return
    setBusyAction('rebuild-reports')
    setError(null)
    setNotice(null)
    try {
      const res = await window.companion.rebuildAllReports()
      if (res.skipped) {
        setNotice('Reports export is currently disabled in Settings.')
      } else if (res.ok) {
        setNotice(
          `Rebuilt ${res.writtenDates.length} ${res.writtenDates.length === 1 ? 'report' : 'reports'}.`
        )
      } else if (res.error) {
        setError(res.error)
      }
      onReportsRebuilt?.()
      await refreshAll()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to rebuild reports.')
    } finally {
      setBusyAction(null)
    }
  }

  const handleExportData = async (): Promise<void> => {
    if (isBusy) return
    setBusyAction('export')
    setError(null)
    setNotice(null)
    try {
      const res = await window.companion.exportData({ includeSubmissions: exportIncludeSubs })
      if (res.canceled) return
      setNotice(
        `Exported ${res.problemCount} problems and ${res.sessionCount} sessions (${formatBytes(res.bytesWritten)}) to ${res.filePath}.`
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to export data.')
    } finally {
      setBusyAction(null)
    }
  }

  const handleClearOldLogs = async (): Promise<void> => {
    if (isBusy) return
    setBusyAction('clear-logs')
    setError(null)
    setNotice(null)
    try {
      const res = await window.companion.clearOldLogs()
      if (res.errors.length > 0) {
        setError(`Log cleanup finished with errors: ${res.errors.join('; ')}`)
      } else {
        setNotice(
          `Removed ${res.removedCount} old log ${res.removedCount === 1 ? 'file' : 'files'} (${formatBytes(res.removedBytes)}). Current log kept.`
        )
      }
      await refreshAll()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to clear old logs.')
    } finally {
      setBusyAction(null)
    }
  }

  const handleDeleteAllData = async (): Promise<void> => {
    if (isBusy || deleteAllTyped !== 'DELETE') return
    setBusyAction('delete-all')
    setError(null)
    setNotice(null)
    setLastBackupSaved(null)
    try {
      const res = await window.companion.deleteAllAppData({
        confirmation: 'DELETE',
        saveBackupFirst: deleteAllSaveBackup
      })
      if (!res.ok) {
        setError(
          res.backupError
            ? `Backup failed — nothing was deleted: ${res.backupError}`
            : `Could not remove all app data: ${res.errors.join('; ')}`
        )
        setBusyAction(null)
        return
      }
      setShowDeleteAllDialog(false)
      setNotice(
        res.message ??
          (res.restarting
            ? 'App data deleted. Restarting into onboarding...'
            : 'App data deleted. Start the app again to set it up.')
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete app data.')
      setBusyAction(null)
    }
  }

  return (
    <div className="settings-card" aria-label="Storage and data settings">
      <div className="settings-row-top">
        <div>
          <div className="settings-row-label">Storage and data</div>
          <div className="settings-row-desc mono-path">
            {overview?.dbPath ?? dbInfo?.dbPath ?? 'No database open'}
          </div>
        </div>
        <div className="settings-actions">
          <button type="button" className="btn" disabled={isBusy} onClick={() => void refreshAll()}>
            Refresh
          </button>
          <button
            type="button"
            className="btn"
            disabled={!dbInfo?.dbPath && !overview?.dbPath}
            onClick={() => {
              setError(null)
              void window.companion.revealDatabasePath().catch((err) => {
                setError(err instanceof Error ? err.message : 'Unable to reveal database.')
              })
            }}
          >
            Reveal in Explorer
          </button>
        </div>
      </div>

      {overviewLoading && !overview ? (
        <p className="settings-row-desc" style={{ marginTop: 8 }}>
          Loading storage details...
        </p>
      ) : null}

      {overviewError ? (
        <p className="status-message status-message--error" role="alert">
          {overviewError}
        </p>
      ) : null}

      {overview ? (
        <div className="settings-scan-summary" style={{ marginTop: 10 }}>
          <span>
            Workspace ID: <code>{overview.workspaceId ?? '—'}</code>
          </span>
          <span>·</span>
          <span>Schema v{overview.schemaVersion ?? '—'}</span>
          <span>·</span>
          <span>Journal: {overview.journalMode ?? '—'}</span>
          <span>·</span>
          <span>Database: {formatBytes(overview.dbSizeBytes)}</span>
          <span>·</span>
          <span>
            Backups: {formatBytes(overview.manualBackupsSizeBytes)} ({overview.manualBackupsCount})
          </span>
          <span>·</span>
          <span>
            API cache: {overview.apiCacheCatalogueRows.toLocaleString()} rows (~
            {formatBytes(overview.apiCacheApproxBytes)})
          </span>
          <span>·</span>
          <span>Reports: {formatBytes(overview.reportsSizeBytes)}</span>
          <span>·</span>
          <span>Logs: {formatBytes(overview.logsSizeBytes)}</span>
          <span>·</span>
          <span>Last backup: {formatTimestamp(overview.lastManualBackupAt)}</span>
          <span>·</span>
          <span>Last catalogue sync: {formatTimestamp(overview.lastCatalogueSyncAt)}</span>
          <span>·</span>
          <span>Last submissions sync: {formatTimestamp(overview.lastSubmissionsSyncAt)}</span>
        </div>
      ) : null}

      <div className="settings-row" style={{ marginTop: 12 }}>
        <div>
          <div className="settings-row-label">Backups and restore</div>
          <div className="settings-row-desc">
            Saved to <code>Documents\Codeforces Companion Backups</code>. Never auto-pruned and
            never touched by &ldquo;Delete all app data&rdquo;.
          </div>
        </div>
        <div className="settings-actions">
          <button
            type="button"
            className="btn btn--primary"
            disabled={isBusy}
            onClick={() => void handleBackupNow()}
          >
            {busyAction === 'backup' ? 'Backing up...' : 'Back up now'}
          </button>
          <button
            type="button"
            className="btn"
            disabled={isBusy}
            onClick={() => void handlePickRestoreFile()}
          >
            Restore from file...
          </button>
        </div>
      </div>

      {lastBackupSaved ? (
        <div
          className="status-message status-message--ok"
          role="status"
          style={{
            marginTop: 8,
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 10
          }}
        >
          <span className="mono-path">Saved to {lastBackupSaved.filePath}</span>
          <button
            type="button"
            className="btn btn--small"
            onClick={() => {
              void window.companion
                .revealManualBackup({ backupId: lastBackupSaved.id })
                .catch(() => undefined)
            }}
          >
            Reveal
          </button>
        </div>
      ) : null}

      {pendingRestore ? (
        <FocusTrapDialog
          className="classify-alert classify-alert--warning"
          ariaLabel="Confirm restore from backup"
          ariaModal={false}
          style={{ marginTop: 10 }}
          onClose={() => setPendingRestore(null)}
          disableEscape={isBusy}
        >
          <div>
            <strong>Confirm restore</strong> — this will replace your currently open database (
            {overview?.problemCount ?? dbInfo?.problemCount ?? 0} problems,{' '}
            {overview?.sessionCount ?? 0} sessions) with{' '}
            <code className="mono-path">{pendingRestore.label}</code> (
            {pendingRestore.validation.problemCount} problems,{' '}
            {pendingRestore.validation.sessionCount} sessions, schema v
            {pendingRestore.validation.schemaVersion}).
          </div>
          {pendingRestore.validation.willAdoptWorkspaceId &&
          pendingRestore.validation.adoptReason ? (
            <div className="settings-row-desc" style={{ marginTop: 4 }}>
              <strong>Note:</strong> {pendingRestore.validation.adoptReason}
            </div>
          ) : null}
          <div className="settings-row-desc" style={{ marginTop: 4 }}>
            A safety copy of the current database will be saved before replacing it.
            {overview?.schemaVersion !== null &&
            overview?.schemaVersion !== undefined &&
            pendingRestore.validation.schemaVersion < overview.schemaVersion
              ? ` This older backup (v${pendingRestore.validation.schemaVersion}) will be migrated forward to v${overview.schemaVersion} after restore.`
              : ''}
          </div>
          <div className="settings-actions" style={{ marginTop: 8 }}>
            <button
              type="button"
              className="btn btn--primary btn--small"
              disabled={isBusy}
              onClick={() => void handleConfirmRestore()}
            >
              {busyAction === 'restore' ? 'Restoring...' : 'Confirm restore'}
            </button>
            <button
              type="button"
              className="btn btn--small"
              disabled={isBusy}
              onClick={() => setPendingRestore(null)}
            >
              Cancel
            </button>
          </div>
        </FocusTrapDialog>
      ) : null}

      {backups.length > 0 ? (
        <div style={{ marginTop: 10 }}>
          <div className="settings-row-label" style={{ marginBottom: 6 }}>
            Backups ({backups.length})
          </div>
          <div className="git-files-box" aria-label="Backups">
            {backups.map((b) => (
              <div
                key={`${b.location}:${b.id}`}
                className="git-file-row"
                style={{ justifyContent: 'space-between', alignItems: 'center' }}
              >
                <div>
                  <span className="mono-path">{formatTimestamp(b.createdAt)}</span>
                  <span className="settings-row-desc" style={{ marginLeft: 8 }}>
                    {b.workspaceFolderName ? `${b.workspaceFolderName} · ` : ''}
                    {b.problemCount} problems · {b.sessionCount} sessions ·{' '}
                    {formatBytes(b.fileSizeBytes)}
                    {b.location === 'app-data' ? ' (in app data)' : ''}
                  </span>
                </div>
                <div className="settings-actions">
                  <button
                    type="button"
                    className="btn btn--small"
                    disabled={isBusy}
                    onClick={() => {
                      setError(null)
                      void window.companion.revealManualBackup({ backupId: b.id }).catch((err) => {
                        setError(err instanceof Error ? err.message : 'Unable to reveal backup.')
                      })
                    }}
                  >
                    Reveal
                  </button>
                  <button
                    type="button"
                    className="btn btn--small"
                    disabled={isBusy}
                    onClick={() =>
                      void handlePrepareRestore({
                        label: formatTimestamp(b.createdAt),
                        backupId: b.id
                      })
                    }
                  >
                    Restore
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <p className="settings-row-desc" style={{ marginTop: 6 }}>
          No backups found yet. Use &ldquo;Back up now&rdquo; to save a copy in{' '}
          <code>Documents\Codeforces Companion Backups</code>.
        </p>
      )}

      <p className="settings-row-desc" style={{ marginTop: 8 }}>
        Automatic safety copies: {overview?.snapshotsCount ?? 0} (kept in app data)
      </p>

      <div className="settings-row" style={{ marginTop: 12 }}>
        <div>
          <div className="settings-row-label">Maintenance</div>
          <div className="settings-row-desc">
            Check database health, rebuild reports, clear cached API data, or prune logs older than{' '}
            {overview?.logRetentionDays ?? 14} days. Practice history is never auto-deleted.
          </div>
        </div>
        <div className="settings-actions" style={{ flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn"
            disabled={isBusy}
            onClick={() => void handleIntegrityCheck()}
          >
            {busyAction === 'integrity' ? 'Checking...' : 'Integrity check'}
          </button>
          <button
            type="button"
            className="btn"
            disabled={isBusy}
            onClick={() => void handleRebuildReports()}
          >
            {busyAction === 'rebuild-reports' ? 'Rebuilding...' : 'Rebuild reports'}
          </button>
          <button
            type="button"
            className="btn"
            disabled={isBusy}
            onClick={() => {
              setShowClearCacheConfirm(true)
              setClearCacheIncludeSubs(false)
            }}
          >
            Clear API cache
          </button>
          <button
            type="button"
            className="btn"
            disabled={isBusy}
            onClick={() => void handleClearOldLogs()}
          >
            {busyAction === 'clear-logs' ? 'Clearing logs...' : 'Clear old logs'}
          </button>
        </div>
      </div>

      {integrityResult ? (
        <div
          className={
            integrityResult.ok
              ? 'status-message status-message--ok'
              : 'classify-alert classify-alert--warning'
          }
          role={integrityResult.ok ? 'status' : 'alert'}
          style={{ marginTop: 8 }}
        >
          <div>
            <strong>{integrityResult.ok ? 'Integrity OK' : 'Integrity check found issues'}</strong>{' '}
            — {integrityResult.summary}
          </div>
          {!integrityResult.integrityOk ? (
            <div className="settings-row-desc" style={{ marginTop: 4 }}>
              {integrityResult.integrityMessages.join('; ')}
            </div>
          ) : null}
          {integrityResult.foreignKeyIssues.length > 0 ? (
            <div className="settings-row-desc" style={{ marginTop: 4 }}>
              Broken references:{' '}
              {integrityResult.foreignKeyIssues
                .slice(0, 5)
                .map((i) => `${i.table} row ${i.rowid} -> ${i.parent}`)
                .join(', ')}
            </div>
          ) : null}
        </div>
      ) : null}

      {showClearCacheConfirm ? (
        <FocusTrapDialog
          className="classify-alert classify-alert--warning"
          ariaLabel="Confirm clear API cache"
          ariaModal={false}
          style={{ marginTop: 10 }}
          onClose={() => setShowClearCacheConfirm(false)}
          disableEscape={isBusy}
        >
          <div>
            Clear cached Codeforces catalogue data? All practice progress, sessions, notes, and
            problem statuses will be kept.
          </div>
          <label className="classify-checkbox-label" style={{ marginTop: 8 }}>
            <input
              type="checkbox"
              checked={clearCacheIncludeSubs}
              onChange={(e) => setClearCacheIncludeSubs(e.target.checked)}
            />
            <span>Also clear synced submissions and rating history (they can be synced again)</span>
          </label>
          <div className="settings-actions" style={{ marginTop: 8 }}>
            <button
              type="button"
              className="btn btn--primary btn--small"
              disabled={isBusy}
              onClick={() => void handleClearApiCache()}
            >
              {busyAction === 'clear-cache' ? 'Clearing...' : 'Confirm clear cache'}
            </button>
            <button
              type="button"
              className="btn btn--small"
              disabled={isBusy}
              onClick={() => setShowClearCacheConfirm(false)}
            >
              Cancel
            </button>
          </div>
        </FocusTrapDialog>
      ) : null}

      <div className="settings-row" style={{ marginTop: 12 }}>
        <div>
          <div className="settings-row-label">Export data (JSON)</div>
          <div className="settings-row-desc">
            Export data (JSON): a readable copy of your progress for other tools. It cannot be
            imported back; use Back up now if you want to restore later.
          </div>
          <label className="classify-checkbox-label" style={{ marginTop: 6 }}>
            <input
              type="checkbox"
              checked={exportIncludeSubs}
              onChange={(e) => setExportIncludeSubs(e.target.checked)}
            />
            <span>Include synced submissions</span>
          </label>
        </div>
        <div className="settings-actions">
          <button
            type="button"
            className="btn"
            disabled={isBusy}
            onClick={() => void handleExportData()}
          >
            {busyAction === 'export' ? 'Exporting...' : 'Export data'}
          </button>
        </div>
      </div>

      <div className="settings-row" style={{ marginTop: 12 }}>
        <div>
          <div className="settings-row-label">Delete all app data</div>
          <div className="settings-row-desc">
            Removes app databases, snapshots, legacy app-data backups, settings, and logs. Your
            solutions folder, reports inside it, and any backups saved in Documents are never
            touched.
          </div>
        </div>
        <div className="settings-actions">
          <button
            type="button"
            className="btn"
            disabled={isBusy}
            onClick={() => {
              setShowDeleteAllDialog(true)
              setDeleteAllTyped('')
              setDeleteAllSaveBackup(true)
            }}
          >
            Delete all app data...
          </button>
        </div>
      </div>

      {showDeleteAllDialog ? (
        <FocusTrapDialog
          className="classify-alert classify-alert--warning"
          ariaLabel="Confirm delete all app data"
          ariaModal={false}
          style={{ marginTop: 10 }}
          onClose={() => setShowDeleteAllDialog(false)}
          disableEscape={isBusy}
        >
          <div>
            <strong>Delete all app data?</strong> This cannot be undone.
          </div>
          <ul className="settings-row-desc" style={{ marginTop: 6, paddingLeft: 18 }}>
            <li>
              <strong>Deleted:</strong> databases, automatic safety copies, legacy app-data backups,
              settings, and diagnostic logs inside app data.
            </li>
            <li>
              <strong>NOT deleted:</strong> your solutions workspace ({workspacePath}), the reports
              folder inside it, and any backups saved in Documents.
            </li>
          </ul>
          <label className="classify-checkbox-label" style={{ marginTop: 8 }}>
            <input
              type="checkbox"
              checked={deleteAllSaveBackup}
              disabled={isBusy}
              onChange={(e) => setDeleteAllSaveBackup(e.target.checked)}
            />
            <span>Save a backup to Documents\Codeforces Companion Backups first (recommended)</span>
          </label>
          <div style={{ marginTop: 10 }}>
            <label htmlFor="delete-all-confirm-input" className="settings-row-desc">
              Type <code>DELETE</code> to confirm:
            </label>
            <input
              id="delete-all-confirm-input"
              type="text"
              className="settings-input"
              style={{ marginLeft: 8 }}
              value={deleteAllTyped}
              disabled={isBusy}
              placeholder="DELETE"
              onChange={(e) => setDeleteAllTyped(e.target.value)}
            />
          </div>
          <div className="settings-actions" style={{ marginTop: 10 }}>
            <button
              type="button"
              className="btn btn--primary btn--small"
              disabled={isBusy || deleteAllTyped !== 'DELETE'}
              onClick={() => void handleDeleteAllData()}
            >
              {busyAction === 'delete-all' ? 'Deleting...' : 'Delete all app data'}
            </button>
            <button
              type="button"
              className="btn btn--small"
              disabled={isBusy}
              onClick={() => setShowDeleteAllDialog(false)}
            >
              Cancel
            </button>
          </div>
        </FocusTrapDialog>
      ) : null}

      {notice ? (
        <p className="status-message status-message--ok" role="status" style={{ marginTop: 8 }}>
          {notice}
        </p>
      ) : null}

      {dbInfo?.duplicateDbWarning ? (
        <div
          className="classify-alert classify-alert--warning"
          role="alert"
          style={{ marginTop: 8 }}
        >
          {dbInfo.duplicateDbWarning}
        </div>
      ) : null}

      {error ? (
        <p className="status-message status-message--error" role="alert" style={{ marginTop: 8 }}>
          {error}
        </p>
      ) : null}
    </div>
  )
}
