import type { DatabaseSync, StatementSync } from 'node:sqlite'
import type { ProblemStatus } from './problemsRepo'

export type StatusHistoryReason = 'user' | 'import' | 'reconcile' | 'sync' | 'correction'

export interface StatusHistoryRecord {
  id: number
  problemId: number
  fromStatus: ProblemStatus | null
  toStatus: ProblemStatus
  at: string
  reason: StatusHistoryReason
  sessionId: number | null
}

export interface AppendStatusHistoryInput {
  problemId: number
  fromStatus?: ProblemStatus | null
  toStatus: ProblemStatus
  at?: string
  reason: StatusHistoryReason
  sessionId?: number | null
}

interface RawStatusHistoryRow {
  id: number
  problem_id: number
  from_status: ProblemStatus | null
  to_status: ProblemStatus
  at: string
  reason: StatusHistoryReason
  session_id: number | null
}

function mapRow(row: RawStatusHistoryRow): StatusHistoryRecord {
  return {
    id: row.id,
    problemId: row.problem_id,
    fromStatus: row.from_status,
    toStatus: row.to_status,
    at: row.at,
    reason: row.reason,
    sessionId: row.session_id
  }
}

export class StatusHistoryRepository {
  private readonly appendStmt: StatementSync
  private readonly listByProblemStmt: StatementSync

  constructor(db: DatabaseSync) {
    this.appendStmt = db.prepare(`
      INSERT INTO problem_status_history (
        problem_id, from_status, to_status, at, reason, session_id
      ) VALUES (?, ?, ?, ?, ?, ?)
      RETURNING *;
    `)

    this.listByProblemStmt = db.prepare(`
      SELECT * FROM problem_status_history
      WHERE problem_id = ?
      ORDER BY at ASC, id ASC;
    `)
  }

  append(input: AppendStatusHistoryInput): StatusHistoryRecord {
    const at = input.at ?? new Date().toISOString()
    const row = this.appendStmt.get(
      input.problemId,
      input.fromStatus ?? null,
      input.toStatus,
      at,
      input.reason,
      input.sessionId ?? null
    ) as unknown as RawStatusHistoryRow
    return mapRow(row)
  }

  listByProblem(problemId: number): StatusHistoryRecord[] {
    const rows = this.listByProblemStmt.all(problemId) as unknown as RawStatusHistoryRow[]
    return rows.map(mapRow)
  }
}
