import type { DatabaseSync, StatementSync } from 'node:sqlite'
import type { CfApiClient, CfProblem } from '../../api'
import { withTransaction } from '../connection'

export const CATALOGUE_CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000

export interface CatalogueEntry {
  contestId: number
  problemIndex: string
  name: string
  rating: number | null
  tags: string[]
}

export interface CatalogueMeta {
  fetchedAt: string
  count: number
}

export interface CatalogueSyncResult {
  synced: boolean
  skippedFresh: boolean
  meta: CatalogueMeta | null
}

interface RawCatalogueRow {
  contest_id: number
  problem_index: string
  name: string
  rating: number | null
  tags: string
}

interface RawCatalogueMetaRow {
  fetched_at: string
  count: number
}

function parseTagsJson(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (Array.isArray(parsed)) {
      return parsed.filter((item): item is string => typeof item === 'string')
    }
  } catch {
    // Ignore malformed JSON and fall back to empty tags.
  }
  return []
}

function mapCatalogueRow(row: RawCatalogueRow): CatalogueEntry {
  return {
    contestId: row.contest_id,
    problemIndex: row.problem_index,
    name: row.name,
    rating: row.rating,
    tags: parseTagsJson(row.tags)
  }
}

export class CatalogueRepository {
  private readonly db: DatabaseSync
  private readonly clearCatalogueStmt: StatementSync
  private readonly insertCatalogueStmt: StatementSync
  private readonly upsertMetaStmt: StatementSync
  private readonly getMetaStmt: StatementSync
  private readonly findByContestAndIndexStmt: StatementSync
  private readonly countStmt: StatementSync

  constructor(db: DatabaseSync) {
    this.db = db
    this.clearCatalogueStmt = db.prepare('DELETE FROM catalogue;')
    this.insertCatalogueStmt = db.prepare(`
      INSERT OR REPLACE INTO catalogue (contest_id, problem_index, name, rating, tags)
      VALUES (?, ?, ?, ?, ?);
    `)
    this.upsertMetaStmt = db.prepare(`
      INSERT INTO catalogue_meta (id, fetched_at, count)
      VALUES (1, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        fetched_at = excluded.fetched_at,
        count = excluded.count;
    `)
    this.getMetaStmt = db.prepare('SELECT fetched_at, count FROM catalogue_meta WHERE id = 1;')
    this.findByContestAndIndexStmt = db.prepare(
      'SELECT contest_id, problem_index, name, rating, tags FROM catalogue WHERE contest_id = ? AND problem_index = ?;'
    )
    this.countStmt = db.prepare('SELECT COUNT(*) AS count FROM catalogue;')
  }

  getMeta(): CatalogueMeta | null {
    const row = this.getMetaStmt.get() as unknown as RawCatalogueMetaRow | undefined
    if (!row) return null
    return {
      fetchedAt: row.fetched_at,
      count: row.count
    }
  }

  count(): number {
    const row = this.countStmt.get() as unknown as { count: number } | undefined
    return row?.count ?? 0
  }

  findByContestAndIndex(contestId: number, problemIndex: string): CatalogueEntry | null {
    const row = this.findByContestAndIndexStmt.get(
      contestId,
      problemIndex.trim().toUpperCase()
    ) as unknown as RawCatalogueRow | undefined
    return row ? mapCatalogueRow(row) : null
  }

  search(
    options: { query?: string; rating?: number | null; limit?: number } = {}
  ): CatalogueEntry[] {
    const limit = Math.min(Math.max(options.limit ?? 30, 1), 100)
    const clauses: string[] = []
    const params: (string | number)[] = []

    if (options.rating !== undefined && options.rating !== null) {
      clauses.push('rating = ?')
      params.push(options.rating)
    }

    const trimmed = options.query?.trim() ?? ''
    if (trimmed.length > 0) {
      const compact = trimmed.replace(/\s+/g, '')
      const idMatch = compact.match(/^(\d+)([A-Za-z][A-Za-z0-9]*)?$/)
      if (idMatch) {
        const contestNum = Number.parseInt(idMatch[1], 10)
        if (idMatch[2]) {
          clauses.push('(contest_id = ? AND problem_index LIKE ?)')
          params.push(contestNum, `${idMatch[2].toUpperCase()}%`)
        } else {
          clauses.push('(CAST(contest_id AS TEXT) LIKE ? OR LOWER(name) LIKE ?)')
          params.push(`${idMatch[1]}%`, `%${trimmed.toLowerCase()}%`)
        }
      } else {
        clauses.push('LOWER(name) LIKE ?')
        params.push(`%${trimmed.toLowerCase()}%`)
      }
    }

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
    params.push(limit)
    const rows = this.db
      .prepare(
        `SELECT contest_id, problem_index, name, rating, tags
         FROM catalogue
         ${whereSql}
         ORDER BY contest_id DESC, problem_index ASC
         LIMIT ?;`
      )
      .all(...params) as unknown as RawCatalogueRow[]
    return rows.map(mapCatalogueRow)
  }

  isCacheFresh(nowMs = Date.now(), maxAgeMs = CATALOGUE_CACHE_MAX_AGE_MS): boolean {
    const meta = this.getMeta()
    if (!meta) return false
    const fetchedMs = Date.parse(meta.fetchedAt)
    if (!Number.isFinite(fetchedMs)) return false
    const ageMs = nowMs - fetchedMs
    return ageMs >= 0 && ageMs < maxAgeMs
  }

  replaceCatalogue(problems: readonly CfProblem[], fetchedAt: string): CatalogueMeta {
    return withTransaction(this.db, () => {
      this.clearCatalogueStmt.run()
      const seen = new Set<string>()
      let inserted = 0
      for (const problem of problems) {
        const idx = problem.index.trim().toUpperCase()
        const key = `${problem.contestId}:${idx}`
        if (!seen.has(key)) {
          seen.add(key)
          inserted += 1
        }
        this.insertCatalogueStmt.run(
          problem.contestId,
          idx,
          problem.name,
          problem.rating ?? null,
          JSON.stringify(problem.tags)
        )
      }
      this.upsertMetaStmt.run(fetchedAt, inserted)
      return { fetchedAt, count: inserted }
    })
  }

  async syncFromClient(
    client: CfApiClient,
    options: { force?: boolean; nowFn?: () => number; maxAgeMs?: number } = {}
  ): Promise<CatalogueSyncResult> {
    const nowFn = options.nowFn ?? (() => Date.now())
    if (!options.force && this.isCacheFresh(nowFn(), options.maxAgeMs)) {
      return {
        synced: false,
        skippedFresh: true,
        meta: this.getMeta()
      }
    }

    const result = await client.getProblemsetProblems()
    const fetchedAt = new Date(nowFn()).toISOString()
    const meta = this.replaceCatalogue(result.problems, fetchedAt)
    return {
      synced: true,
      skippedFresh: false,
      meta
    }
  }
}
