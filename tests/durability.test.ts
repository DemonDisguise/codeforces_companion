import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createSnapshot,
  initializeDatabase,
  initializeWorkspaceDatabase,
  listSnapshots,
  markDatabaseImportCompleted,
  openDatabase,
  readDatabaseMeta,
  restoreSnapshotFile,
  selectSnapshotsToPrune,
  type SnapshotInfo
} from '../src/database'
import {
  flushSettingsWrites,
  getSettingsBackupFilePath,
  getSettingsFilePath,
  readSettingsSafe,
  writeGlobalCfHandle
} from '../src/main/settings'
import { enforceSingleInstance } from '../src/main/singleInstance'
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
      await rm(dir, { recursive: true, force: true })
    }
  }
})

describe('Stage 3 durability & safety guarantees', () => {
  it('converts an existing WAL database to DELETE journal mode without losing data', async () => {
    const root = await createTempDir('cf-wal-to-delete-')
    const dbPath = path.join(root, 'legacy-wal.db')

    const walDb = new DatabaseSync(dbPath)
    walDb.exec('PRAGMA journal_mode = WAL;')
    walDb.exec('CREATE TABLE IF NOT EXISTS items (id INTEGER PRIMARY KEY, label TEXT NOT NULL);')
    walDb.prepare('INSERT INTO items (label) VALUES (?);').run('kept-row-1')
    walDb.prepare('INSERT INTO items (label) VALUES (?);').run('kept-row-2')
    // Close without manual checkpoint to emulate crash/unclean close leaving WAL frames.
    walDb.close()

    const reopened = openDatabase(dbPath)
    try {
      const modeRow = reopened.prepare('PRAGMA journal_mode;').get() as { journal_mode: string }
      expect(modeRow.journal_mode.toLowerCase()).toBe('delete')
      const rows = reopened.prepare('SELECT label FROM items ORDER BY id ASC;').all() as Array<{
        label: string
      }>
      expect(rows.map((r) => r.label)).toEqual(['kept-row-1', 'kept-row-2'])
    } finally {
      reopened.close()
    }
  })

  it('keys import state strictly by meta.import_completed_at and warns on empty imported DB', async () => {
    const root = await createTempDir('cf-meta-empty-')
    const userData = path.join(root, 'userData')
    const ws = path.join(root, 'ws')
    await mkdir(path.join(ws, 'r_800'), { recursive: true })
    await writeFile(path.join(ws, 'r_800', '4A.py'), '', 'utf8')

    const manager = new WorkspaceDbManager(userData)
    managers.push(manager)

    // Brand-new empty DB -> import_completed_at is null -> needsInitialImport = true, looksEmptyWarning = false.
    const first = await manager.activateWorkspace(ws)
    expect(readDatabaseMeta(first.dbContext.db)?.importCompletedAt).toBeNull()
    expect(first.reconcileManager.getState().needsInitialImport).toBe(true)
    expect(first.reconcileManager.getState().looksEmptyWarning).toBe(false)

    // Mark import completed while problems table is still empty -> warning, never silent import!
    markDatabaseImportCompleted(first.dbContext.db, '2026-12-21T00:00:00.000Z')
    const afterMark = await first.reconcileManager.run({ clearIgnored: true })
    expect(afterMark?.state.needsInitialImport).toBe(false)
    expect(afterMark?.state.looksEmptyWarning).toBe(true)
    expect(first.dbContext.problems.getLibrary({}).counts.all).toBe(0)
  })

  it('rotates snapshots (last 5 + 1 per calendar day for 7 days) and restores with safety snapshot first', async () => {
    const root = await createTempDir('cf-snapshots-')
    const userData = path.join(root, 'userData')
    const ws = path.join(root, 'ws')
    await mkdir(ws, { recursive: true })

    // Pure rotation policy check
    const baseMs = Date.parse('2026-12-21T12:00:00.000Z')
    const makeSnap = (id: string, hoursAgo: number): SnapshotInfo => ({
      id,
      filePath: path.join(root, id),
      createdAt: new Date(baseMs - hoursAgo * 60 * 60 * 1000).toISOString(),
      fileSizeBytes: 1024,
      problemCount: 1,
      submissionCount: 0,
      reason: 'auto'
    })
    const synthetic = [
      makeSnap('s1.db', 1),
      makeSnap('s2.db', 2),
      makeSnap('s3.db', 3),
      makeSnap('s4.db', 4),
      makeSnap('s5.db', 5),
      makeSnap('s6.db', 6), // same day as s1..s5, older than top 5 -> prune
      makeSnap('d1a.db', 30), // day -1 newest -> keep
      makeSnap('d1b.db', 32), // day -1 older -> prune
      makeSnap('d10.db', 240) // 10 days ago -> prune
    ]
    const toPrune = selectSnapshotsToPrune(synthetic, baseMs).map((s) => s.id)
    expect(toPrune).toEqual(['s6.db', 'd1b.db', 'd10.db'])

    // Real snapshot + restore flow
    const dbCtx = await initializeWorkspaceDatabase(userData, ws, { workspaceId: 'ws-snap-1' })
    dbCtx.problems.upsertByKey({
      key: '4:A',
      contestId: 4,
      idx: 'A',
      groupRating: 800,
      status: 'solved'
    })
    const goodSnap = await createSnapshot(dbCtx.db, userData, 'ws-snap-1', 'good')
    expect(goodSnap.problemCount).toBe(1)

    // Simulate data disappearing in active DB
    dbCtx.db.exec('DELETE FROM problems;')
    expect(dbCtx.problems.getLibrary({}).counts.all).toBe(0)

    // Restore chosen snapshot -> creates safety snapshot first, then restores 4A.
    const restored = await restoreSnapshotFile({
      userDataDir: userData,
      workspaceId: 'ws-snap-1',
      snapshotId: goodSnap.id,
      targetDbPath: dbCtx.dbPath,
      currentDb: dbCtx.db
    })
    expect(restored.safetySnapshot).not.toBeNull()
    expect(restored.safetySnapshot?.problemCount).toBe(0)

    const reopened = await initializeWorkspaceDatabase(userData, ws, {
      workspaceId: 'ws-snap-1',
      dbFile: path.basename(dbCtx.dbPath)
    })
    expect(reopened.problems.getLibrary({}).counts.all).toBe(1)
    reopened.close()

    const snaps = listSnapshots(userData, 'ws-snap-1')
    expect(snaps.length).toBeGreaterThanOrEqual(2)
  })

  it('re-adopts an existing DB by meta.canonical_path even if settings.json is deleted', async () => {
    const root = await createTempDir('cf-meta-readopt-')
    const userData = path.join(root, 'userData')
    const ws = path.join(root, 'ws')
    await mkdir(path.join(ws, 'r_800'), { recursive: true })
    await writeFile(path.join(ws, 'r_800', '4A.py'), '', 'utf8')

    const mgr1 = new WorkspaceDbManager(userData)
    const active1 = await mgr1.activateWorkspace(ws)
    const originalDbPath = active1.dbContext.dbPath
    active1.dbContext.problems.upsertByKey({
      key: '4:A',
      contestId: 4,
      idx: 'A',
      groupRating: 800,
      status: 'solved',
      relPath: 'r_800/4A.py'
    })
    mgr1.close()

    // Delete both settings.json and settings.json.bak
    await rm(getSettingsFilePath(userData), { force: true })
    await rm(getSettingsBackupFilePath(userData), { force: true })

    // Re-activating workspace must adopt the exact same DB file in place (no rename/duplicate).
    const mgr2 = new WorkspaceDbManager(userData)
    managers.push(mgr2)
    const active2 = await mgr2.activateWorkspace(ws)
    expect(active2.dbContext.dbPath).toBe(originalDbPath)
    expect(active2.dbContext.problems.getLibrary({}).counts.all).toBe(1)
    expect(existsSync(originalDbPath)).toBe(true)
  })

  it('does not reset workspace when settings.json and .bak are both corrupt', async () => {
    const root = await createTempDir('cf-corrupt-settings-')
    const userData = path.join(root, 'userData')
    await mkdir(userData, { recursive: true })
    await writeFile(getSettingsFilePath(userData), '{corrupt', 'utf8')
    await writeFile(getSettingsBackupFilePath(userData), '{also-corrupt', 'utf8')

    const manager = new WorkspaceDbManager(userData)
    managers.push(manager)
    const status = await manager.initializeOnStartup()
    expect(status.state).toBe('missing')
    if (status.state === 'missing') {
      expect(status.reason).toContain('Could not read settings.json')
    }
  })

  it('backfills import_completed_at only for existing DBs with problems, leaving empty ones null', async () => {
    const root = await createTempDir('cf-backfill-')
    const dbDir = path.join(root, 'workspace-dbs')
    await mkdir(dbDir, { recursive: true })
    const dbEmptyPath = path.join(dbDir, 'empty.db')
    const dbFullPath = path.join(dbDir, 'full.db')

    const emptyDb = await initializeDatabase(dbEmptyPath)
    emptyDb.close()
    const fullDb = await initializeDatabase(dbFullPath)
    fullDb.problems.upsertByKey({
      key: '1:A',
      contestId: 1,
      idx: 'A',
      groupRating: 800,
      status: 'solved'
    })
    fullDb.close()

    const reopenedEmpty = await initializeWorkspaceDatabase(root, path.join(root, 'ws-empty'), {
      dbFile: 'empty.db',
      workspaceId: 'empty-id'
    })
    expect(readDatabaseMeta(reopenedEmpty.db)?.importCompletedAt).toBeNull()
    reopenedEmpty.close()

    const reopenedFull = await initializeWorkspaceDatabase(root, path.join(root, 'ws-full'), {
      dbFile: 'full.db',
      workspaceId: 'full-id'
    })
    expect(readDatabaseMeta(reopenedFull.db)?.importCompletedAt).not.toBeNull()
    reopenedFull.close()
  })

  it('static guard: only snapshots.ts may delete/rename DB files and only settings.ts may rename settings*.json', () => {
    const srcRoot = path.resolve('src')
    const walk = (dir: string): string[] => {
      const out: string[] = []
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) {
          out.push(...walk(full))
        } else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) {
          out.push(full)
        }
      }
      return out
    }

    const forbiddenFsCallRe = /\b(unlink|unlinkSync|rm|rmSync|rename|renameSync)\s*\(/g
    const violations: string[] = []

    for (const file of walk(srcRoot)) {
      const rel = path.relative(srcRoot, file).replace(/\\/g, '/')
      // Allowed modules:
      // 1. database/snapshots.ts (only module allowed to delete/rename DB & snapshot files)
      // 2. main/settings.ts (only allowed to rename settings*.json temp files)
      // 3. core/moveEngine.ts (user solution file moves per spec 6.2)
      if (rel === 'database/snapshots.ts' || rel === 'core/moveEngine.ts') {
        continue
      }
      const content = readFileSync(file, 'utf8')
      const matches = content.match(forbiddenFsCallRe)
      if (!matches) continue

      if (rel === 'main/settings.ts') {
        // Verify settings.ts only calls rename on tempPath -> filePath (settings.json) and has NO unlink/rm.
        expect(content).not.toMatch(/\b(unlink|unlinkSync|rm|rmSync)\s*\(/)
        expect(content).toContain('settings.${process.pid}.${Date.now()}.tmp.json')
        continue
      }

      if (rel === 'main/reportService.ts') {
        // Verify reportService.ts only atomically writes Markdown reports (no rm/rmSync, no DB/settings files).
        expect(content).not.toMatch(/\b(rm|rmSync)\s*\(/)
        expect(content).toContain('.tmp-${process.pid}-${Date.now()}-${randomUUID()}-${base}')
        expect(content).toContain('isPathInsideWorkspace')
        continue
      }

      if (rel === 'main/logPruning.ts') {
        // Verify logPruning.ts only deletes old diagnostic logs inside <userData>/logs.
        expect(content).not.toMatch(/\b(rm|rmSync|rename|renameSync)\s*\(/)
        expect(content).toContain("const CURRENT_LOG_FILENAME = 'companion.log'")
        expect(content).toContain("path.join(userDataReal, 'logs')")
        continue
      }

      if (rel === 'main/appDataReset.ts') {
        // Verify appDataReset.ts only deletes allowlisted paths strictly inside resolved userDataDir.
        expect(content).not.toMatch(/\b(rm|rmSync|rename|renameSync)\s*\(/)
        expect(content).toContain('APP_DATA_DELETE_TARGETS')
        expect(content).toContain('isStrictlyInside')
        expect(content).toContain('isSymbolicLink')
        continue
      }

      if (rel === 'main/storageService.ts') {
        // Verify storageService.ts only uses rename/unlink for atomic JSON export temp files.
        expect(content).not.toMatch(/\b(rm|rmSync)\s*\(/)
        expect(content).toContain('.export-${process.pid}-${Date.now()}-${randomUUID()}-${base}')
        continue
      }

      violations.push(`${rel}: ${matches.join(', ')}`)
    }

    expect(violations).toEqual([])
  })

  it('refuses second instance when single-instance lock is not acquired and focuses first on second-instance', () => {
    let quitCalled = 0
    let secondInstanceHandler: (() => void) | null = null
    const mockAppDenied = {
      requestSingleInstanceLock: () => false,
      quit: () => {
        quitCalled += 1
      },
      on: (_event: 'second-instance', listener: () => void) => {
        secondInstanceHandler = listener
      }
    }
    expect(enforceSingleInstance(mockAppDenied, () => null)).toBe(false)
    expect(quitCalled).toBe(1)
    expect(secondInstanceHandler).toBeNull()

    let restored = 0
    let shown = 0
    let focused = 0
    const mockWin = {
      isDestroyed: () => false,
      isMinimized: () => true,
      restore: () => {
        restored += 1
      },
      show: () => {
        shown += 1
      },
      focus: () => {
        focused += 1
      }
    }
    let secondQuit = 0
    const mockAppGranted = {
      requestSingleInstanceLock: () => true,
      quit: () => {
        secondQuit += 1
      },
      on: (_event: 'second-instance', listener: () => void) => {
        secondInstanceHandler = listener
      }
    }
    expect(enforceSingleInstance(mockAppGranted, () => mockWin)).toBe(true)
    expect(secondQuit).toBe(0)
    expect(secondInstanceHandler).not.toBeNull()
    secondInstanceHandler!()
    expect(restored).toBe(1)
    expect(shown).toBe(1)
    expect(focused).toBe(1)
  })

  it('regression: concurrent writeGlobalCfHandle during activateWorkspace preserves both cfHandle and registry', async () => {
    const root = await createTempDir('cf-reg-concurrent-')
    const userData = path.join(root, 'userData')
    const ws = path.join(root, 'ws')
    await mkdir(ws, { recursive: true })

    const manager = new WorkspaceDbManager(userData)
    managers.push(manager)

    // Fire concurrent settings mutation and workspace activation.
    await Promise.all([writeGlobalCfHandle(userData, 'Tourist'), manager.activateWorkspace(ws)])

    const readResult = await readSettingsSafe(userData)
    expect(readResult.status).toBe('ok')
    expect(readResult.settings.cfHandle).toBe('Tourist')
    expect(readResult.settings.workspaces).toHaveLength(1)
    expect(readResult.settings.activeId).toBe(readResult.settings.workspaces[0]?.id)
  })

  it('regression: flushSettingsWrites ensures pending writes complete before quit', async () => {
    const root = await createTempDir('cf-reg-flush-')
    const userData = path.join(root, 'userData')

    const pending = writeGlobalCfHandle(userData, 'Petr')
    await flushSettingsWrites()
    await pending

    const readResult = await readSettingsSafe(userData)
    expect(readResult.status).toBe('ok')
    expect(readResult.settings.cfHandle).toBe('Petr')
  })

  it('regression: refuses activation when settings.json is unreadable and never adopts a DB without a meta row', async () => {
    const root = await createTempDir('cf-reg-nometa-')
    const userData = path.join(root, 'userData')
    const ws = path.join(root, 'ws')
    const dbDir = path.join(userData, 'workspace-dbs')
    await mkdir(ws, { recursive: true })
    await mkdir(dbDir, { recursive: true })

    // Create a DB with no meta row; it must NEVER be adopted.
    const noMetaDbPath = path.join(dbDir, 'no_meta.db')
    const noMetaDb = await initializeDatabase(noMetaDbPath)
    noMetaDb.settings.set('workspacePath', ws)
    noMetaDb.close()

    const manager = new WorkspaceDbManager(userData)
    managers.push(manager)
    const activated = await manager.activateWorkspace(ws)
    expect(activated.dbContext.dbPath).not.toBe(noMetaDbPath)
    await manager.closeAsync()

    // Corrupt both settings.json and settings.json.bak; activation must refuse without creating a new DB.
    await writeFile(path.join(userData, 'settings.json'), '{corrupt', 'utf8')
    await writeFile(path.join(userData, 'settings.json.bak'), '{corrupt', 'utf8')
    const beforeFiles = readdirSync(dbDir)
    await expect(manager.activateWorkspace(ws)).rejects.toThrow(/settings\.json is unreadable/i)
    expect(readdirSync(dbDir)).toEqual(beforeFiles)
  })
})
