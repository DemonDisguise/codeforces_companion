import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  closeDatabase,
  initializeDatabase,
  openDatabase,
  ProblemsRepository,
  runMigrations,
  SettingsRepository,
  StatusHistoryRepository
} from '../src/database'
import { buildReviewGroups } from '../src/renderer/src/features/onboarding/reviewModel'
import type { WorkspaceScanResult } from '../src/core'

const tempDirs: string[] = []

async function createTempDir(prefix = 'cf-companion-db-'): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('database module and migrations', () => {
  it('migrates from empty on :memory: creating only M2 tables and passes integrity check', async () => {
    const ctx = await initializeDatabase(':memory:')
    try {
      expect(ctx.migrationResult.appliedVersions).toEqual([1, 2, 3, 4, 5, 6, 7])
      expect(ctx.migrationResult.currentVersion).toBe(7)
      expect(ctx.migrationResult.backupPath).toBeNull()

      const tables = ctx.db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name ASC;"
        )
        .all() as Array<{ name: string }>
      expect(tables.map((t) => t.name)).toEqual([
        'attempted_dismissals',
        'catalogue',
        'catalogue_meta',
        'daily_notes',
        'meta',
        'operation_journal',
        'practice_sessions',
        'problem_status_history',
        'problem_tags',
        'problems',
        'rating_history',
        'schema_migrations',
        'session_problems',
        'settings',
        'submissions',
        'sync_meta',
        'sync_suggestion_ignores',
        'time_segments'
      ])

      const fk = ctx.db.prepare('PRAGMA foreign_keys;').get() as { foreign_keys: number }
      expect(fk.foreign_keys).toBe(1)

      expect(ctx.checkIntegrity()).toEqual({ ok: true, messages: ['ok'] })
    } finally {
      ctx.close()
    }
  })

  it('enables DELETE journal mode with synchronous=FULL, skips backup on brand-new v0 DB, and makes re-running a no-op', async () => {
    const dir = await createTempDir()
    const dbPath = path.join(dir, 'companion.db')

    const first = await initializeDatabase(dbPath)
    try {
      const mode = first.db.prepare('PRAGMA journal_mode;').get() as { journal_mode: string }
      expect(mode.journal_mode.toLowerCase()).toBe('delete')
      expect(first.migrationResult.appliedVersions).toEqual([1, 2, 3, 4, 5, 6, 7])
      expect(first.migrationResult.currentVersion).toBe(7)
      expect(first.migrationResult.backupPath).toBeNull()
    } finally {
      first.close()
    }

    // Re-running migrations should be a no-op with no backup created.
    const second = await initializeDatabase(dbPath)
    try {
      expect(second.migrationResult.appliedVersions).toEqual([])
      expect(second.migrationResult.currentVersion).toBe(7)
      expect(second.migrationResult.backupPath).toBeNull()
    } finally {
      second.close()
    }
  })

  it('backs up before pending migrations and leaves the old DB intact if a migration fails', async () => {
    const dir = await createTempDir()
    const dbPath = path.join(dir, 'companion.db')
    const migrationsDir = path.join(dir, 'migrations')

    // Copy 001_initial.sql into temp migrationsDir.
    const initialSql = await readFile(
      path.resolve('src/database/migrations/001_initial.sql'),
      'utf8'
    )
    const ctx1 = await initializeDatabase(dbPath)
    ctx1.problems.upsertByKey({
      key: '1000:A',
      contestId: 1000,
      idx: 'A',
      groupRating: 800,
      status: 'solved'
    })
    ctx1.close()

    await import('node:fs/promises').then((fs) => fs.mkdir(migrationsDir, { recursive: true }))
    await writeFile(path.join(migrationsDir, '001_initial.sql'), initialSql, 'utf8')
    await writeFile(
      path.join(migrationsDir, '008_bad.sql'),
      'CREATE TABLE should_roll_back (id INTEGER PRIMARY KEY);\nINSERT INTO nonexistent_table VALUES (1);',
      'utf8'
    )

    const db = openDatabase(dbPath)
    try {
      await expect(
        runMigrations(db, {
          dbPath,
          migrationsDir
        })
      ).rejects.toThrow(/Migration 008 \(bad\) failed and was rolled back/)

      // Rolled-back table must not exist.
      const rolledBack = db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='should_roll_back';")
        .get()
      expect(rolledBack).toBeUndefined()

      // Existing data and schema_migrations must be intact.
      const versions = db
        .prepare('SELECT version FROM schema_migrations ORDER BY version ASC;')
        .all() as Array<{ version: number }>
      expect(versions.map((v) => v.version)).toEqual([1, 2, 3, 4, 5, 6, 7])

      const problems = new ProblemsRepository(db)
      expect(problems.findByKey('1000:A')?.status).toBe('solved')
    } finally {
      closeDatabase(db)
    }
  })

  it('supports problems upsert/find/list/tags, status history, settings JSON, and FK enforcement', async () => {
    const ctx = await initializeDatabase(':memory:')
    try {
      const inserted = ctx.problems.upsertByKey({
        key: '1900:B',
        contestId: 1900,
        idx: 'B',
        groupRating: 1200,
        status: 'todo',
        relPath: 'r_1200/todo/1900B.py'
      })
      expect(inserted.id).toBeGreaterThan(0)
      expect(inserted.status).toBe('todo')

      const updated = ctx.problems.upsertByKey({
        key: '1900:B',
        contestId: 1900,
        idx: 'B',
        groupRating: 1200,
        status: 'solved',
        solvedAt: '2026-12-13T10:00:00.000Z'
      })
      expect(updated.id).toBe(inserted.id)
      expect(updated.status).toBe('solved')
      expect(updated.relPath).toBe('r_1200/todo/1900B.py')

      ctx.problems.upsertByKey({
        key: 'local:custom.py',
        groupRating: 1400,
        status: 'attempted',
        relPath: 'r_1400/attempted/custom.py'
      })

      expect(ctx.problems.findByStatus('solved')).toHaveLength(1)
      expect(ctx.problems.findByRating(1400).map((p) => p.key)).toEqual(['local:custom.py'])
      expect(ctx.problems.list({ search: '1900' })).toHaveLength(1)

      ctx.problems.replaceTags(inserted.id, ['dp', 'greedy', 'dp'])
      expect(ctx.problems.getTags(inserted.id)).toEqual(['dp', 'greedy'])

      ctx.statusHistory.append({
        problemId: inserted.id,
        fromStatus: null,
        toStatus: 'todo',
        reason: 'import',
        at: '2026-12-13T09:00:00.000Z'
      })
      ctx.statusHistory.append({
        problemId: inserted.id,
        fromStatus: 'todo',
        toStatus: 'solved',
        reason: 'user',
        at: '2026-12-13T10:00:00.000Z'
      })
      const history = ctx.statusHistory.listByProblem(inserted.id)
      expect(history).toHaveLength(2)
      expect(history[1].toStatus).toBe('solved')

      // Foreign key enforcement on invalid problem_id.
      expect(() =>
        ctx.statusHistory.append({
          problemId: 999999,
          toStatus: 'todo',
          reason: 'user'
        })
      ).toThrow()

      // Settings JSON round-trip.
      ctx.settings.set('workspacePath', 'C:\\Users\\test\\cf')
      ctx.settings.set('prefs', { theme: 'dark', pageSize: 50 })
      expect(ctx.settings.get<string>('workspacePath')).toBe('C:\\Users\\test\\cf')
      expect(ctx.settings.get<{ theme: string; pageSize: number }>('prefs')).toEqual({
        theme: 'dark',
        pageSize: 50
      })
      expect(ctx.settings.get('missing')).toBeNull()

      // Backup API works on live DB.
      const backupDir = await createTempDir('cf-companion-backup-')
      const backupFile = path.join(backupDir, 'manual-backup.db')
      await ctx.backup(backupFile)
      const restored = openDatabase(backupFile)
      try {
        const restoredSettings = new SettingsRepository(restored)
        const restoredHistory = new StatusHistoryRepository(restored)
        expect(restoredSettings.get<string>('workspacePath')).toBe('C:\\Users\\test\\cf')
        expect(restoredHistory.listByProblem(inserted.id)).toHaveLength(2)
      } finally {
        closeDatabase(restored)
      }
    } finally {
      ctx.close()
    }
  })
})

describe('reviewModel S2.2 polish', () => {
  it('sorts rows numerically by contest id then problem index and labels unknown confidence as Unknown', () => {
    const scan: WorkspaceScanResult = {
      workspacePath: 'C:\\ws',
      ratingFolders: [
        { name: 'r_1200', rating: 1200, relativePath: 'r_1200', subfoldersFound: [] }
      ],
      files: [
        {
          relativePath: 'r_1200/1000B.py',
          absolutePath: 'C:\\ws\\r_1200\\1000B.py',
          filename: '1000B.py',
          rating: 1200,
          ratingFolderName: 'r_1200',
          folderLocation: 'root',
          suggestedStatus: 'unreviewed',
          parseResult: {
            kind: 'parsed',
            contestId: 1000,
            problemIndex: 'B',
            canonicalKey: '1000:B',
            confidence: 'high'
          }
        },
        {
          relativePath: 'r_1200/200A.py',
          absolutePath: 'C:\\ws\\r_1200\\200A.py',
          filename: '200A.py',
          rating: 1200,
          ratingFolderName: 'r_1200',
          folderLocation: 'root',
          suggestedStatus: 'unreviewed',
          parseResult: {
            kind: 'parsed',
            contestId: 200,
            problemIndex: 'A',
            canonicalKey: '200:A',
            confidence: 'high'
          }
        },
        {
          relativePath: 'r_1200/1000A.py',
          absolutePath: 'C:\\ws\\r_1200\\1000A.py',
          filename: '1000A.py',
          rating: 1200,
          ratingFolderName: 'r_1200',
          folderLocation: 'root',
          suggestedStatus: 'unreviewed',
          parseResult: {
            kind: 'parsed',
            contestId: 1000,
            problemIndex: 'A',
            canonicalKey: '1000:A',
            confidence: 'high'
          }
        },
        {
          relativePath: 'r_1200/notes.py',
          absolutePath: 'C:\\ws\\r_1200\\notes.py',
          filename: 'notes.py',
          rating: 1200,
          ratingFolderName: 'r_1200',
          folderLocation: 'root',
          suggestedStatus: 'unreviewed',
          parseResult: {
            kind: 'unrecognised',
            localKey: 'local:r_1200/notes.py',
            confidence: 'none'
          }
        }
      ],
      conflicts: [],
      unsupportedFiles: [],
      ignoredEntries: [],
      ignoredRatingFolders: []
    }

    const groups = buildReviewGroups(scan)
    expect(groups).toHaveLength(1)
    expect(groups[0].rows.map((r) => r.detectedId)).toEqual([
      '200A',
      '1000A',
      '1000B',
      'Unrecognised'
    ])
    expect(groups[0].rows.slice(0, 3).every((r) => r.confidenceLabel === 'High')).toBe(true)
    expect(groups[0].rows[3]?.confidenceLabel).toBe('Unknown')
  })
})
