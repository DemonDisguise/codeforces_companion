import type { DatabaseSync, StatementSync } from 'node:sqlite'

export type OperationJournalState = 'pending' | 'done' | 'failed'

export interface OperationJournalRecord {
  id: number
  kind: string
  source: string
  destination: string
  state: OperationJournalState
  error: string | null
  createdAt: string
  finishedAt: string | null
}

interface RawOperationJournalRow {
  id: number
  kind: string
  source: string
  destination: string
  state: OperationJournalState
  error: string | null
  created_at: string
  finished_at: string | null
}

function mapRow(row: RawOperationJournalRow): OperationJournalRecord {
  return {
    id: row.id,
    kind: row.kind,
    source: row.source,
    destination: row.destination,
    state: row.state,
    error: row.error,
    createdAt: row.created_at,
    finishedAt: row.finished_at
  }
}

export class OperationJournalRepository {
  private readonly insertStmt: StatementSync
  private readonly markDoneStmt: StatementSync
  private readonly markFailedStmt: StatementSync
  private readonly listPendingStmt: StatementSync
  private readonly listAllStmt: StatementSync

  constructor(db: DatabaseSync) {
    this.insertStmt = db.prepare(`
      INSERT INTO operation_journal (kind, source, destination, state, error, created_at, finished_at)
      VALUES (?, ?, ?, 'pending', NULL, ?, NULL)
      RETURNING *;
    `)

    this.markDoneStmt = db.prepare(`
      UPDATE operation_journal
      SET state = 'done', error = NULL, finished_at = ?
      WHERE id = ?
      RETURNING *;
    `)

    this.markFailedStmt = db.prepare(`
      UPDATE operation_journal
      SET state = 'failed', error = ?, finished_at = ?
      WHERE id = ?
      RETURNING *;
    `)

    this.listPendingStmt = db.prepare(`
      SELECT * FROM operation_journal
      WHERE state = 'pending'
      ORDER BY id ASC;
    `)

    this.listAllStmt = db.prepare(`
      SELECT * FROM operation_journal
      ORDER BY id ASC;
    `)
  }

  createPending(input: {
    kind: string
    source: string
    destination: string
    createdAt?: string
  }): OperationJournalRecord {
    const createdAt = input.createdAt ?? new Date().toISOString()
    const row = this.insertStmt.get(
      input.kind,
      input.source,
      input.destination,
      createdAt
    ) as unknown as RawOperationJournalRow
    return mapRow(row)
  }

  markDone(id: number, finishedAt: string = new Date().toISOString()): OperationJournalRecord {
    const row = this.markDoneStmt.get(finishedAt, id) as unknown as RawOperationJournalRow
    return mapRow(row)
  }

  markFailed(
    id: number,
    error: string,
    finishedAt: string = new Date().toISOString()
  ): OperationJournalRecord {
    const row = this.markFailedStmt.get(error, finishedAt, id) as unknown as RawOperationJournalRow
    return mapRow(row)
  }

  listPending(): OperationJournalRecord[] {
    const rows = this.listPendingStmt.all() as unknown as RawOperationJournalRow[]
    return rows.map(mapRow)
  }

  listAll(): OperationJournalRecord[] {
    const rows = this.listAllStmt.all() as unknown as RawOperationJournalRow[]
    return rows.map(mapRow)
  }
}
