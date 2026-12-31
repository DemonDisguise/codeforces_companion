import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createDocumentsBackup,
  createManualBackup,
  DOCUMENTS_BACKUP_FOLDER_NAME,
  formatDocumentsBackupFilename,
  getDocumentsBackupsDir,
  initializeWorkspaceDatabase,
  isWorkspaceDbFresh,
  listAllUserBackups,
  listSnapshots,
  MAX_LISTED_BACKUPS,
  runFullIntegrityCheck
} from '../src/database'
import { decidePostDeleteAction } from '../src/main/devRestart'
import { getSettingsFilePath, readSettingsSafe } from '../src/main/settings'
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

describe('storage restore and reset behavior', () => {
  it('decidePostDeleteAction returns quit-with-message in dev and relaunch when packaged', () => {
    const devNoBackup = decidePostDeleteAction({ isPackaged: false, backupPath: null })
    expect(devNoBackup.action).toBe('quit-with-message')
    expect(devNoBackup.message).toBe('App data deleted. Start the app again to set it up.')

    const devWithBackup = decidePostDeleteAction({
      isPackaged: false,
      backupPath: 'C:\\Docs\\Codeforces Companion Backups\\backup.db'
    })
    expect(devWithBackup.action).toBe('quit-with-message')
    expect(devWithBackup.message).toContain('C:\\Docs\\Codeforces Companion Backups\\backup.db')
    expect(devWithBackup.message).toContain('Restore from file')

    const packaged = decidePostDeleteAction({
      isPackaged: true,
      backupPath: 'C:\\Docs\\Codeforces Companion Backups\\backup.db'
    })
    expect(packaged.action).toBe('relaunch')
    expect(packaged.message).toContain('C:\\Docs\\Codeforces Companion Backups\\backup.db')
  })

  it('creates a valid Documents backup with expected filename, no .partial left behind, and fails cleanly when folder is missing', async () => {
    const root = await createTempDir('cf-s53f-docs-')
    const userData = path.join(root, 'userData')
    const docsDir = path.join(root, 'Documents')
    const ws = path.join(root, 'my_codeforces')
    await mkdir(docsDir, { recursive: true })
    await mkdir(ws, { recursive: true })

    const manager = new WorkspaceDbManager(userData)
    managers.push(manager)
    const { dbContext } = await manager.activateWorkspace(ws)
    dbContext.problems.upsertByKey({
      key: '4:A',
      contestId: 4,
      idx: 'A',
      name: 'Watermelon',
      groupRating: 800,
      status: 'solved'
    })

    const fixedDate = new Date(2026, 11, 28, 14, 5)
    const expectedName = formatDocumentsBackupFilename('my_codeforces', fixedDate)
    expect(expectedName).toBe('Companion backup my_codeforces 2026-12-28 14-05.db')

    const saved = await createDocumentsBackup(dbContext.db, docsDir, 'my_codeforces', fixedDate)
    expect(saved.location).toBe('documents')
    expect(saved.filePath).toBe(path.join(docsDir, DOCUMENTS_BACKUP_FOLDER_NAME, expectedName))
    expect(existsSync(saved.filePath)).toBe(true)
    expect(saved.problemCount).toBe(1)

    // No .partial file left behind.
    const filesInDocs = readdirSync(getDocumentsBackupsDir(docsDir))
    expect(filesInDocs.some((f) => f.includes('.partial'))).toBe(false)

    // Verify integrity of created backup.
    const ro = new DatabaseSync(saved.filePath, { readOnly: true })
    try {
      expect(runFullIntegrityCheck(ro).ok).toBe(true)
    } finally {
      ro.close()
    }

    // Missing/unwritable Documents folder fails cleanly with NO fallback to app data.
    const missingDocs = path.join(root, 'does-not-exist-docs')
    await expect(
      createDocumentsBackup(dbContext.db, missingDocs, 'my_codeforces', fixedDate)
    ).rejects.toThrow(/Documents folder is missing/i)
    expect(existsSync(path.join(userData, 'backups'))).toBe(false)
  })

  it('lists Documents backups and legacy app-data backups, tags legacy ones, and caps at 30', async () => {
    const root = await createTempDir('cf-s53f-list-')
    const userData = path.join(root, 'userData')
    const docsDir = path.join(root, 'Documents')
    const ws = path.join(root, 'ws')
    await mkdir(docsDir, { recursive: true })
    await mkdir(ws, { recursive: true })

    const manager = new WorkspaceDbManager(userData)
    managers.push(manager)
    const { dbContext } = await manager.activateWorkspace(ws)
    const workspaceId = manager.getWorkspaceId()!

    const legacy = await createManualBackup(dbContext.db, userData, workspaceId)
    expect(legacy.location).toBe('app-data')

    // Create 32 backups in Documents with distinct timestamps.
    for (let i = 0; i < 32; i += 1) {
      const dt = new Date(2026, 11, 1 + Math.floor(i / 24), i % 24, 0)
      await createDocumentsBackup(dbContext.db, docsDir, 'ws', dt)
    }

    const listed = listAllUserBackups(docsDir, userData, workspaceId)
    expect(listed.length).toBe(MAX_LISTED_BACKUPS)
    expect(listed.every((b) => b.location === 'documents' || b.location === 'app-data')).toBe(true)

    const withHigherCap = listAllUserBackups(docsDir, userData, workspaceId, 100)
    expect(withHigherCap.some((b) => b.location === 'app-data' && b.id === legacy.id)).toBe(true)
    expect(withHigherCap.some((b) => b.location === 'documents')).toBe(true)
  })

  it('delete-all with checkbox ticked backs up to Documents first and aborts untouched if backup fails', async () => {
    const root = await createTempDir('cf-s53f-del-abort-')
    const userData = path.join(root, 'userData')
    const missingDocs = path.join(root, 'missing-docs')
    const ws = path.join(root, 'ws')
    await mkdir(ws, { recursive: true })

    const manager = new WorkspaceDbManager(userData)
    managers.push(manager)
    await manager.activateWorkspace(ws)
    const service = new StorageService(manager, { getDocumentsDir: () => missingDocs })

    const failed = await service.deleteAllAppData({ saveBackupFirst: true })
    expect(failed.backupError).toMatch(/Documents folder is missing/i)
    expect(failed.removedPaths).toEqual([])
    // Settings and DB must remain untouched!
    expect(existsSync(getSettingsFilePath(userData))).toBe(true)
    expect(manager.getDbContext()?.db.isOpen).toBe(true)
  })

  it('delete-all with backup ticked saves to Documents, never touches Documents or workspace (including junction), and unticked skips backup', async () => {
    const root = await createTempDir('cf-s53f-del-ok-')
    const userData = path.join(root, 'userData')
    const docsDir = path.join(root, 'Documents')
    const ws = path.join(root, 'workspace')
    const outsideDir = path.join(root, 'outside')
    await mkdir(docsDir, { recursive: true })
    await mkdir(path.join(ws, 'r_800'), { recursive: true })
    await mkdir(outsideDir, { recursive: true })

    const solutionPath = path.join(ws, 'r_800', '4A.py')
    const solutionContent = 'print("YES")\n'
    await writeFile(solutionPath, solutionContent, 'utf8')
    const outsideFile = path.join(outsideDir, 'keep.txt')
    await writeFile(outsideFile, 'safe', 'utf8')

    // Junction inside userData/logs pointing outside.
    const logsDir = path.join(userData, 'logs')
    await mkdir(logsDir, { recursive: true })
    try {
      await symlink(outsideDir, path.join(logsDir, 'junc'), 'junction')
    } catch {
      // Ignore if sandbox denies junction creation.
    }

    const manager = new WorkspaceDbManager(userData)
    const { dbContext } = await manager.activateWorkspace(ws)
    dbContext.problems.upsertByKey({
      key: '4:A',
      contestId: 4,
      idx: 'A',
      name: 'Watermelon',
      groupRating: 800,
      status: 'solved'
    })
    const service = new StorageService(manager, { getDocumentsDir: () => docsDir })

    const resWithBackup = await service.deleteAllAppData({ saveBackupFirst: true })
    expect(resWithBackup.backupError).toBeNull()
    expect(resWithBackup.backupPath).not.toBeNull()
    expect(existsSync(resWithBackup.backupPath!)).toBe(true)
    expect(existsSync(getSettingsFilePath(userData))).toBe(false)
    expect(readFileSync(solutionPath, 'utf8')).toBe(solutionContent)
    expect(readFileSync(outsideFile, 'utf8')).toBe('safe')

    // Unticked variant deletes without creating another backup.
    const docsCountBefore = readdirSync(getDocumentsBackupsDir(docsDir)).length
    await manager.activateWorkspace(ws)
    const resNoBackup = await service.deleteAllAppData({ saveBackupFirst: false })
    expect(resNoBackup.backupPath).toBeNull()
    expect(resNoBackup.backupError).toBeNull()
    expect(readdirSync(getDocumentsBackupsDir(docsDir)).length).toBe(docsCountBefore)
    expect(readFileSync(solutionPath, 'utf8')).toBe(solutionContent)
  })

  it('restore with a different workspace_id succeeds ONLY when fresh + same canonical path + healthy + compatible schema, and updates registry atomically', async () => {
    const root = await createTempDir('cf-s53f-adopt-')
    const userData = path.join(root, 'userData')
    const docsDir = path.join(root, 'Documents')
    const ws = path.join(root, 'ws')
    const otherWs = path.join(root, 'other-ws')
    await mkdir(docsDir, { recursive: true })
    await mkdir(ws, { recursive: true })
    await mkdir(otherWs, { recursive: true })

    // 1. Create a backup from workspace id "old-id" at path `ws`.
    const oldDb = await initializeWorkspaceDatabase(userData, ws, {
      workspaceId: 'old-id',
      dbFile: 'old-id.db'
    })
    const pOld = oldDb.problems.upsertByKey({
      key: '1:A',
      contestId: 1,
      idx: 'A',
      name: 'Theatre Square',
      groupRating: 1000,
      status: 'solved'
    })
    oldDb.sessions.startSession({ problemIds: [pOld.id] })
    const oldBackup = await createDocumentsBackup(oldDb.db, docsDir, 'ws')
    oldDb.close()

    // 2. Open a backup from a DIFFERENT path (`otherWs`) with a different id -> must be refused.
    const otherDb = await initializeWorkspaceDatabase(userData, otherWs, {
      workspaceId: 'other-id',
      dbFile: 'other-id.db'
    })
    const otherBackup = await createDocumentsBackup(otherDb.db, docsDir, 'other-ws')
    otherDb.close()

    // Remove old DB files so a brand-new fresh DB with a new UUID is created for `ws`.
    await rm(path.join(userData, 'workspace-dbs'), { recursive: true, force: true })

    const manager = new WorkspaceDbManager(userData)
    managers.push(manager)
    const fresh = await manager.activateWorkspace(ws)
    const newId = manager.getWorkspaceId()!
    expect(newId).not.toBe('old-id')
    expect(isWorkspaceDbFresh(fresh.dbContext.db)).toBe(true)

    const service = new StorageService(manager, { getDocumentsDir: () => docsDir })

    // Different canonical path must be refused even when open DB is fresh.
    const wrongPathVal = service.validateRestoreTarget({ filePath: otherBackup.filePath })
    expect(wrongPathVal.ok).toBe(false)
    expect(wrongPathVal.error).toMatch(/different workspace/i)

    // Corrupt backup must be refused.
    const corruptPath = path.join(root, 'bad.db')
    await writeFile(corruptPath, 'garbage', 'utf8')
    expect(service.validateRestoreTarget({ filePath: corruptPath }).ok).toBe(false)

    // Newer schema must be refused.
    const newerPath = path.join(root, 'newer.db')
    await writeFile(newerPath, readFileSync(oldBackup.filePath))
    const ndb = new DatabaseSync(newerPath)
    ndb
      .prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?);')
      .run(999, 'future', new Date().toISOString())
    ndb.close()
    expect(service.validateRestoreTarget({ filePath: newerPath }).ok).toBe(false)

    // If open DB is NOT fresh (has a session), different workspace_id must be refused.
    const tempP = fresh.dbContext.problems.upsertByKey({
      key: '4:A',
      contestId: 4,
      idx: 'A',
      groupRating: 800,
      status: 'todo'
    })
    const sess = fresh.dbContext.sessions.startSession({ problemIds: [tempP.id] })
    expect(isWorkspaceDbFresh(fresh.dbContext.db)).toBe(false)
    expect(service.validateRestoreTarget({ filePath: oldBackup.filePath }).ok).toBe(false)

    // Reset back to fresh DB and verify adoption succeeds!
    fresh.dbContext.db.prepare('DELETE FROM time_segments;').run()
    fresh.dbContext.db.prepare('DELETE FROM session_problems;').run()
    fresh.dbContext.db.prepare('DELETE FROM practice_sessions WHERE id = ?;').run(sess.session.id)
    expect(isWorkspaceDbFresh(fresh.dbContext.db)).toBe(true)

    const adoptVal = service.validateRestoreTarget({ filePath: oldBackup.filePath })
    expect(adoptVal.ok).toBe(true)
    expect(adoptVal.willAdoptWorkspaceId).toBe(true)

    const restored = await service.restore({ filePath: oldBackup.filePath })
    expect(restored.adoptedWorkspaceId).toBe('old-id')
    expect(restored.safetySnapshotId).not.toBeNull()
    expect(manager.getWorkspaceId()).toBe('old-id')
    expect(manager.requireDbContext().problems.getLibrary({}).counts.all).toBe(1)

    // Safety snapshot was saved before restore.
    const snaps = listSnapshots(userData, newId)
    expect(snaps.some((s) => s.id === restored.safetySnapshotId)).toBe(true)

    // Settings registry updated atomically to adopted workspace id.
    const settingsAfter = await readSettingsSafe(userData)
    expect(settingsAfter.status).toBe('ok')
    expect(settingsAfter.settings.activeId).toBe('old-id')
    expect(settingsAfter.settings.workspaces.some((w) => w.id === 'old-id')).toBe(true)
    expect(getMaxSupportedSchemaVersion()).toBeGreaterThanOrEqual(restored.schemaVersion)
  })
})
