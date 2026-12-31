import { existsSync, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import {
  buildExportPayload,
  BUILTIN_MIGRATIONS,
  clearApiCache,
  createManualBackup,
  EXPORT_FORMAT_VERSION,
  getApiCacheStats,
  getManualBackupsDir,
  initializeWorkspaceDatabase,
  listManualBackups,
  listSnapshots,
  restoreDatabaseFromFile,
  runFullIntegrityCheck,
  validateRestoreCandidateFile
} from '../src/database'
import { deleteAllAppDataInUserData } from '../src/main/appDataReset'
import {
  CURRENT_LOG_FILENAME,
  LOG_RETENTION_DAYS,
  pruneOldDiagnosticLogs
} from '../src/main/logPruning'
import { getSettingsFilePath, writeGlobalCfHandle } from '../src/main/settings'
import { getMaxSupportedSchemaVersion, StorageService } from '../src/main/storageService'
import { WorkspaceDbManager } from '../src/main/workspaceDbManager'

const tempDirs: string[] = []
const managers: WorkspaceDbManager[] = []

async function createTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (managers.length > 0) {
    managers.pop()?.close()
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
    }
  }
})

describe('Storage and data', () => {
  it('creates a valid manual backup outside workspace-dbs with matching counts and lists it', async () => {
    const root = await createTempDir('cf-s53-backup-')
    const userData = path.join(root, 'userData')
    const ws = path.join(root, 'ws')
    await mkdir(ws, { recursive: true })

    const manager = new WorkspaceDbManager(userData)
    managers.push(manager)
    const { dbContext } = await manager.activateWorkspace(ws)
    const workspaceId = manager.getWorkspaceId()!

    const p = dbContext.problems.upsertByKey({
      key: '4:A',
      contestId: 4,
      idx: 'A',
      name: 'Watermelon',
      groupRating: 800,
      status: 'solved'
    })
    dbContext.sessions.startSession({
      problemIds: [p.id]
    })

    const backup = await createManualBackup(dbContext.db, userData, workspaceId)
    expect(existsSync(backup.filePath)).toBe(true)
    expect(backup.filePath.startsWith(getManualBackupsDir(userData, workspaceId))).toBe(true)
    expect(backup.filePath).not.toContain('workspace-dbs')
    expect(backup.problemCount).toBe(1)
    expect(backup.sessionCount).toBe(1)
    expect(backup.schemaVersion).toBe(getMaxSupportedSchemaVersion())

    // Verify backup opens as a healthy SQLite DB with identical counts.
    const ro = new DatabaseSync(backup.filePath, { readOnly: true })
    try {
      const check = runFullIntegrityCheck(ro)
      expect(check.ok).toBe(true)
      const countRow = ro.prepare('SELECT COUNT(*) AS count FROM problems;').get() as {
        count: number
      }
      expect(countRow.count).toBe(1)
    } finally {
      ro.close()
    }

    const listed = listManualBackups(userData, workspaceId)
    expect(listed).toHaveLength(1)
    expect(listed[0].id).toBe(backup.id)
    expect(listed[0].problemCount).toBe(1)
    expect(listed[0].sessionCount).toBe(1)
  })

  it('validates and restores backups: safety snapshot first, refuses mismatch/newer/corrupt, leaves DB untouched on failure', async () => {
    const root = await createTempDir('cf-s53-restore-')
    const userData = path.join(root, 'userData')
    const wsA = path.join(root, 'wsA')
    const wsB = path.join(root, 'wsB')
    await mkdir(wsA, { recursive: true })
    await mkdir(wsB, { recursive: true })

    const manager = new WorkspaceDbManager(userData)
    managers.push(manager)
    const activeA = await manager.activateWorkspace(wsA)
    const wsAId = manager.getWorkspaceId()!
    const dbAPath = activeA.dbContext.dbPath

    activeA.dbContext.problems.upsertByKey({
      key: '1:A',
      contestId: 1,
      idx: 'A',
      name: 'Theatre Square',
      groupRating: 1000,
      status: 'solved'
    })

    const goodBackup = await createManualBackup(activeA.dbContext.db, userData, wsAId)

    // 1. Corrupt file refused
    const corruptPath = path.join(root, 'corrupt.db')
    await writeFile(corruptPath, 'not a sqlite database', 'utf8')
    const corruptVal = validateRestoreCandidateFile(corruptPath, {
      expectedWorkspaceId: wsAId,
      maxSchemaVersion: getMaxSupportedSchemaVersion()
    })
    expect(corruptVal.ok).toBe(false)
    await expect(
      restoreDatabaseFromFile({
        userDataDir: userData,
        workspaceId: wsAId,
        sourceFilePath: corruptPath,
        targetDbPath: dbAPath,
        maxSchemaVersion: getMaxSupportedSchemaVersion(),
        currentDb: activeA.dbContext.db
      })
    ).rejects.toThrow()
    // Current DB still open and intact!
    expect(activeA.dbContext.problems.getLibrary({}).counts.all).toBe(1)

    // 2. Workspace ID mismatch refused
    const dbBCtx = await initializeWorkspaceDatabase(userData, wsB, { workspaceId: 'ws-b-other' })
    const wsBBackup = await createManualBackup(dbBCtx.db, userData, 'ws-b-other')
    dbBCtx.close()
    const mismatchVal = validateRestoreCandidateFile(wsBBackup.filePath, {
      expectedWorkspaceId: wsAId,
      maxSchemaVersion: getMaxSupportedSchemaVersion()
    })
    expect(mismatchVal.ok).toBe(false)
    expect(mismatchVal.error).toMatch(/different workspace/i)
    await expect(
      manager.restoreFromFile(wsBBackup.filePath, getMaxSupportedSchemaVersion())
    ).rejects.toThrow(/different workspace/i)
    expect(manager.requireDbContext().problems.getLibrary({}).counts.all).toBe(1)

    // 3. Newer schema version refused
    const newerBackupPath = path.join(root, 'newer.db')
    await writeFile(newerBackupPath, readFileSync(goodBackup.filePath))
    const newerDb = new DatabaseSync(newerBackupPath)
    newerDb
      .prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?);')
      .run(999, 'future', new Date().toISOString())
    newerDb.close()
    const newerVal = validateRestoreCandidateFile(newerBackupPath, {
      expectedWorkspaceId: wsAId,
      maxSchemaVersion: getMaxSupportedSchemaVersion()
    })
    expect(newerVal.ok).toBe(false)
    expect(newerVal.error).toMatch(/newer than this app supports/i)
    await expect(
      manager.restoreFromFile(newerBackupPath, getMaxSupportedSchemaVersion())
    ).rejects.toThrow(/newer than this app supports/i)
    expect(manager.requireDbContext().problems.getLibrary({}).counts.all).toBe(1)

    // 4. Mutate current DB (delete problem) then restore good backup -> safety snapshot created first, problem restored.
    manager.requireDbContext().db.exec('DELETE FROM problems;')
    expect(manager.requireDbContext().problems.getLibrary({}).counts.all).toBe(0)

    const restored = await manager.restoreFromFile(
      goodBackup.filePath,
      getMaxSupportedSchemaVersion()
    )
    expect(restored.safetySnapshot).not.toBeNull()
    expect(restored.safetySnapshot?.problemCount).toBe(0)
    expect(manager.requireDbContext().problems.getLibrary({}).counts.all).toBe(1)

    const snaps = listSnapshots(userData, wsAId)
    expect(snaps.some((s) => s.id === restored.safetySnapshot?.id)).toBe(true)
  })

  it('runs integrity_check and foreign_key_check on healthy and deliberately corrupted temp DB', async () => {
    const root = await createTempDir('cf-s53-integrity-')
    const userData = path.join(root, 'userData')
    const ws = path.join(root, 'ws')
    await mkdir(ws, { recursive: true })

    const dbCtx = await initializeWorkspaceDatabase(userData, ws, { workspaceId: 'ws-int' })
    const healthy = runFullIntegrityCheck(dbCtx.db)
    expect(healthy.ok).toBe(true)
    expect(healthy.integrityOk).toBe(true)
    expect(healthy.foreignKeyIssues).toEqual([])
    dbCtx.close()

    // Create a temp DB with a deliberate foreign key violation.
    const fkDbPath = path.join(root, 'fk-broken.db')
    const fkDb = new DatabaseSync(fkDbPath)
    fkDb.exec('PRAGMA foreign_keys = OFF;')
    fkDb.exec('CREATE TABLE parent (id INTEGER PRIMARY KEY);')
    fkDb.exec(
      'CREATE TABLE child (id INTEGER PRIMARY KEY, parent_id INTEGER NOT NULL REFERENCES parent(id));'
    )
    fkDb.exec('INSERT INTO child (id, parent_id) VALUES (1, 999);')
    const brokenFk = runFullIntegrityCheck(fkDb)
    expect(brokenFk.ok).toBe(false)
    expect(brokenFk.foreignKeyIssues.length).toBeGreaterThan(0)
    expect(brokenFk.summary).toMatch(/restore|backup/i)
    fkDb.close()
  })

  it('clears API cache while keeping problems, sessions, notes; optional checkbox clears submissions and rating history', async () => {
    const root = await createTempDir('cf-s53-cache-')
    const userData = path.join(root, 'userData')
    const ws = path.join(root, 'ws')
    await mkdir(ws, { recursive: true })

    const dbCtx = await initializeWorkspaceDatabase(userData, ws, { workspaceId: 'ws-cache' })
    try {
      const p = dbCtx.problems.upsertByKey({
        key: '4:A',
        contestId: 4,
        idx: 'A',
        name: 'Watermelon',
        groupRating: 800,
        status: 'solved',
        notes: 'Easy even check'
      })
      dbCtx.sessions.startSession({ problemIds: [p.id] })
      dbCtx.dailyNotes.set('2026-12-28', 'Good session', '2026-12-28T10:00:00.000Z')
      dbCtx.db
        .prepare(
          `INSERT INTO catalogue (contest_id, problem_index, name, rating, tags)
           VALUES (4, 'A', 'Watermelon', 800, '["brute force","math"]');`
        )
        .run()
      dbCtx.db
        .prepare(
          `INSERT INTO catalogue_meta (id, fetched_at, count)
           VALUES (1, '2026-12-28T08:00:00.000Z', 1);`
        )
        .run()
      dbCtx.db
        .prepare(
          `INSERT INTO submissions (submission_id, contest_id, problem_index, verdict, creation_time, language)
           VALUES (101, 4, 'A', 'OK', 1735374600, 'Python 3');`
        )
        .run()
      dbCtx.db
        .prepare(
          `INSERT INTO rating_history (contest_id, contest_name, rank, old_rating, new_rating, rating_update_time)
           VALUES (1, 'Round 1', 100, 1400, 1450, 1700000000);`
        )
        .run()

      // Variant 1: catalogue only
      const res1 = clearApiCache(dbCtx.db, { clearSubmissions: false })
      expect(res1.catalogueRowsRemoved).toBe(1)
      expect(res1.submissionsRemoved).toBe(0)
      const statsAfter1 = getApiCacheStats(dbCtx.db)
      expect(statsAfter1.catalogueRowCount).toBe(0)
      expect(statsAfter1.approxBytes).toBe(0)
      expect(statsAfter1.submissionRowCount).toBe(1)
      expect(statsAfter1.ratingHistoryRowCount).toBe(1)
      expect(dbCtx.problems.getLibrary({}).counts.all).toBe(1)
      expect(dbCtx.dailyNotes.get('2026-12-28')?.reflection).toBe('Good session')

      // Variant 2: also clear submissions & rating history
      const res2 = clearApiCache(dbCtx.db, { clearSubmissions: true })
      expect(res2.submissionsRemoved).toBe(1)
      expect(res2.ratingHistoryRemoved).toBe(1)
      const statsAfter2 = getApiCacheStats(dbCtx.db)
      expect(statsAfter2.submissionRowCount).toBe(0)
      expect(statsAfter2.ratingHistoryRowCount).toBe(0)
      // User practice data is still intact!
      expect(dbCtx.problems.getLibrary({}).counts.all).toBe(1)
      expect(dbCtx.dailyNotes.get('2026-12-28')?.reflection).toBe('Good session')
      const sCount = dbCtx.db.prepare('SELECT COUNT(*) AS count FROM practice_sessions;').get() as {
        count: number
      }
      expect(sCount.count).toBe(1)
    } finally {
      dbCtx.close()
    }
  })

  it('exports versioned JSON with required tables and excludes solution code, API payloads, and secrets', async () => {
    const root = await createTempDir('cf-s53-export-')
    const userData = path.join(root, 'userData')
    const ws = path.join(root, 'ws')
    await mkdir(ws, { recursive: true })

    const manager = new WorkspaceDbManager(userData)
    managers.push(manager)
    const { dbContext } = await manager.activateWorkspace(ws)

    const p = dbContext.problems.upsertByKey({
      key: '4:A',
      contestId: 4,
      idx: 'A',
      name: 'Watermelon',
      groupRating: 800,
      status: 'solved',
      notes: 'Note text'
    })
    dbContext.statusHistory.append({
      problemId: p.id,
      fromStatus: 'unreviewed',
      toStatus: 'solved',
      reason: 'user'
    })
    dbContext.sessions.startSession({ problemIds: [p.id] })
    dbContext.dailyNotes.set('2026-12-28', 'Daily reflection', '2026-12-28T11:00:00.000Z')
    dbContext.db
      .prepare(
        `INSERT INTO submissions (submission_id, contest_id, problem_index, verdict, creation_time, language)
         VALUES (202, 4, 'A', 'OK', 1735380300, 'Python 3');`
      )
      .run()

    const withoutSubs = buildExportPayload(dbContext.db, {
      includeSubmissions: false,
      appVersion: '0.1.0',
      workspaceId: manager.getWorkspaceId()
    })
    expect(withoutSubs.formatVersion).toBe(EXPORT_FORMAT_VERSION)
    expect(withoutSubs.problems).toHaveLength(1)
    expect(withoutSubs.statusHistory).toHaveLength(1)
    expect(withoutSubs.sessions).toHaveLength(1)
    expect(withoutSubs.sessionProblems).toHaveLength(1)
    expect(withoutSubs.dailyNotes).toHaveLength(1)
    expect(withoutSubs.submissions).toBeUndefined()

    const service = new StorageService(manager)
    const outPath = path.join(root, 'export.json')
    const exported = await service.exportData({
      destinationPath: outPath,
      includeSubmissions: true
    })
    expect(exported.problemCount).toBe(1)
    const parsed = JSON.parse(readFileSync(outPath, 'utf8')) as Record<string, unknown>
    expect(parsed.formatVersion).toBe(EXPORT_FORMAT_VERSION)
    expect(Array.isArray(parsed.submissions)).toBe(true)
    expect(parsed).not.toHaveProperty('settings')
    expect(parsed).not.toHaveProperty('catalogue')
    expect(parsed).not.toHaveProperty('solutionCode')
    expect(parsed).not.toHaveProperty('rawPayload')
  })

  it('prunes diagnostic logs older than 14 days and never deletes the current log', async () => {
    const root = await createTempDir('cf-s53-logs-')
    const userData = path.join(root, 'userData')
    const logsDir = path.join(userData, 'logs')
    await mkdir(logsDir, { recursive: true })

    const nowMs = Date.parse('2026-12-28T12:00:00.000Z')
    const oldTime = new Date(nowMs - (LOG_RETENTION_DAYS + 2) * 24 * 60 * 60 * 1000)
    const recentTime = new Date(nowMs - 2 * 24 * 60 * 60 * 1000)

    const currentLog = path.join(logsDir, CURRENT_LOG_FILENAME)
    const oldLog = path.join(logsDir, 'companion-old.log')
    const recentLog = path.join(logsDir, 'companion-recent.log')

    await writeFile(currentLog, 'current log content', 'utf8')
    await writeFile(oldLog, 'old log content 12345', 'utf8')
    await writeFile(recentLog, 'recent log content', 'utf8')

    // Even if companion.log looks old, it must NEVER be deleted.
    await utimes(currentLog, oldTime, oldTime)
    await utimes(oldLog, oldTime, oldTime)
    await utimes(recentLog, recentTime, recentTime)

    const result = await pruneOldDiagnosticLogs(userData, { nowMs })
    expect(result.removedCount).toBe(1)
    expect(result.removedBytes).toBe(Buffer.byteLength('old log content 12345', 'utf8'))
    expect(result.errors).toEqual([])
    expect(existsSync(currentLog)).toBe(true)
    expect(existsSync(recentLog)).toBe(true)
    expect(existsSync(oldLog)).toBe(false)
  })

  it('delete-all removes only paths inside temp userData and leaves workspace untouched including junction pointing outside', async () => {
    const root = await createTempDir('cf-s53-deleteall-')
    const userData = path.join(root, 'userData')
    const ws = path.join(root, 'workspace')
    const outsideDir = path.join(root, 'outside-target')
    await mkdir(ws, { recursive: true })
    await mkdir(path.join(ws, 'r_800'), { recursive: true })
    await mkdir(outsideDir, { recursive: true })

    const solutionFile = path.join(ws, 'r_800', '4A.py')
    const solutionBytes = 'print("YES")\n'
    await writeFile(solutionFile, solutionBytes, 'utf8')
    const outsideSentinel = path.join(outsideDir, 'keep-me.txt')
    await writeFile(outsideSentinel, 'must survive', 'utf8')

    const manager = new WorkspaceDbManager(userData)
    const { dbContext } = await manager.activateWorkspace(ws)
    await writeGlobalCfHandle(userData, 'tourist')
    await createManualBackup(dbContext.db, userData, manager.getWorkspaceId()!)
    await manager.closeAsync()

    // Add a junction inside userData/logs pointing to outsideDir.
    const logsDir = path.join(userData, 'logs')
    await mkdir(logsDir, { recursive: true })
    const junctionPath = path.join(logsDir, 'escape-junction')
    let junctionCreated = false
    try {
      await symlink(outsideDir, junctionPath, 'junction')
      junctionCreated = true
    } catch {
      // Restricted environments may deny junction creation; test still verifies userData isolation.
    }

    const res = await deleteAllAppDataInUserData(userData, { workspacePath: ws })
    expect(res.errors).toEqual([])
    expect(existsSync(getSettingsFilePath(userData))).toBe(false)
    expect(existsSync(path.join(userData, 'workspace-dbs'))).toBe(false)
    expect(existsSync(path.join(userData, 'backups'))).toBe(false)

    // Workspace file must be byte-for-byte unchanged.
    expect(readFileSync(solutionFile, 'utf8')).toBe(solutionBytes)
    // Outside junction target must be untouched.
    expect(readFileSync(outsideSentinel, 'utf8')).toBe('must survive')
    if (junctionCreated) {
      expect(res.skippedLinks.length).toBeGreaterThanOrEqual(1)
    }
  })

  it('matches BUILTIN_MIGRATIONS max version', () => {
    const expected = Math.max(...BUILTIN_MIGRATIONS.map((m) => m.version))
    expect(getMaxSupportedSchemaVersion()).toBe(expected)
  })
})
