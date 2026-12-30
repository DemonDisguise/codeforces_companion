import type { DatabaseSync, StatementSync } from 'node:sqlite'
import type { CfApiClient, CfRatingChange, CfSubmission } from '../../api'
import { withTransaction } from '../connection'

/**
 * Sensible default page size for `user.status` pagination:
 * large enough to minimise throttled requests (2500 ms each),
 * small enough for responsive progress updates and cancellation.
 */
export const SUBMISSIONS_PAGE_SIZE = 100

export interface SubmissionSyncMeta {
  handle: string
  lastSyncedAt: string | null
  newestSubmissionId: number | null
}

export interface SubmissionStats {
  contestId: number
  problemIndex: string
  problemKey: string
  attempts: number
  solvedOnCf: boolean
  firstAcceptedTime: number | null
  firstAcceptedAt: string | null
  lastVerdict: string | null
  lastSubmissionId: number
  lastSubmissionTime: number
}

export interface SyncProgressInfo {
  handle: string
  page: number
  fetched: number
  inserted: number
}

export interface SyncSubmissionsOptions {
  handle: string
  pageSize?: number
  onProgress?: (progress: SyncProgressInfo) => void
  shouldCancel?: () => boolean
  nowFn?: () => number
}

export interface SyncSubmissionsResult {
  completed: boolean
  canceled: boolean
  handle: string
  pagesFetched: number
  fetchedCount: number
  insertedCount: number
  ignoredCount: number
  meta: SubmissionSyncMeta
}

export interface StoredRatingChange {
  contestId: number
  contestName: string
  rank: number
  oldRating: number
  newRating: number
  ratingUpdateTime: number
}

export interface RatingSummary {
  currentRating: number | null
  lastChange: StoredRatingChange | null
  totalContests: number
}

interface RawSyncMetaRow {
  handle: string
  last_synced_at: string | null
  newest_submission_id: number | null
}

interface RawRatingChangeRow {
  contest_id: number
  contest_name: string
  rank: number
  old_rating: number
  new_rating: number
  rating_update_time: number
}

interface RawStatsRow {
  contest_id: number
  problem_index: string
  attempts: number
  first_accepted_time: number | null
  last_submission_id: number
  last_submission_time: number
  last_verdict: string | null
}

export class SubmissionsRepository {
  private readonly db: DatabaseSync
  private readonly insertSubmissionStmt: StatementSync
  private readonly getMetaStmt: StatementSync
  private readonly upsertMetaStmt: StatementSync
  private readonly clearSubmissionsStmt: StatementSync
  private readonly clearMetaStmt: StatementSync
  private readonly clearRatingHistoryStmt: StatementSync
  private readonly clearIgnoresStmt: StatementSync
  private readonly insertRatingChangeStmt: StatementSync
  private readonly listRatingHistoryDescStmt: StatementSync
  private readonly countSubmissionsStmt: StatementSync
  private readonly upsertIgnoreStmt: StatementSync
  private readonly listIgnoresStmt: StatementSync
  private readonly listStatsStmt: StatementSync

  constructor(db: DatabaseSync) {
    this.db = db
    this.insertSubmissionStmt = db.prepare(`
      INSERT OR IGNORE INTO submissions (
        submission_id, contest_id, problem_index, verdict, creation_time,
        language, passed_test_count, time_ms, memory_bytes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?);
    `)
    this.getMetaStmt = db.prepare(
      'SELECT handle, last_synced_at, newest_submission_id FROM sync_meta WHERE id = 1;'
    )
    this.upsertMetaStmt = db.prepare(`
      INSERT INTO sync_meta (id, handle, last_synced_at, newest_submission_id)
      VALUES (1, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        handle = excluded.handle,
        last_synced_at = excluded.last_synced_at,
        newest_submission_id = excluded.newest_submission_id;
    `)
    this.clearSubmissionsStmt = db.prepare('DELETE FROM submissions;')
    this.clearMetaStmt = db.prepare('DELETE FROM sync_meta;')
    this.clearRatingHistoryStmt = db.prepare('DELETE FROM rating_history;')
    this.clearIgnoresStmt = db.prepare('DELETE FROM sync_suggestion_ignores;')
    this.insertRatingChangeStmt = db.prepare(`
      INSERT OR REPLACE INTO rating_history (
        contest_id, contest_name, rank, old_rating, new_rating, rating_update_time
      ) VALUES (?, ?, ?, ?, ?, ?);
    `)
    this.listRatingHistoryDescStmt = db.prepare(`
      SELECT contest_id, contest_name, rank, old_rating, new_rating, rating_update_time
      FROM rating_history
      ORDER BY rating_update_time DESC, contest_id DESC;
    `)
    this.countSubmissionsStmt = db.prepare('SELECT COUNT(*) AS count FROM submissions;')
    this.upsertIgnoreStmt = db.prepare(`
      INSERT INTO sync_suggestion_ignores (problem_key, ignored_at_submission_id, ignored_at)
      VALUES (?, ?, ?)
      ON CONFLICT(problem_key) DO UPDATE SET
        ignored_at_submission_id = excluded.ignored_at_submission_id,
        ignored_at = excluded.ignored_at;
    `)
    this.listIgnoresStmt = db.prepare(
      'SELECT problem_key, ignored_at_submission_id FROM sync_suggestion_ignores;'
    )
    this.listStatsStmt = db.prepare(`
      SELECT
        s.contest_id,
        s.problem_index,
        COUNT(*) AS attempts,
        MIN(CASE WHEN s.verdict = 'OK' THEN s.creation_time ELSE NULL END) AS first_accepted_time,
        MAX(s.submission_id) AS last_submission_id,
        MAX(s.creation_time) AS last_submission_time,
        (
          SELECT s2.verdict
          FROM submissions s2
          WHERE s2.contest_id = s.contest_id AND s2.problem_index = s.problem_index
          ORDER BY s2.creation_time DESC, s2.submission_id DESC
          LIMIT 1
        ) AS last_verdict
      FROM submissions s
      GROUP BY s.contest_id, s.problem_index;
    `)
  }

  getMeta(): SubmissionSyncMeta | null {
    const row = this.getMetaStmt.get() as unknown as RawSyncMetaRow | undefined
    if (!row) return null
    return {
      handle: row.handle,
      lastSyncedAt: row.last_synced_at,
      newestSubmissionId: row.newest_submission_id
    }
  }

  count(): number {
    const row = this.countSubmissionsStmt.get() as unknown as { count: number } | undefined
    return row?.count ?? 0
  }

  clearAllForHandleChange(newHandle: string | null): void {
    withTransaction(this.db, () => {
      this.clearSubmissionsStmt.run()
      this.clearRatingHistoryStmt.run()
      this.clearIgnoresStmt.run()
      if (newHandle && newHandle.trim().length > 0) {
        this.upsertMetaStmt.run(newHandle.trim(), null, null)
      } else {
        this.clearMetaStmt.run()
      }
    })
  }

  insertSubmissionsBatch(submissions: readonly CfSubmission[]): {
    inserted: number
    ignored: number
  } {
    let inserted = 0
    let ignored = 0
    withTransaction(this.db, () => {
      for (const sub of submissions) {
        // Ignore submissions lacking contest_id or problem_index (e.g. custom/gym without contest).
        if (sub.contestId === null || sub.problemIndex === null) {
          ignored += 1
          continue
        }
        const info = this.insertSubmissionStmt.run(
          sub.submissionId,
          sub.contestId,
          sub.problemIndex.trim().toUpperCase(),
          sub.verdict,
          sub.creationTime,
          sub.language,
          sub.passedTestCount,
          sub.timeMs,
          sub.memoryBytes
        )
        if (Number(info.changes) > 0) {
          inserted += 1
        }
      }
    })
    return { inserted, ignored }
  }

  setMeta(meta: SubmissionSyncMeta): void {
    this.upsertMetaStmt.run(meta.handle, meta.lastSyncedAt, meta.newestSubmissionId)
  }

  replaceRatingHistory(changes: readonly CfRatingChange[]): void {
    withTransaction(this.db, () => {
      this.clearRatingHistoryStmt.run()
      for (const change of changes) {
        this.insertRatingChangeStmt.run(
          change.contestId,
          change.contestName,
          change.rank,
          change.oldRating,
          change.newRating,
          change.ratingUpdateTime
        )
      }
    })
  }

  getRatingHistory(): StoredRatingChange[] {
    const rows = this.listRatingHistoryDescStmt.all() as unknown as RawRatingChangeRow[]
    return rows.map((row) => ({
      contestId: row.contest_id,
      contestName: row.contest_name,
      rank: row.rank,
      oldRating: row.old_rating,
      newRating: row.new_rating,
      ratingUpdateTime: row.rating_update_time
    }))
  }

  getRatingSummary(): RatingSummary {
    const history = this.getRatingHistory()
    const latest = history[0] ?? null
    return {
      currentRating: latest ? latest.newRating : null,
      lastChange: latest,
      totalContests: history.length
    }
  }

  ignoreSuggestion(problemKey: string, latestSubmissionId: number, ignoredAt?: string): void {
    this.upsertIgnoreStmt.run(problemKey, latestSubmissionId, ignoredAt ?? new Date().toISOString())
  }

  getIgnoredSubmissionMap(): Map<string, number> {
    const rows = this.listIgnoresStmt.all() as unknown as Array<{
      problem_key: string
      ignored_at_submission_id: number
    }>
    const map = new Map<string, number>()
    for (const row of rows) {
      map.set(row.problem_key, row.ignored_at_submission_id)
    }
    return map
  }

  getStatsByProblemKey(): Map<string, SubmissionStats> {
    const rows = this.listStatsStmt.all() as unknown as RawStatsRow[]
    const map = new Map<string, SubmissionStats>()
    for (const row of rows) {
      const idx = row.problem_index.trim().toUpperCase()
      const problemKey = `${row.contest_id}:${idx}`
      map.set(problemKey, {
        contestId: row.contest_id,
        problemIndex: idx,
        problemKey,
        attempts: row.attempts,
        solvedOnCf: row.first_accepted_time !== null,
        firstAcceptedTime: row.first_accepted_time,
        firstAcceptedAt:
          row.first_accepted_time !== null
            ? new Date(row.first_accepted_time * 1000).toISOString()
            : null,
        lastVerdict: row.last_verdict,
        lastSubmissionId: row.last_submission_id,
        lastSubmissionTime: row.last_submission_time
      })
    }
    return map
  }

  async syncFromClient(
    client: CfApiClient,
    options: SyncSubmissionsOptions
  ): Promise<SyncSubmissionsResult> {
    const handle = options.handle.trim()
    const pageSize = Math.max(1, options.pageSize ?? SUBMISSIONS_PAGE_SIZE)
    const nowFn = options.nowFn ?? (() => Date.now())

    const existingMeta = this.getMeta()
    let stopAtSubmissionId: number | null = null

    // If handle changed, replace stored submissions cleanly before syncing.
    if (existingMeta && existingMeta.handle.toLowerCase() !== handle.toLowerCase()) {
      this.clearAllForHandleChange(handle)
    } else if (existingMeta) {
      stopAtSubmissionId = existingMeta.newestSubmissionId
    } else {
      this.setMeta({ handle, lastSyncedAt: null, newestSubmissionId: null })
    }

    let page = 0
    let from = 1
    let fetchedCount = 0
    let insertedCount = 0
    let ignoredCount = 0
    let highestSeenId: number | null = stopAtSubmissionId
    let canceled = false

    while (true) {
      if (options.shouldCancel?.()) {
        canceled = true
        break
      }

      const rawPage = await client.getUserStatus(handle, { from, count: pageSize })
      page += 1
      fetchedCount += rawPage.length

      if (rawPage.length === 0) {
        break
      }

      const toInsert: CfSubmission[] = []
      let reachedKnown = false

      for (const sub of rawPage) {
        if (stopAtSubmissionId !== null && sub.submissionId <= stopAtSubmissionId) {
          reachedKnown = true
          break
        }
        if (highestSeenId === null || sub.submissionId > highestSeenId) {
          highestSeenId = sub.submissionId
        }
        toInsert.push(sub)
      }

      if (toInsert.length > 0) {
        const batchResult = this.insertSubmissionsBatch(toInsert)
        insertedCount += batchResult.inserted
        ignoredCount += batchResult.ignored
      }

      options.onProgress?.({
        handle,
        page,
        fetched: fetchedCount,
        inserted: insertedCount
      })

      if (options.shouldCancel?.()) {
        canceled = true
        break
      }

      if (reachedKnown || rawPage.length < pageSize) {
        break
      }

      from += rawPage.length
    }

    // Only advance newest_submission_id when the sync completes cleanly so a
    // cancelled initial sync resumes safely from page 1 without missing older pages.
    if (!canceled) {
      const syncedAt = new Date(nowFn()).toISOString()
      const finalMeta: SubmissionSyncMeta = {
        handle,
        lastSyncedAt: syncedAt,
        newestSubmissionId: highestSeenId
      }
      this.setMeta(finalMeta)
      return {
        completed: true,
        canceled: false,
        handle,
        pagesFetched: page,
        fetchedCount,
        insertedCount,
        ignoredCount,
        meta: finalMeta
      }
    }

    const currentMeta = this.getMeta() ?? {
      handle,
      lastSyncedAt: null,
      newestSubmissionId: stopAtSubmissionId
    }
    return {
      completed: false,
      canceled: true,
      handle,
      pagesFetched: page,
      fetchedCount,
      insertedCount,
      ignoredCount,
      meta: currentMeta
    }
  }
}
