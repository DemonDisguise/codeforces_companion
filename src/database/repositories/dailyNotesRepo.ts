import type { DatabaseSync, StatementSync } from 'node:sqlite'
import { isValidLocalDateKey, MAX_REFLECTION_LENGTH, normalizeReflectionText } from '../../core'

export interface DailyNoteRecord {
  localDate: string
  reflection: string
  updatedAt: string
}

export class DailyNotesRepository {
  private readonly getStmt: StatementSync
  private readonly upsertStmt: StatementSync
  private readonly listAllStmt: StatementSync
  private readonly listDatesStmt: StatementSync

  constructor(db: DatabaseSync) {
    this.getStmt = db.prepare(
      'SELECT local_date, reflection, updated_at FROM daily_notes WHERE local_date = ?;'
    )
    this.upsertStmt = db.prepare(`
      INSERT INTO daily_notes (local_date, reflection, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(local_date) DO UPDATE SET
        reflection = excluded.reflection,
        updated_at = excluded.updated_at;
    `)
    this.listAllStmt = db.prepare(
      'SELECT local_date, reflection, updated_at FROM daily_notes ORDER BY local_date DESC;'
    )
    this.listDatesStmt = db.prepare('SELECT local_date FROM daily_notes ORDER BY local_date DESC;')
  }

  get(localDate: string): DailyNoteRecord | null {
    if (!isValidLocalDateKey(localDate)) {
      throw new Error(`Invalid local date key: "${localDate}"`)
    }
    const row = this.getStmt.get(localDate) as
      { local_date: string; reflection: string; updated_at: string } | undefined
    if (!row) {
      return null
    }
    return {
      localDate: row.local_date,
      reflection: row.reflection,
      updatedAt: row.updated_at
    }
  }

  set(
    localDate: string,
    reflection: string,
    updatedAt: string = new Date().toISOString()
  ): DailyNoteRecord {
    if (!isValidLocalDateKey(localDate)) {
      throw new Error(`Invalid local date key: "${localDate}"`)
    }
    if (typeof reflection !== 'string') {
      throw new Error('Reflection must be a string.')
    }
    const normalized = normalizeReflectionText(reflection)
    if (normalized.length > MAX_REFLECTION_LENGTH) {
      throw new Error(`Reflection exceeds maximum length of ${MAX_REFLECTION_LENGTH} characters.`)
    }
    this.upsertStmt.run(localDate, normalized, updatedAt)
    return {
      localDate,
      reflection: normalized,
      updatedAt
    }
  }

  getAll(): DailyNoteRecord[] {
    const rows = this.listAllStmt.all() as Array<{
      local_date: string
      reflection: string
      updated_at: string
    }>
    return rows.map((row) => ({
      localDate: row.local_date,
      reflection: row.reflection,
      updatedAt: row.updated_at
    }))
  }

  listDates(): string[] {
    const rows = this.listDatesStmt.all() as Array<{ local_date: string }>
    return rows.map((row) => row.local_date)
  }
}
