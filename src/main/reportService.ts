import { randomUUID } from 'node:crypto'
import * as fsPromises from 'node:fs/promises'
import path from 'node:path'
import {
  DEFAULT_REPORTS_ENABLED,
  DEFAULT_REPORTS_FOLDER_NAME,
  getSystemTimeZone,
  isPathInsideWorkspace,
  isValidLocalDateKey,
  renderDailyReportMarkdown,
  renderReportsIndexMarkdown,
  toLocalDateKey,
  validateReportsFolderName,
  withLockedFileRetry,
  type DailyReportData
} from '../core'
import {
  buildDailyReportDataFromDb,
  buildReportsIndexEntriesFromDb,
  collectAllReportDates,
  getLocalDatesForSession,
  listReportDaysFromDb,
  readReportsSettingsFromDb,
  writeReportsSettingsToDb,
  type DatabaseContext,
  type DailyNoteRecord,
  type ReportDayListItem,
  type ReportsSettings
} from '../database'

export const REPORT_DEBOUNCE_MS = 2000

export interface ReportFsAdapter {
  realpath(targetPath: string): Promise<string>
  lstat(targetPath: string): Promise<{ isSymbolicLink(): boolean; isDirectory(): boolean }>
  mkdir(targetPath: string, options?: { recursive?: boolean }): Promise<string | undefined>
  open(
    targetPath: string,
    flags: string
  ): Promise<{
    writeFile(data: string, encoding: BufferEncoding): Promise<void>
    sync(): Promise<void>
    close(): Promise<void>
  }>
  rename(oldPath: string, newPath: string): Promise<void>
  unlink(targetPath: string): Promise<void>
  readdir(targetPath: string): Promise<string[]>
}

const defaultReportFsAdapter: ReportFsAdapter = {
  realpath: (p) => fsPromises.realpath(p),
  lstat: (p) => fsPromises.lstat(p),
  mkdir: (p, opts) => fsPromises.mkdir(p, opts),
  open: async (p, flags) => {
    const handle = await fsPromises.open(p, flags)
    return {
      writeFile: (data, encoding) => handle.writeFile(data, encoding),
      sync: () => handle.sync(),
      close: () => handle.close()
    }
  },
  rename: (oldPath, newPath) => fsPromises.rename(oldPath, newPath),
  unlink: (p) => fsPromises.unlink(p),
  readdir: (p) => fsPromises.readdir(p)
}

export interface ReportWriteResult {
  ok: boolean
  skipped: boolean
  writtenDates: string[]
  error: string | null
}

export interface ReportsStatusPayload {
  enabled: boolean
  folderName: string
  lastWrittenAt: string | null
  lastError: string | null
  pending: boolean
}

export interface ReportServiceOptions {
  debounceMs?: number
  backoffMs?: readonly number[]
  timeZone?: string
  now?: () => number
  fs?: ReportFsAdapter
}

const MARKDOWN_DATE_FILENAME_RE = /^(\d{4}-\d{2}-\d{2})\.md$/i

function isEnoent(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: unknown }).code === 'ENOENT'
  )
}

export class ReportService {
  private workspacePath: string | null = null
  private dbContext: DatabaseContext | null = null
  private readonly debounceMs: number
  private readonly backoffMs: readonly number[]
  private readonly timeZone: string
  private readonly now: () => number
  private readonly fsAdapter: ReportFsAdapter

  private debounceTimer: NodeJS.Timeout | null = null
  private readonly pendingDates = new Set<string>()
  private writeChain: Promise<unknown> = Promise.resolve()

  private lastWrittenAt: string | null = null
  private lastError: string | null = null

  constructor(options: ReportServiceOptions = {}) {
    this.debounceMs = options.debounceMs ?? REPORT_DEBOUNCE_MS
    this.backoffMs = options.backoffMs ?? [50, 100, 200]
    this.timeZone = options.timeZone ?? getSystemTimeZone()
    this.now = options.now ?? (() => Date.now())
    this.fsAdapter = options.fs ?? defaultReportFsAdapter
  }

  attachWorkspace(workspacePath: string | null, dbContext: DatabaseContext | null): void {
    this.cancelPending()
    this.workspacePath = workspacePath
    this.dbContext = dbContext
    this.lastError = null
  }

  cancelPending(): void {
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer)
      this.debounceTimer = null
    }
    this.pendingDates.clear()
  }

  getPrefs(): ReportsSettings {
    const ctx = this.dbContext
    if (!ctx || !ctx.db.isOpen) {
      return {
        enabled: DEFAULT_REPORTS_ENABLED,
        folderName: DEFAULT_REPORTS_FOLDER_NAME
      }
    }
    return readReportsSettingsFromDb(ctx.settings)
  }

  setPrefs(patch: Partial<ReportsSettings>): ReportsSettings {
    const ctx = this.requireContext()
    const updated = writeReportsSettingsToDb(ctx.settings, patch)
    return updated
  }

  getStatus(): ReportsStatusPayload {
    const prefs = this.getPrefs()
    return {
      enabled: prefs.enabled,
      folderName: prefs.folderName,
      lastWrittenAt: this.lastWrittenAt,
      lastError: this.lastError,
      pending: this.debounceTimer !== null || this.pendingDates.size > 0
    }
  }

  getReflection(localDate: string): DailyNoteRecord | null {
    const ctx = this.dbContext
    if (!ctx || !ctx.db.isOpen) {
      return null
    }
    return ctx.dailyNotes.get(localDate)
  }

  listDays(): ReportDayListItem[] {
    const ctx = this.dbContext
    if (!ctx || !ctx.db.isOpen) {
      return []
    }
    return listReportDaysFromDb(ctx.db, this.timeZone)
  }

  async getDay(localDate: string): Promise<{
    report: DailyReportData
    fileExists: boolean
    reportsEnabled: boolean
    folderName: string
  }> {
    if (!isValidLocalDateKey(localDate)) {
      throw new Error(`Invalid local date key: "${localDate}"`)
    }
    const ctx = this.requireContext()
    const prefs = readReportsSettingsFromDb(ctx.settings)
    const report = buildDailyReportDataFromDb(ctx.db, localDate, this.timeZone)
    const resolved = prefs.enabled ? await this.resolveReportFilePath(localDate) : { ok: false }
    return {
      report,
      fileExists: resolved.ok,
      reportsEnabled: prefs.enabled,
      folderName: prefs.folderName
    }
  }

  /**
   * Resolves and strictly validates `<workspace>/<folder>/markdown/YYYY-MM-DD.md`.
   * Rejects disabled reports, invalid dates/folders, traversal, symlinks/junctions,
   * paths escaping the workspace, and missing files.
   */
  async resolveReportFilePath(
    localDate: string
  ): Promise<{ ok: true; absPath: string } | { ok: false; error: string }> {
    if (!isValidLocalDateKey(localDate)) {
      return { ok: false, error: `Invalid local date key: "${localDate}"` }
    }
    const ctx = this.dbContext
    const workspacePath = this.workspacePath
    if (!ctx || !ctx.db.isOpen || !workspacePath) {
      return { ok: false, error: 'Workspace is not ready.' }
    }
    const prefs = readReportsSettingsFromDb(ctx.settings)
    if (!prefs.enabled) {
      return { ok: false, error: 'Reports are disabled in Settings.' }
    }
    const rawFolder = ctx.settings.get<unknown>('reports.folderName')
    const folderCheck = validateReportsFolderName(
      rawFolder === undefined || rawFolder === null ? prefs.folderName : rawFolder
    )
    if (!folderCheck.ok) {
      return { ok: false, error: folderCheck.error }
    }
    try {
      const workspaceReal = await this.fsAdapter.realpath(workspacePath)
      const reportsDir = path.join(workspaceReal, folderCheck.folderName)
      const markdownDir = path.join(reportsDir, 'markdown')
      const targetPath = path.join(markdownDir, `${localDate}.md`)

      if (!isPathInsideWorkspace(workspaceReal, reportsDir)) {
        return { ok: false, error: 'Reports folder escapes the workspace directory.' }
      }
      if (!isPathInsideWorkspace(workspaceReal, markdownDir)) {
        return { ok: false, error: 'Reports markdown folder escapes the workspace directory.' }
      }
      if (!isPathInsideWorkspace(workspaceReal, targetPath)) {
        return { ok: false, error: 'Report file path escapes the workspace directory.' }
      }

      const reportsStat = await this.fsAdapter.lstat(reportsDir)
      if (reportsStat.isSymbolicLink() || !reportsStat.isDirectory()) {
        return { ok: false, error: 'Reports folder is invalid or a symlink.' }
      }
      const markdownStat = await this.fsAdapter.lstat(markdownDir)
      if (markdownStat.isSymbolicLink() || !markdownStat.isDirectory()) {
        return { ok: false, error: 'Reports markdown folder is invalid or a symlink.' }
      }
      const markdownReal = await this.fsAdapter.realpath(markdownDir)
      if (!isPathInsideWorkspace(workspaceReal, markdownReal)) {
        return { ok: false, error: 'Resolved reports markdown folder escapes the workspace.' }
      }

      const fileStat = await this.fsAdapter.lstat(targetPath)
      if (fileStat.isSymbolicLink()) {
        return { ok: false, error: 'Refusing to open a symlinked report file.' }
      }
      if (fileStat.isDirectory()) {
        return { ok: false, error: 'Report path is a directory, not a file.' }
      }
      const targetReal = await this.fsAdapter.realpath(targetPath)
      if (!isPathInsideWorkspace(markdownReal, targetReal)) {
        return { ok: false, error: 'Resolved report file escapes the reports markdown folder.' }
      }

      return { ok: true, absPath: targetReal }
    } catch (err) {
      if (isEnoent(err)) {
        return { ok: false, error: 'Report file has not been written yet.' }
      }
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  async setReflection(
    localDate: string,
    text: string
  ): Promise<{ note: DailyNoteRecord; report: ReportWriteResult }> {
    const ctx = this.requireContext()
    const note = ctx.dailyNotes.set(localDate, text, new Date(this.now()).toISOString())
    const report = await this.regenerate(localDate)
    return { note, report }
  }

  scheduleRegenerateDates(dateKeys: readonly string[]): void {
    for (const dateKey of dateKeys) {
      if (isValidLocalDateKey(dateKey)) {
        this.pendingDates.add(dateKey)
      }
    }
    if (this.pendingDates.size === 0) {
      return
    }
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer)
    }
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null
      void this.regenerateAffectedDates()
    }, this.debounceMs)
    this.debounceTimer.unref?.()
  }

  scheduleRegenerateForSession(sessionId: number, extraDates: readonly string[] = []): void {
    const ctx = this.dbContext
    if (!ctx || !ctx.db.isOpen) {
      return
    }
    try {
      const dates = getLocalDatesForSession(ctx.db, sessionId, this.timeZone)
      this.scheduleRegenerateDates([...dates, ...extraDates])
    } catch {
      this.scheduleRegenerateDates([toLocalDateKey(this.now(), this.timeZone), ...extraDates])
    }
  }

  async regenerateTodayOnStartup(): Promise<ReportWriteResult> {
    const todayKey = toLocalDateKey(this.now(), this.timeZone)
    return this.regenerate(todayKey)
  }

  async regenerate(dateKey: string): Promise<ReportWriteResult> {
    if (!isValidLocalDateKey(dateKey)) {
      const error = `Invalid local date key: "${dateKey}"`
      this.lastError = error
      return { ok: false, skipped: false, writtenDates: [], error }
    }
    return this.enqueueWrite([dateKey], false)
  }

  async regenerateAffectedDates(dateKeys?: readonly string[]): Promise<ReportWriteResult> {
    const targets = new Set<string>()
    for (const pending of this.pendingDates) {
      targets.add(pending)
    }
    this.pendingDates.clear()
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer)
      this.debounceTimer = null
    }
    if (dateKeys) {
      for (const d of dateKeys) {
        if (isValidLocalDateKey(d)) {
          targets.add(d)
        }
      }
    }
    if (targets.size === 0) {
      return { ok: true, skipped: true, writtenDates: [], error: null }
    }
    return this.enqueueWrite(Array.from(targets).sort(), false)
  }

  async rebuildAll(): Promise<ReportWriteResult> {
    this.cancelPending()
    return this.enqueueWrite([], true)
  }

  private requireContext(): DatabaseContext {
    if (!this.dbContext || !this.dbContext.db.isOpen) {
      throw new Error('Workspace database is not initialized. Select a workspace first.')
    }
    return this.dbContext
  }

  private enqueueWrite(
    dateKeys: readonly string[],
    rebuildAll: boolean
  ): Promise<ReportWriteResult> {
    const run = (): Promise<ReportWriteResult> => this.executeWrite(dateKeys, rebuildAll)
    const next = this.writeChain.then(run, run)
    this.writeChain = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }

  private async executeWrite(
    dateKeys: readonly string[],
    rebuildAll: boolean
  ): Promise<ReportWriteResult> {
    const ctx = this.dbContext
    const workspacePath = this.workspacePath
    if (!ctx || !ctx.db.isOpen || !workspacePath) {
      return { ok: true, skipped: true, writtenDates: [], error: null }
    }

    const prefs = readReportsSettingsFromDb(ctx.settings)
    if (!prefs.enabled) {
      return { ok: true, skipped: true, writtenDates: [], error: null }
    }

    const folderCheck = validateReportsFolderName(prefs.folderName)
    if (!folderCheck.ok) {
      this.lastError = folderCheck.error
      return { ok: false, skipped: false, writtenDates: [], error: folderCheck.error }
    }

    try {
      const workspaceReal = await this.fsAdapter.realpath(workspacePath)
      const reportsDir = path.join(workspaceReal, folderCheck.folderName)
      const markdownDir = path.join(reportsDir, 'markdown')

      if (!isPathInsideWorkspace(workspaceReal, reportsDir)) {
        throw new Error('Reports folder escapes the workspace directory.')
      }
      if (!isPathInsideWorkspace(workspaceReal, markdownDir)) {
        throw new Error('Reports markdown folder escapes the workspace directory.')
      }

      await this.ensureSafeDirectory(workspaceReal, reportsDir)
      await this.ensureSafeDirectory(workspaceReal, markdownDir)

      const dbDates = collectAllReportDates(ctx.db, this.timeZone)
      const existingFileDates = await this.listExistingReportDates(markdownDir)

      const targets = rebuildAll
        ? Array.from(new Set([...dbDates, ...existingFileDates, ...dateKeys])).sort()
        : Array.from(new Set(dateKeys)).sort()

      const writtenDates: string[] = []
      for (const dateKey of targets) {
        const data = buildDailyReportDataFromDb(ctx.db, dateKey, this.timeZone)
        const markdown = renderDailyReportMarkdown(data)
        const targetPath = path.join(markdownDir, `${dateKey}.md`)
        if (!isPathInsideWorkspace(workspaceReal, targetPath)) {
          throw new Error(`Report path for "${dateKey}" escapes the workspace directory.`)
        }
        await this.atomicWriteFile(targetPath, markdown)
        writtenDates.push(dateKey)
      }

      const indexDateSet = new Set<string>([...dbDates, ...existingFileDates, ...writtenDates])
      const indexEntries = buildReportsIndexEntriesFromDb(
        ctx.db,
        Array.from(indexDateSet),
        this.timeZone
      )
      const indexMarkdown = renderReportsIndexMarkdown(indexEntries)
      const indexPath = path.join(reportsDir, 'index.md')
      if (!isPathInsideWorkspace(workspaceReal, indexPath)) {
        throw new Error('Reports index path escapes the workspace directory.')
      }
      await this.atomicWriteFile(indexPath, indexMarkdown)

      this.lastWrittenAt = new Date(this.now()).toISOString()
      this.lastError = null
      return { ok: true, skipped: false, writtenDates, error: null }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      this.lastError = message
      return { ok: false, skipped: false, writtenDates: [], error: message }
    }
  }

  private async ensureSafeDirectory(workspaceReal: string, dirPath: string): Promise<void> {
    if (!isPathInsideWorkspace(workspaceReal, dirPath)) {
      throw new Error(`Directory "${dirPath}" is outside the workspace.`)
    }
    try {
      const stats = await this.fsAdapter.lstat(dirPath)
      if (stats.isSymbolicLink()) {
        throw new Error(`Refusing to write reports through symlink/junction: "${dirPath}".`)
      }
      if (!stats.isDirectory()) {
        throw new Error(`Reports path exists and is not a directory: "${dirPath}".`)
      }
    } catch (err) {
      if (!isEnoent(err)) {
        throw err
      }
      await this.fsAdapter.mkdir(dirPath, { recursive: true })
    }

    const resolvedDir = await this.fsAdapter.realpath(dirPath)
    if (!isPathInsideWorkspace(workspaceReal, resolvedDir)) {
      throw new Error(`Resolved reports directory "${resolvedDir}" escapes the workspace.`)
    }
  }

  private async listExistingReportDates(markdownDir: string): Promise<string[]> {
    try {
      const entries = await this.fsAdapter.readdir(markdownDir)
      const dates: string[] = []
      for (const name of entries) {
        const match = MARKDOWN_DATE_FILENAME_RE.exec(name)
        if (match && isValidLocalDateKey(match[1])) {
          dates.push(match[1])
        }
      }
      return dates
    } catch {
      return []
    }
  }

  private async atomicWriteFile(targetPath: string, content: string): Promise<void> {
    try {
      const existing = await this.fsAdapter.lstat(targetPath)
      if (existing.isSymbolicLink()) {
        throw new Error(`Refusing to overwrite symlink: "${targetPath}".`)
      }
      if (existing.isDirectory()) {
        throw new Error(`Refusing to overwrite directory: "${targetPath}".`)
      }
    } catch (err) {
      if (!isEnoent(err)) {
        throw err
      }
    }

    const dir = path.dirname(targetPath)
    const base = path.basename(targetPath)
    const tempPath = path.join(dir, `.tmp-${process.pid}-${Date.now()}-${randomUUID()}-${base}`)
    let renamed = false

    try {
      const handle = await this.fsAdapter.open(tempPath, 'w')
      try {
        await handle.writeFile(content, 'utf8')
        await handle.sync()
      } finally {
        await handle.close()
      }

      await withLockedFileRetry(() => this.fsAdapter.rename(tempPath, targetPath), this.backoffMs)
      renamed = true
    } finally {
      if (!renamed) {
        try {
          await this.fsAdapter.unlink(tempPath)
        } catch {
          // Best-effort cleanup if temp file was never created or already removed.
        }
      }
    }
  }
}
