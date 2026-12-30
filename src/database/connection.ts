import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { backup, DatabaseSync } from 'node:sqlite'

export const DEFAULT_DB_FILENAME = 'companion.db'
export const DEFAULT_DATABASES_DIR = 'workspace-dbs'
export const DEFAULT_BUSY_TIMEOUT_MS = 5000

export interface OpenDatabaseOptions {
  busyTimeoutMs?: number
}

export interface IntegrityCheckResult {
  ok: boolean
  messages: string[]
}

export function getDatabasePath(userDataDir: string): string {
  return path.join(userDataDir, DEFAULT_DB_FILENAME)
}

export function normalizeWorkspacePathForDb(
  workspacePath: string,
  caseInsensitive: boolean = process.platform === 'win32'
): string {
  const resolved = path.resolve(workspacePath)
  let real: string
  try {
    real = fs.realpathSync.native ? fs.realpathSync.native(resolved) : fs.realpathSync(resolved)
  } catch {
    real = resolved
  }

  // Normalize slashes to forward slashes and strip trailing separators (except root / or C:/).
  let normalized = real.replace(/\\/g, '/')
  if (/^[A-Za-z]:\/+$/.test(normalized)) {
    normalized = `${normalized.slice(0, 2)}/`
  } else if (/^\/+$/.test(normalized)) {
    normalized = '/'
  } else {
    normalized = normalized.replace(/\/+$/, '')
  }

  return caseInsensitive ? normalized.toLowerCase() : normalized
}

export function getWorkspaceDatabaseFilename(
  workspacePath: string,
  caseInsensitive: boolean = process.platform === 'win32'
): string {
  const normalized = normalizeWorkspacePathForDb(workspacePath, caseInsensitive)
  const hash = createHash('sha256').update(normalized).digest('hex').slice(0, 16)
  return `${hash}.db`
}

export function getWorkspaceDatabasePath(
  userDataDir: string,
  workspacePath: string,
  caseInsensitive: boolean = process.platform === 'win32'
): string {
  return path.join(
    userDataDir,
    DEFAULT_DATABASES_DIR,
    getWorkspaceDatabaseFilename(workspacePath, caseInsensitive)
  )
}

export function openDatabase(dbPath: string, options: OpenDatabaseOptions = {}): DatabaseSync {
  const busyTimeoutMs = options.busyTimeoutMs ?? DEFAULT_BUSY_TIMEOUT_MS
  const isMemory = dbPath === ':memory:'

  if (!isMemory) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true })
  }

  const db = new DatabaseSync(dbPath)
  try {
    db.exec('PRAGMA foreign_keys = ON;')
    const fkRow = db.prepare('PRAGMA foreign_keys;').get() as { foreign_keys?: number } | undefined
    if (fkRow?.foreign_keys !== 1) {
      throw new Error(`Failed to enable SQLite foreign_keys pragma: ${JSON.stringify(fkRow)}`)
    }

    db.exec(`PRAGMA busy_timeout = ${Math.max(0, Math.trunc(busyTimeoutMs))};`)

    if (!isMemory) {
      // If an existing database was in WAL mode, checkpoint all frames into the main file
      // before switching to DELETE mode so no committed data is left in -wal sidecars.
      const currentModeRow = db.prepare('PRAGMA journal_mode;').get() as
        { journal_mode?: string } | undefined
      if (currentModeRow?.journal_mode?.toLowerCase() === 'wal') {
        db.exec('PRAGMA wal_checkpoint(TRUNCATE);')
      }

      const modeRow = db.prepare('PRAGMA journal_mode = DELETE;').get() as
        { journal_mode?: string } | undefined
      if (!modeRow || modeRow.journal_mode?.toLowerCase() !== 'delete') {
        throw new Error(`Failed to enable SQLite DELETE journal mode: ${JSON.stringify(modeRow)}`)
      }

      db.exec('PRAGMA synchronous = FULL;')
    }

    return db
  } catch (err) {
    db.close()
    throw err
  }
}

export function closeDatabase(db: DatabaseSync): void {
  if (db.isOpen) {
    try {
      const modeRow = db.prepare('PRAGMA journal_mode;').get() as
        { journal_mode?: string } | undefined
      if (modeRow?.journal_mode?.toLowerCase() === 'wal') {
        db.exec('PRAGMA wal_checkpoint(TRUNCATE);')
      }
    } catch {
      // Ignore checkpoint errors (e.g. :memory: or read-only handle) and still close cleanly.
    }
    db.close()
  }
}

export function withTransaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE;')
  try {
    const result = fn()
    db.exec('COMMIT;')
    return result
  } catch (err) {
    try {
      db.exec('ROLLBACK;')
    } catch {
      // Ignore rollback errors so the original error surfaces.
    }
    throw err
  }
}

export async function backupDatabase(db: DatabaseSync, destinationPath: string): Promise<number> {
  await mkdir(path.dirname(destinationPath), { recursive: true })
  return await backup(db, destinationPath)
}

export function checkIntegrity(db: DatabaseSync): IntegrityCheckResult {
  const rows = db.prepare('PRAGMA integrity_check;').all() as Array<{ integrity_check: string }>
  const messages = rows.map((row) => row.integrity_check)
  const ok = messages.length === 1 && messages[0] === 'ok'
  return { ok, messages }
}
