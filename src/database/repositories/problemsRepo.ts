import type { DatabaseSync, StatementSync } from 'node:sqlite'
import { posix } from 'path'
import { compareProblemOrder } from '../../core'
import type {
  ProblemLibraryPayload,
  ProblemListFilter,
  ProblemListItem,
  ProblemStatus,
  ProblemStatusCounts
} from '../../shared/ipc'
import { withTransaction } from '../connection'

export type { ProblemListFilter, ProblemStatus }

export interface ProblemRecord {
  id: number
  key: string
  contestId: number | null
  idx: string | null
  name: string | null
  groupRating: number | null
  catalogueRating: number | null
  url: string | null
  status: ProblemStatus
  relPath: string | null
  firstAttemptedAt: string | null
  lastAttemptedAt: string | null
  solvedAt: string | null
  notes: string | null
  metadataSyncedAt: string | null
  createdAt: string
}

export interface UpsertProblemInput {
  key: string
  contestId?: number | null
  idx?: string | null
  name?: string | null
  groupRating?: number | null
  catalogueRating?: number | null
  url?: string | null
  status: ProblemStatus
  relPath?: string | null
  firstAttemptedAt?: string | null
  lastAttemptedAt?: string | null
  solvedAt?: string | null
  notes?: string | null
  metadataSyncedAt?: string | null
  createdAt?: string
}

interface RawProblemRow {
  id: number
  key: string
  contest_id: number | null
  idx: string | null
  name: string | null
  group_rating: number | null
  catalogue_rating: number | null
  url: string | null
  status: ProblemStatus
  rel_path: string | null
  first_attempted_at: string | null
  last_attempted_at: string | null
  solved_at: string | null
  notes: string | null
  metadata_synced_at: string | null
  created_at: string
  cat_name?: string | null
  cat_rating?: number | null
  cat_tags?: string | null
}

function parseCatalogueTags(raw: string | null | undefined): string[] {
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    if (Array.isArray(parsed)) {
      return parsed.filter((item): item is string => typeof item === 'string' && item.length > 0)
    }
  } catch {
    // Ignore malformed JSON.
  }
  return []
}

function mapProblemRow(row: RawProblemRow): ProblemRecord {
  return {
    id: row.id,
    key: row.key,
    contestId: row.contest_id,
    idx: row.idx,
    name: row.cat_name ?? row.name,
    groupRating: row.group_rating,
    catalogueRating: row.cat_rating ?? row.catalogue_rating,
    url: row.url,
    status: row.status,
    relPath: row.rel_path,
    firstAttemptedAt: row.first_attempted_at,
    lastAttemptedAt: row.last_attempted_at,
    solvedAt: row.solved_at,
    notes: row.notes,
    metadataSyncedAt: row.metadata_synced_at,
    createdAt: row.created_at
  }
}

function extractFolderFromRelPath(relPath: string | null): string | null {
  if (!relPath) {
    return null
  }
  const normalized = relPath.replace(/\\/g, '/')
  const dir = posix.dirname(normalized)
  return dir === '.' ? null : dir
}

export function toProblemListItem(
  row: ProblemRecord,
  tags: string[] = [],
  cfStats?: {
    attempts: number
    solvedOnCf: boolean
    firstAcceptedAt: string | null
    lastVerdict: string | null
  }
): ProblemListItem {
  const displayId =
    row.contestId !== null && row.idx !== null ? `${row.contestId}${row.idx}` : row.key
  return {
    id: row.id,
    key: row.key,
    displayId,
    contestId: row.contestId,
    idx: row.idx,
    name: row.name,
    groupRating: row.groupRating,
    catalogueRating: row.catalogueRating,
    status: row.status,
    relPath: row.relPath,
    folder: extractFolderFromRelPath(row.relPath),
    tags,
    createdAt: row.createdAt,
    cfAttempts: cfStats?.attempts ?? 0,
    cfSolvedOnCf: cfStats?.solvedOnCf ?? false,
    cfFirstAcceptedAt: cfStats?.firstAcceptedAt ?? null,
    cfLastVerdict: cfStats?.lastVerdict ?? null
  }
}

export class ProblemsRepository {
  private readonly db: DatabaseSync
  private readonly upsertStmt: StatementSync
  private readonly findByKeyStmt: StatementSync
  private readonly findByIdStmt: StatementSync
  private readonly findByStatusStmt: StatementSync
  private readonly findByRatingStmt: StatementSync
  private readonly listAllStmt: StatementSync
  private readonly deleteTagsStmt: StatementSync
  private readonly insertTagStmt: StatementSync
  private readonly getTagsStmt: StatementSync
  private readonly listAllTagsStmt: StatementSync
  private readonly countByStatusStmt: StatementSync
  private readonly listDistinctRatingsStmt: StatementSync
  private readonly listDistinctTagsStmt: StatementSync
  private readonly updateStatusAndPathStmt: StatementSync

  constructor(db: DatabaseSync) {
    this.db = db
    this.upsertStmt = db.prepare(`
      INSERT INTO problems (
        key, contest_id, idx, name, group_rating, catalogue_rating, url,
        status, rel_path, first_attempted_at, last_attempted_at, solved_at,
        notes, metadata_synced_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET
        contest_id = excluded.contest_id,
        idx = excluded.idx,
        name = COALESCE(excluded.name, problems.name),
        group_rating = COALESCE(excluded.group_rating, problems.group_rating),
        catalogue_rating = COALESCE(excluded.catalogue_rating, problems.catalogue_rating),
        url = COALESCE(excluded.url, problems.url),
        status = excluded.status,
        rel_path = COALESCE(excluded.rel_path, problems.rel_path),
        first_attempted_at = COALESCE(excluded.first_attempted_at, problems.first_attempted_at),
        last_attempted_at = COALESCE(excluded.last_attempted_at, problems.last_attempted_at),
        solved_at = COALESCE(excluded.solved_at, problems.solved_at),
        notes = COALESCE(excluded.notes, problems.notes),
        metadata_synced_at = COALESCE(excluded.metadata_synced_at, problems.metadata_synced_at)
      RETURNING *;
    `)

    this.findByKeyStmt = db.prepare('SELECT * FROM problems WHERE key = ?;')
    this.findByIdStmt = db.prepare('SELECT * FROM problems WHERE id = ?;')
    this.findByStatusStmt = db.prepare(
      'SELECT * FROM problems WHERE status = ? ORDER BY contest_id ASC, idx ASC, key ASC;'
    )
    this.findByRatingStmt = db.prepare(`
      SELECT p.*, cat.name AS cat_name, cat.rating AS cat_rating, cat.tags AS cat_tags
      FROM problems p
      LEFT JOIN catalogue cat
        ON cat.contest_id = p.contest_id AND cat.problem_index = UPPER(p.idx)
      WHERE COALESCE(cat.rating, p.catalogue_rating, p.group_rating) = ?
      ORDER BY p.contest_id ASC, p.idx ASC, p.key ASC;
    `)
    this.listAllStmt = db.prepare(`
      SELECT p.*, cat.name AS cat_name, cat.rating AS cat_rating, cat.tags AS cat_tags
      FROM problems p
      LEFT JOIN catalogue cat
        ON cat.contest_id = p.contest_id AND cat.problem_index = UPPER(p.idx)
      ORDER BY p.contest_id ASC, p.idx ASC, p.key ASC;
    `)
    this.deleteTagsStmt = db.prepare('DELETE FROM problem_tags WHERE problem_id = ?;')
    this.insertTagStmt = db.prepare(
      'INSERT OR IGNORE INTO problem_tags (problem_id, tag) VALUES (?, ?);'
    )
    this.getTagsStmt = db.prepare(
      'SELECT tag FROM problem_tags WHERE problem_id = ? ORDER BY tag ASC;'
    )
    this.listAllTagsStmt = db.prepare(
      'SELECT problem_id, tag FROM problem_tags ORDER BY problem_id ASC, tag ASC;'
    )
    this.countByStatusStmt = db.prepare(
      'SELECT status, COUNT(*) AS count FROM problems GROUP BY status;'
    )
    this.listDistinctRatingsStmt = db.prepare(`
      SELECT DISTINCT COALESCE(cat.rating, p.catalogue_rating, p.group_rating) AS rating
      FROM problems p
      LEFT JOIN catalogue cat
        ON cat.contest_id = p.contest_id AND cat.problem_index = UPPER(p.idx)
      WHERE COALESCE(cat.rating, p.catalogue_rating, p.group_rating) IS NOT NULL
      ORDER BY rating ASC;
    `)
    this.listDistinctTagsStmt = db.prepare(
      'SELECT DISTINCT tag FROM problem_tags ORDER BY tag ASC;'
    )
    this.updateStatusAndPathStmt = db.prepare(`
      UPDATE problems
      SET
        status = ?,
        rel_path = ?,
        solved_at = COALESCE(?, solved_at)
      WHERE id = ?
      RETURNING *;
    `)
  }

  upsertByKey(input: UpsertProblemInput): ProblemRecord {
    const createdAt = input.createdAt ?? new Date().toISOString()
    const row = this.upsertStmt.get(
      input.key,
      input.contestId ?? null,
      input.idx ?? null,
      input.name ?? null,
      input.groupRating ?? null,
      input.catalogueRating ?? null,
      input.url ?? null,
      input.status,
      input.relPath ?? null,
      input.firstAttemptedAt ?? null,
      input.lastAttemptedAt ?? null,
      input.solvedAt ?? null,
      input.notes ?? null,
      input.metadataSyncedAt ?? null,
      createdAt
    ) as unknown as RawProblemRow
    return mapProblemRow(row)
  }

  findByKey(key: string): ProblemRecord | null {
    const row = this.findByKeyStmt.get(key) as unknown as RawProblemRow | undefined
    return row ? mapProblemRow(row) : null
  }

  findById(id: number): ProblemRecord | null {
    const row = this.findByIdStmt.get(id) as unknown as RawProblemRow | undefined
    return row ? mapProblemRow(row) : null
  }

  findByStatus(status: ProblemStatus): ProblemRecord[] {
    const rows = this.findByStatusStmt.all(status) as unknown as RawProblemRow[]
    return rows.map(mapProblemRow)
  }

  findByRating(rating: number): ProblemRecord[] {
    const rows = this.findByRatingStmt.all(rating) as unknown as RawProblemRow[]
    return rows.map(mapProblemRow)
  }

  private queryRawWithCatalogue(filter: ProblemListFilter = {}): RawProblemRow[] {
    const conditions: string[] = []
    const params: Array<string | number> = []

    if (filter.status) {
      conditions.push('p.status = ?')
      params.push(filter.status)
    }
    if (filter.rating !== undefined) {
      conditions.push('COALESCE(cat.rating, p.catalogue_rating, p.group_rating) = ?')
      params.push(filter.rating)
    }
    if (filter.search && filter.search.trim().length > 0) {
      const needle = `%${filter.search.trim()}%`
      conditions.push(
        "(p.key LIKE ? OR (CAST(p.contest_id AS TEXT) || COALESCE(p.idx, '')) LIKE ? OR COALESCE(cat.name, p.name) LIKE ? OR p.rel_path LIKE ?)"
      )
      params.push(needle, needle, needle, needle)
    }

    const rows =
      conditions.length === 0
        ? (this.listAllStmt.all() as unknown as RawProblemRow[])
        : (this.db
            .prepare(
              `SELECT p.*, cat.name AS cat_name, cat.rating AS cat_rating, cat.tags AS cat_tags
               FROM problems p
               LEFT JOIN catalogue cat
                 ON cat.contest_id = p.contest_id AND cat.problem_index = UPPER(p.idx)
               WHERE ${conditions.join(' AND ')};`
            )
            .all(...params) as unknown as RawProblemRow[])

    if (filter.tag && filter.tag.trim().length > 0) {
      const targetTag = filter.tag.trim()
      return rows.filter((row) => {
        const catTags = parseCatalogueTags(row.cat_tags)
        if (catTags.includes(targetTag)) return true
        return this.getTags(row.id).includes(targetTag)
      })
    }

    return rows
  }

  list(filter: ProblemListFilter = {}): ProblemRecord[] {
    return this.queryRawWithCatalogue(filter).map(mapProblemRow).sort(compareProblemOrder)
  }

  getLibrary(filter: ProblemListFilter = {}): ProblemLibraryPayload {
    const rawRows = this.queryRawWithCatalogue(filter)
    const records = rawRows.map(mapProblemRow).sort(compareProblemOrder)
    const catTagsByProblem = new Map<number, string[]>()
    for (const row of rawRows) {
      const parsed = parseCatalogueTags(row.cat_tags)
      if (parsed.length > 0) {
        catTagsByProblem.set(row.id, parsed)
      }
    }

    const tagsByProblem = new Map<number, string[]>()
    const tagRows = this.listAllTagsStmt.all() as unknown as Array<{
      problem_id: number
      tag: string
    }>
    for (const row of tagRows) {
      const existing = tagsByProblem.get(row.problem_id)
      if (existing) {
        existing.push(row.tag)
      } else {
        tagsByProblem.set(row.problem_id, [row.tag])
      }
    }

    const allTagSet = new Set<string>()
    for (const row of this.listAllStmt.all() as unknown as RawProblemRow[]) {
      for (const tag of parseCatalogueTags(row.cat_tags)) {
        allTagSet.add(tag)
      }
    }
    for (const tRow of this.listDistinctTagsStmt.all() as unknown as Array<{ tag: string }>) {
      allTagSet.add(tRow.tag)
    }

    const counts: ProblemStatusCounts = {
      all: 0,
      todo: 0,
      attempted: 0,
      later: 0,
      solved: 0,
      unreviewed: 0
    }
    const statusRows = this.countByStatusStmt.all() as unknown as Array<{
      status: ProblemStatus
      count: number
    }>
    for (const row of statusRows) {
      counts[row.status] = row.count
      counts.all += row.count
    }

    const ratingRows = this.listDistinctRatingsStmt.all() as unknown as Array<{ rating: number }>

    const cfStatsByKey = this.loadCfStatsMap()

    return {
      problems: records.map((record) => {
        const merged = Array.from(
          new Set([
            ...(tagsByProblem.get(record.id) ?? []),
            ...(catTagsByProblem.get(record.id) ?? [])
          ])
        ).sort()
        const cfKey =
          record.contestId !== null && record.idx !== null
            ? `${record.contestId}:${record.idx.trim().toUpperCase()}`
            : null
        return toProblemListItem(record, merged, cfKey ? cfStatsByKey.get(cfKey) : undefined)
      }),
      counts,
      availableRatings: ratingRows.map((r) => r.rating),
      availableTags: Array.from(allTagSet).sort()
    }
  }

  private loadCfStatsMap(): Map<
    string,
    {
      attempts: number
      solvedOnCf: boolean
      firstAcceptedAt: string | null
      lastVerdict: string | null
    }
  > {
    const map = new Map<
      string,
      {
        attempts: number
        solvedOnCf: boolean
        firstAcceptedAt: string | null
        lastVerdict: string | null
      }
    >()
    const tableExists = this.db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'submissions';")
      .get()
    if (!tableExists) {
      return map
    }
    const rows = this.db
      .prepare(
        `SELECT
          s.contest_id,
          s.problem_index,
          COUNT(*) AS attempts,
          MIN(CASE WHEN s.verdict = 'OK' THEN s.creation_time ELSE NULL END) AS first_accepted_time,
          (
            SELECT s2.verdict
            FROM submissions s2
            WHERE s2.contest_id = s.contest_id AND s2.problem_index = s.problem_index
            ORDER BY s2.creation_time DESC, s2.submission_id DESC
            LIMIT 1
          ) AS last_verdict
        FROM submissions s
        GROUP BY s.contest_id, s.problem_index;`
      )
      .all() as unknown as Array<{
      contest_id: number
      problem_index: string
      attempts: number
      first_accepted_time: number | null
      last_verdict: string | null
    }>
    for (const row of rows) {
      const key = `${row.contest_id}:${row.problem_index.trim().toUpperCase()}`
      map.set(key, {
        attempts: row.attempts,
        solvedOnCf: row.first_accepted_time !== null,
        firstAcceptedAt:
          row.first_accepted_time !== null
            ? new Date(row.first_accepted_time * 1000).toISOString()
            : null,
        lastVerdict: row.last_verdict
      })
    }
    return map
  }

  replaceTags(problemId: number, tags: readonly string[]): void {
    withTransaction(this.db, () => {
      this.deleteTagsStmt.run(problemId)
      for (const rawTag of tags) {
        const tag = rawTag.trim()
        if (tag.length > 0) {
          this.insertTagStmt.run(problemId, tag)
        }
      }
    })
  }

  getTags(problemId: number): string[] {
    const rows = this.getTagsStmt.all(problemId) as unknown as Array<{ tag: string }>
    return rows.map((row) => row.tag)
  }

  updateStatusAndPath(input: {
    id: number
    status: ProblemStatus
    relPath: string | null
    solvedAt?: string | null
  }): ProblemRecord {
    const row = this.updateStatusAndPathStmt.get(
      input.status,
      input.relPath,
      input.solvedAt ?? null,
      input.id
    ) as unknown as RawProblemRow
    return mapProblemRow(row)
  }
}
