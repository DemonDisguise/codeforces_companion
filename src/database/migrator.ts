import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { backupDatabase, withTransaction } from './connection'
import initialSql from './migrations/001_initial.sql?raw'
import catalogueSql from './migrations/002_catalogue.sql?raw'
import submissionsSql from './migrations/003_submissions.sql?raw'
import metaSql from './migrations/004_meta.sql?raw'
import sessionsSql from './migrations/005_sessions.sql?raw'
import attemptedDismissalsSql from './migrations/006_attempted_dismissals.sql?raw'
import dailyNotesSql from './migrations/007_daily_notes.sql?raw'

export interface MigrationDefinition {
  version: number
  name: string
  sql: string
}

export interface RunMigrationsOptions {
  /** Path to the DB file (`:memory:` skips pre-migration file backup). */
  dbPath: string
  /** Optional directory containing `NNN_name.sql` files; defaults to built-in migrations. */
  migrationsDir?: string
  /** Directory for pre-migration SQLite backups; defaults to `<dbDir>/backups`. */
  backupsDir?: string
}

export interface MigrationRunResult {
  appliedVersions: number[]
  currentVersion: number
  backupPath: string | null
}

export const BUILTIN_MIGRATIONS: readonly MigrationDefinition[] = [
  {
    version: 1,
    name: 'initial',
    sql: initialSql
  },
  {
    version: 2,
    name: 'catalogue',
    sql: catalogueSql
  },
  {
    version: 3,
    name: 'submissions',
    sql: submissionsSql
  },
  {
    version: 4,
    name: 'meta',
    sql: metaSql
  },
  {
    version: 5,
    name: 'sessions',
    sql: sessionsSql
  },
  {
    version: 6,
    name: 'attempted_dismissals',
    sql: attemptedDismissalsSql
  },
  {
    version: 7,
    name: 'daily_notes',
    sql: dailyNotesSql
  }
]

const MIGRATION_FILENAME_RE = /^(\d+)_([a-zA-Z0-9_-]+)\.sql$/

export async function loadMigrationsFromDir(migrationsDir: string): Promise<MigrationDefinition[]> {
  const entries = await readdir(migrationsDir, { withFileTypes: true })
  const migrations: MigrationDefinition[] = []

  for (const entry of entries) {
    if (!entry.isFile()) continue
    const match = MIGRATION_FILENAME_RE.exec(entry.name)
    if (!match) continue

    const version = Number.parseInt(match[1], 10)
    const name = match[2]
    const sql = await readFile(path.join(migrationsDir, entry.name), 'utf8')
    migrations.push({ version, name, sql })
  }

  migrations.sort((a, b) => a.version - b.version)
  return migrations
}

function getAppliedVersions(db: DatabaseSync): Set<number> {
  const tableExists = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations';")
    .get()
  if (!tableExists) {
    return new Set()
  }

  const rows = db.prepare('SELECT version FROM schema_migrations ORDER BY version ASC;').all() as
    Array<{ version: number }> | undefined
  return new Set((rows ?? []).map((row) => row.version))
}

function validateMigrations(migrations: readonly MigrationDefinition[]): void {
  const seen = new Set<number>()
  for (const migration of migrations) {
    if (!Number.isInteger(migration.version) || migration.version <= 0) {
      throw new Error(`Invalid migration version: ${String(migration.version)}`)
    }
    if (seen.has(migration.version)) {
      throw new Error(`Duplicate migration version: ${migration.version}`)
    }
    seen.add(migration.version)
  }
}

export async function runMigrations(
  db: DatabaseSync,
  options: RunMigrationsOptions
): Promise<MigrationRunResult> {
  const migrations = options.migrationsDir
    ? await loadMigrationsFromDir(options.migrationsDir)
    : [...BUILTIN_MIGRATIONS]
  migrations.sort((a, b) => a.version - b.version)
  validateMigrations(migrations)

  const applied = getAppliedVersions(db)
  const pending = migrations.filter((m) => !applied.has(m.version))

  const highestApplied = applied.size > 0 ? Math.max(...applied) : 0
  if (pending.length === 0) {
    return {
      appliedVersions: [],
      currentVersion: highestApplied,
      backupPath: null
    }
  }

  let backupPath: string | null = null
  // Only create a pre-migration backup when upgrading an existing schema version.
  if (options.dbPath !== ':memory:' && highestApplied > 0) {
    const backupsDir = options.backupsDir ?? path.join(path.dirname(options.dbPath), 'backups')
    const targetVersion = pending[pending.length - 1].version
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    backupPath = path.join(
      backupsDir,
      `pre-migration-v${highestApplied}-to-v${targetVersion}-${stamp}.db`
    )
    await backupDatabase(db, backupPath)
  }

  const appliedVersions: number[] = []
  for (const migration of pending) {
    try {
      withTransaction(db, () => {
        db.exec(migration.sql)
        db.exec(`
          CREATE TABLE IF NOT EXISTS schema_migrations (
            version INTEGER PRIMARY KEY,
            name TEXT NOT NULL,
            applied_at TEXT NOT NULL
          );
        `)
        db.prepare(
          'INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?);'
        ).run(migration.version, migration.name, new Date().toISOString())
      })
      appliedVersions.push(migration.version)
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err)
      const backupNote = backupPath ? ` Pre-migration backup saved at ${backupPath}.` : ''
      throw new Error(
        `Migration ${String(migration.version).padStart(3, '0')} (${migration.name}) failed and was rolled back: ${detail}.${backupNote}`,
        { cause: err }
      )
    }
  }

  const currentVersion = appliedVersions[appliedVersions.length - 1] ?? highestApplied
  return {
    appliedVersions,
    currentVersion,
    backupPath
  }
}
