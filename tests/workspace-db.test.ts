import { createHash } from 'node:crypto'
import { existsSync, readdirSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { scanWorkspace } from '../src/core'
import {
  addTodoProblem,
  commitWorkspaceImport,
  ensureDatabaseMeta,
  getDatabasePath,
  getWorkspaceDatabaseFilename,
  getWorkspaceDatabasePath,
  initializeDatabase,
  initializeWorkspaceDatabase,
  markDatabaseImportCompleted,
  normalizeWorkspacePathForDb,
  openAndVerifyWorkspaceDatabase
} from '../src/database'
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

describe('Per-workspace SQLite database isolation & switching', () => {
  it('computes DB path as <userData>/databases/<16-hex-sha256>.db with canonical slashes, no trailing separators, and case-insensitive Windows key', () => {
    const userData = 'C:\\Users\\Test\\AppData\\Roaming\\Codeforces Companion'
    const upper = 'C:\\Code\\WorkspaceA\\'
    const lower = 'c:/code/workspacea'
    const slashVariant = 'C:/Code/WorkspaceA///'

    const canonical = normalizeWorkspacePathForDb(upper, true)
    expect(canonical).toBe('c:/code/workspacea')
    expect(normalizeWorkspacePathForDb(lower, true)).toBe(canonical)
    expect(normalizeWorkspacePathForDb(slashVariant, true)).toBe(canonical)

    const expectedHash = createHash('sha256').update(canonical).digest('hex').slice(0, 16)

    expect(getWorkspaceDatabaseFilename(upper, true)).toBe(`${expectedHash}.db`)
    expect(getWorkspaceDatabaseFilename(lower, true)).toBe(`${expectedHash}.db`)
    expect(getWorkspaceDatabaseFilename(slashVariant, true)).toBe(`${expectedHash}.db`)
    expect(getWorkspaceDatabasePath(userData, upper, true)).toBe(
      path.join(userData, 'workspace-dbs', `${expectedHash}.db`)
    )
  })

  it('adopts an existing DB whose stored workspacePath matches the canonical key (choosing most records and leaving others untouched)', async () => {
    const root = await createTempDir('cf-ws-adopt-')
    const userData = path.join(root, 'userData')
    const workspace = path.join(root, 'MyWorkspace')
    const dbDir = path.join(userData, 'workspace-dbs')
    await mkdir(workspace, { recursive: true })
    await mkdir(dbDir, { recursive: true })

    // Create two legacy-hashed DB files storing the same workspace path in different spellings.
    const olderDbPath = path.join(dbDir, 'legacy_older_0001.db')
    const richerDbPath = path.join(dbDir, 'legacy_richer_0002.db')

    const canonicalWs = normalizeWorkspacePathForDb(workspace)
    const olderDb = await initializeDatabase(olderDbPath)
    olderDb.settings.set('workspacePath', `${workspace}\\`)
    olderDb.problems.upsertByKey({
      key: '1:A',
      contestId: 1,
      idx: 'A',
      groupRating: 1000,
      status: 'solved'
    })
    ensureDatabaseMeta(olderDb.db, {
      workspaceId: 'older-id-0001',
      canonicalPath: canonicalWs,
      appVersion: '0.1.0'
    })
    olderDb.close()

    const richerDb = await initializeDatabase(richerDbPath)
    richerDb.settings.set('workspacePath', workspace.replace(/\\/g, '/').toUpperCase())
    richerDb.problems.upsertByKey({
      key: '4:A',
      contestId: 4,
      idx: 'A',
      groupRating: 800,
      status: 'solved'
    })
    richerDb.problems.upsertByKey({
      key: '71:A',
      contestId: 71,
      idx: 'A',
      groupRating: 800,
      status: 'todo'
    })
    ensureDatabaseMeta(richerDb.db, {
      workspaceId: 'richer-id-0002',
      canonicalPath: canonicalWs,
      appVersion: '0.1.0'
    })
    richerDb.close()

    const manager = new WorkspaceDbManager(userData)
    managers.push(manager)
    const activated = await manager.activateWorkspace(workspace)

    // Adopted the richer DB with 2 records, did NOT create a new canonical DB, and left older DB untouched.
    expect(activated.dbContext.dbPath).toBe(richerDbPath)
    expect(activated.dbContext.problems.getLibrary({}).problems).toHaveLength(2)
    expect(existsSync(olderDbPath)).toBe(true)
    expect(existsSync(getWorkspaceDatabasePath(userData, workspace))).toBe(false)

    const info = manager.getDatabaseInfo()
    expect(info.adoptedFromPath).toBe(richerDbPath)
    expect(info.duplicateDbPaths).toEqual([olderDbPath])
    expect(info.duplicateDbWarning).toContain('legacy_older_0001.db')

    const reg = JSON.parse(await readFile(path.join(userData, 'settings.json'), 'utf8')) as {
      workspaces: Array<{ dbFile: string }>
    }
    expect(reg.workspaces[0]?.dbFile).toBe('legacy_richer_0002.db')
  })

  it('keeps exactly one DB file and the same data when reopening the same workspace 20 times', async () => {
    const root = await createTempDir('cf-ws-reopen20-')
    const userData = path.join(root, 'userData')
    const workspace = path.join(root, 'StableWs')
    await mkdir(path.join(workspace, 'r_800'), { recursive: true })
    await writeFile(path.join(workspace, 'r_800', '4A.py'), '', 'utf8')

    const firstMgr = new WorkspaceDbManager(userData)
    const firstActive = await firstMgr.activateWorkspace(workspace)
    firstActive.dbContext.problems.upsertByKey({
      key: '4:A',
      contestId: 4,
      idx: 'A',
      groupRating: 800,
      status: 'solved',
      relPath: 'r_800/4A.py'
    })
    markDatabaseImportCompleted(firstActive.dbContext.db)
    firstMgr.close()

    const dbDir = path.join(userData, 'workspace-dbs')
    const variants = [
      workspace,
      `${workspace}\\`,
      workspace.replace(/\\/g, '/'),
      workspace.toLowerCase(),
      workspace.toUpperCase()
    ]

    for (let i = 0; i < 20; i += 1) {
      const mgr = new WorkspaceDbManager(userData)
      const active = await mgr.activateWorkspace(variants[i % variants.length])
      expect(active.dbContext.problems.getLibrary({}).problems).toHaveLength(1)
      expect(active.reconcileManager.getState().needsInitialImport).toBe(false)
      mgr.close()
    }

    const dbFiles = readdirSync(dbDir).filter((name) => name.endsWith('.db'))
    expect(dbFiles).toHaveLength(1)

    const reg = JSON.parse(await readFile(path.join(userData, 'settings.json'), 'utf8')) as {
      workspaces: Array<{ dbFile: string }>
    }
    expect(reg.workspaces).toHaveLength(1)
    expect(reg.workspaces[0]?.dbFile).toBe(dbFiles[0])

    // Activation log was written under userData/logs/companion.log
    const logContent = await readFile(path.join(userData, 'logs', 'companion.log'), 'utf8')
    expect(logContent).toContain('db_opened')
    expect(logContent).toContain('db_closed')
    expect(logContent).toContain('"problemCount":1')
  })

  it('gives two workspaces separate DB files, isolates records across A -> B -> A, and leaves legacy DB untouched', async () => {
    const root = await createTempDir('cf-ws-db-')
    const userData = path.join(root, 'userData')
    const workspaceA = path.join(root, 'copyA')
    const workspaceB = path.join(root, 'copyB')

    await mkdir(userData, { recursive: true })
    await mkdir(path.join(workspaceA, 'r_800'), { recursive: true })
    await mkdir(path.join(workspaceB, 'r_1000'), { recursive: true })
    await writeFile(path.join(workspaceA, 'r_800', '4A.py'), '', 'utf8')
    await writeFile(path.join(workspaceB, 'r_1000', '1000A.py'), '', 'utf8')

    // Create legacy single-file DB to verify it is left untouched and unused.
    const legacyPath = getDatabasePath(userData)
    await writeFile(legacyPath, 'legacy-sentinel', 'utf8')

    const manager = new WorkspaceDbManager(userData)
    managers.push(manager)

    // Activate Workspace A and import 4A.py + add todo 71A
    const activeA = await manager.activateWorkspace(workspaceA)
    const scanA = await scanWorkspace(workspaceA)
    commitWorkspaceImport({
      db: activeA.dbContext.db,
      problemsRepo: activeA.dbContext.problems,
      statusHistoryRepo: activeA.dbContext.statusHistory,
      scan: scanA,
      decisions: { 'r_800/4A.py': 'solved' }
    })
    addTodoProblem({
      db: activeA.dbContext.db,
      problemsRepo: activeA.dbContext.problems,
      statusHistoryRepo: activeA.dbContext.statusHistory,
      problemId: '71A',
      groupRating: 800
    })

    // Switch to Workspace B and import 1000A.py
    const activeB = await manager.activateWorkspace(workspaceB)
    expect(activeB.dbContext.dbPath).not.toBe(activeA.dbContext.dbPath)
    expect(existsSync(activeB.dbContext.dbPath)).toBe(true)

    // Records from A must never appear in B, and Review must have no A items (no 4A moved / 71A missing)
    const listBInitial = activeB.dbContext.problems.getLibrary({})
    expect(listBInitial.problems).toHaveLength(0)

    const scanB = await scanWorkspace(workspaceB)
    commitWorkspaceImport({
      db: activeB.dbContext.db,
      problemsRepo: activeB.dbContext.problems,
      statusHistoryRepo: activeB.dbContext.statusHistory,
      scan: scanB,
      decisions: { 'r_1000/1000A.py': 'solved' }
    })
    const reconcileB = await activeB.reconcileManager.run({ clearIgnored: true })
    expect(reconcileB?.state.totalCount).toBe(0)
    expect(activeB.dbContext.problems.getLibrary({}).problems.map((p) => p.displayId)).toEqual([
      '1000A'
    ])

    // Switch back A -> B -> A: A's records are restored and B's 1000A is absent
    const restoredA = await manager.activateWorkspace(workspaceA)
    const idsA = restoredA.dbContext.problems
      .getLibrary({})
      .problems.map((p) => p.displayId)
      .sort()
    expect(idsA).toEqual(['4A', '71A'])
    expect(restoredA.reconcileManager.getState().totalCount).toBe(0)

    // Legacy single DB file is still untouched
    expect(await readFile(legacyPath, 'utf8')).toBe('legacy-sentinel')
  })

  it('refuses to open a database whose stored workspacePath does not match', async () => {
    const root = await createTempDir('cf-ws-mismatch-')
    const userData = path.join(root, 'userData')
    const workspaceA = path.join(root, 'wsA')
    const workspaceB = path.join(root, 'wsB')
    await mkdir(workspaceA, { recursive: true })
    await mkdir(workspaceB, { recursive: true })

    const dbPathB = getWorkspaceDatabasePath(userData, workspaceB)
    const seeded = await initializeDatabase(dbPathB)
    seeded.settings.set('workspacePath', path.resolve(workspaceA))
    seeded.close()

    await expect(openAndVerifyWorkspaceDatabase(dbPathB, workspaceB)).rejects.toThrow(
      /bound to workspace/i
    )
    await expect(initializeWorkspaceDatabase(userData, workspaceB)).rejects.toThrow(
      /bound to workspace/i
    )

    // Confirm no new DB file was silently created on mismatch.
    const dbFiles = readdirSync(path.join(userData, 'workspace-dbs')).filter((f) =>
      f.endsWith('.db')
    )
    expect(dbFiles).toHaveLength(1)
  })

  it('runs startup operation journal recovery only on the active workspace DB', async () => {
    const root = await createTempDir('cf-ws-journal-')
    const userData = path.join(root, 'userData')
    const workspaceA = path.join(root, 'wsA')
    const workspaceB = path.join(root, 'wsB')

    await mkdir(path.join(workspaceA, 'r_800'), { recursive: true })
    await mkdir(path.join(workspaceB, 'r_900'), { recursive: true })
    await writeFile(path.join(workspaceA, 'r_800', '4A.py'), '', 'utf8')

    // Seed pending journal in workspace A's DB where destination already exists on disk
    const dbA = await initializeWorkspaceDatabase(userData, workspaceA)
    dbA.problems.upsertByKey({
      key: '4:A',
      contestId: 4,
      idx: 'A',
      groupRating: 800,
      status: 'todo',
      relPath: 'r_800/todo/4A.py',
      createdAt: '2026-12-13T00:00:00.000Z'
    })
    dbA.operationJournal.createPending({
      kind: 'move',
      source: 'r_800/todo/4A.py',
      destination: 'r_800/4A.py',
      createdAt: '2026-12-13T00:00:00.000Z'
    })
    dbA.close()

    // Activate workspace B first: A's pending journal must NOT be touched
    const manager = new WorkspaceDbManager(userData)
    managers.push(manager)
    const activeB = await manager.activateWorkspace(workspaceB)
    expect(activeB.startupRecovery.reconciledCount).toBe(0)

    const verifyAStillPending = await initializeWorkspaceDatabase(userData, workspaceA)
    expect(verifyAStillPending.operationJournal.listPending()).toHaveLength(1)
    verifyAStillPending.close()

    // Now activate workspace A: A's pending journal recovers cleanly
    const activeA = await manager.activateWorkspace(workspaceA)
    expect(activeA.startupRecovery.reconciledCount).toBe(1)
    expect(activeA.dbContext.operationJournal.listPending()).toHaveLength(0)
    expect(activeA.dbContext.problems.findByKey('4:A')?.status).toBe('solved')
  })
})
