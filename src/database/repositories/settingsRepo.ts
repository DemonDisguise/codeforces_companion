import type { DatabaseSync, StatementSync } from 'node:sqlite'

export class SettingsRepository {
  private readonly getStmt: StatementSync
  private readonly setStmt: StatementSync
  private readonly deleteStmt: StatementSync
  private readonly getAllStmt: StatementSync

  constructor(db: DatabaseSync) {
    this.getStmt = db.prepare('SELECT value FROM settings WHERE key = ?;')
    this.setStmt = db.prepare(`
      INSERT INTO settings (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value;
    `)
    this.deleteStmt = db.prepare('DELETE FROM settings WHERE key = ?;')
    this.getAllStmt = db.prepare('SELECT key, value FROM settings ORDER BY key ASC;')
  }

  get<T = unknown>(key: string): T | null {
    const row = this.getStmt.get(key) as unknown as { value: string } | undefined
    if (!row) {
      return null
    }
    return JSON.parse(row.value) as T
  }

  set<T = unknown>(key: string, value: T): void {
    const serialized = JSON.stringify(value)
    if (serialized === undefined) {
      throw new Error(`Cannot serialize setting "${key}" to JSON`)
    }
    this.setStmt.run(key, serialized)
  }

  delete(key: string): void {
    this.deleteStmt.run(key)
  }

  getAll(): Record<string, unknown> {
    const rows = this.getAllStmt.all() as unknown as Array<{ key: string; value: string }>
    const out: Record<string, unknown> = {}
    for (const row of rows) {
      out[row.key] = JSON.parse(row.value) as unknown
    }
    return out
  }
}
