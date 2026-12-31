import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CfApiClient, formatCfApiError } from '../src/api'
import {
  applyProblemStatusChange,
  BUILTIN_MIGRATIONS,
  closeDatabase,
  getWorkspaceSyncSuggestions,
  initializeDatabase,
  openDatabase,
  runMigrations
} from '../src/database'
import { readGlobalCfHandle, writeGlobalCfHandle } from '../src/main/settings'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  })
}

function makeSub(
  id: number,
  contestId: number | undefined,
  index: string | undefined,
  verdict: string | undefined,
  creationTimeSeconds: number
): Record<string, unknown> {
  const problem: Record<string, unknown> = {}
  if (contestId !== undefined) problem.contestId = contestId
  if (index !== undefined) problem.index = index
  return {
    id,
    creationTimeSeconds,
    problem,
    verdict,
    programmingLanguage: 'Python 3',
    passedTestCount: verdict === 'OK' ? 10 : 2,
    timeConsumedMillis: 46,
    memoryConsumedBytes: 102400
  }
}

const tempDirs: string[] = []
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})

describe('Handle (user.info) & global settings', () => {
  it('handles valid rated user, unrated user, unknown handle, offline, and rate limit', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          status: 'OK',
          result: [
            { handle: 'Tourist', rating: 3800, maxRating: 3900, rank: 'legendary grandmaster' }
          ]
        })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          status: 'OK',
          result: [{ handle: 'NewCoder' }]
        })
      )
      .mockResolvedValueOnce(
        jsonResponse({ status: 'FAILED', comment: 'handles: User with handle nope not found' })
      )
      .mockRejectedValueOnce(new Error('fetch failed'))
      .mockResolvedValueOnce(jsonResponse({ status: 'FAILED', comment: 'Call limit exceeded' }))
      .mockResolvedValueOnce(jsonResponse({ status: 'FAILED', comment: 'Call limit exceeded' }))

    const client = new CfApiClient({
      fetchFn,
      sleepFn: async () => undefined
    })

    const rated = await client.getUserInfo('tourist')
    expect(rated).toEqual({
      handle: 'Tourist',
      rating: 3800,
      maxRating: 3900,
      rank: 'legendary grandmaster',
      maxRank: null
    })

    const unrated = await client.getUserInfo('newcoder')
    expect(unrated).toEqual({
      handle: 'NewCoder',
      rating: null,
      maxRating: null,
      rank: null,
      maxRank: null
    })

    await expect(client.getUserInfo('nope')).rejects.toSatisfy((err: unknown) => {
      return formatCfApiError(err, { handle: 'nope' }).includes('was not found')
    })

    await expect(client.getUserInfo('offline_user')).rejects.toSatisfy((err: unknown) => {
      return formatCfApiError(err).toLowerCase().includes('offline')
    })

    await expect(client.getUserInfo('limited_user')).rejects.toSatisfy((err: unknown) => {
      return formatCfApiError(err).toLowerCase().includes('rate limit')
    })
  })

  it('stores cfHandle globally in userData/settings.json', async () => {
    const userData = makeTempDir('cf-settings-')
    expect(await readGlobalCfHandle(userData)).toBeNull()
    await writeGlobalCfHandle(userData, 'Tourist')
    expect(await readGlobalCfHandle(userData)).toBe('Tourist')
    await writeGlobalCfHandle(userData, null)
    expect(await readGlobalCfHandle(userData)).toBeNull()
  })
})

describe('Submissions sync (pagination, incremental, cancel/resume, no duplicates, handle change)', () => {
  it('pages through full history, ignores submissions missing contestId/index, and avoids duplicates', async () => {
    const ctx = await initializeDatabase(':memory:')
    try {
      const fetchFn = vi
        .fn()
        .mockResolvedValueOnce(
          jsonResponse({
            status: 'OK',
            result: [
              makeSub(300, 4, 'A', 'OK', 1700000300),
              makeSub(299, undefined, 'A', 'OK', 1700000299),
              makeSub(298, 4, 'A', 'WRONG_ANSWER', 1700000298)
            ]
          })
        )
        .mockResolvedValueOnce(
          jsonResponse({
            status: 'OK',
            result: [
              makeSub(297, 1, 'A', 'OK', 1700000297),
              makeSub(296, 1, undefined, 'WRONG_ANSWER', 1700000296)
            ]
          })
        )

      const client = new CfApiClient({ fetchFn, sleepFn: async () => undefined })
      const pages: number[] = []
      const res = await ctx.submissions.syncFromClient(client, {
        handle: 'Alice',
        pageSize: 3,
        onProgress: (p) => pages.push(p.page)
      })

      expect(res.completed).toBe(true)
      expect(res.pagesFetched).toBe(2)
      expect(res.insertedCount).toBe(3)
      expect(res.ignoredCount).toBe(2)
      expect(pages).toEqual([1, 2])
      expect(ctx.submissions.count()).toBe(3)
      expect(ctx.submissions.getMeta()?.newestSubmissionId).toBe(300)

      // Incremental sync stops immediately at known newest_submission_id = 300
      const incFetch = vi.fn().mockResolvedValueOnce(
        jsonResponse({
          status: 'OK',
          result: [makeSub(301, 2, 'A', 'OK', 1700000400), makeSub(300, 4, 'A', 'OK', 1700000300)]
        })
      )
      const incClient = new CfApiClient({ fetchFn: incFetch, sleepFn: async () => undefined })
      const incRes = await ctx.submissions.syncFromClient(incClient, {
        handle: 'Alice',
        pageSize: 3
      })
      expect(incRes.completed).toBe(true)
      expect(incRes.insertedCount).toBe(1)
      expect(ctx.submissions.count()).toBe(4)
      expect(ctx.submissions.getMeta()?.newestSubmissionId).toBe(301)

      // Re-inserting same submissions produces no duplicates
      const dup = ctx.submissions.insertSubmissionsBatch([
        {
          submissionId: 300,
          contestId: 4,
          problemIndex: 'A',
          verdict: 'OK',
          creationTime: 1700000300,
          language: 'Python 3',
          passedTestCount: 10,
          timeMs: 46,
          memoryBytes: 102400
        }
      ])
      expect(dup.inserted).toBe(0)
      expect(ctx.submissions.count()).toBe(4)
    } finally {
      ctx.close()
    }
  })

  it('cancels safely mid-sync and resumes without losing older pages', async () => {
    const ctx = await initializeDatabase(':memory:')
    try {
      let cancelFlag = false
      const firstFetch = vi.fn().mockResolvedValueOnce(
        jsonResponse({
          status: 'OK',
          result: [
            makeSub(200, 10, 'A', 'OK', 1700000200),
            makeSub(199, 10, 'A', 'WRONG_ANSWER', 1700000199)
          ]
        })
      )
      const client1 = new CfApiClient({ fetchFn: firstFetch, sleepFn: async () => undefined })
      const canceledRes = await ctx.submissions.syncFromClient(client1, {
        handle: 'Bob',
        pageSize: 2,
        onProgress: () => {
          cancelFlag = true
        },
        shouldCancel: () => cancelFlag
      })

      expect(canceledRes.canceled).toBe(true)
      expect(canceledRes.completed).toBe(false)
      expect(ctx.submissions.count()).toBe(2)
      // newest_submission_id must stay null so next sync fetches older pages too
      expect(ctx.submissions.getMeta()?.newestSubmissionId).toBeNull()

      const resumeFetch = vi
        .fn()
        .mockResolvedValueOnce(
          jsonResponse({
            status: 'OK',
            result: [
              makeSub(200, 10, 'A', 'OK', 1700000200),
              makeSub(199, 10, 'A', 'WRONG_ANSWER', 1700000199)
            ]
          })
        )
        .mockResolvedValueOnce(
          jsonResponse({
            status: 'OK',
            result: [makeSub(198, 10, 'B', 'OK', 1700000198)]
          })
        )
      const client2 = new CfApiClient({ fetchFn: resumeFetch, sleepFn: async () => undefined })
      const resumed = await ctx.submissions.syncFromClient(client2, {
        handle: 'Bob',
        pageSize: 2
      })
      expect(resumed.completed).toBe(true)
      expect(resumed.insertedCount).toBe(1)
      expect(ctx.submissions.count()).toBe(3)
      expect(ctx.submissions.getMeta()?.newestSubmissionId).toBe(200)
    } finally {
      ctx.close()
    }
  })

  it('replaces stored submissions and rating history when handle changes', async () => {
    const ctx = await initializeDatabase(':memory:')
    try {
      ctx.submissions.setMeta({
        handle: 'Alice',
        lastSyncedAt: '2026-01-01T00:00:00Z',
        newestSubmissionId: 100
      })
      ctx.submissions.insertSubmissionsBatch([
        {
          submissionId: 100,
          contestId: 4,
          problemIndex: 'A',
          verdict: 'OK',
          creationTime: 1700000100,
          language: 'Python 3',
          passedTestCount: 5,
          timeMs: 10,
          memoryBytes: 1024
        }
      ])
      ctx.submissions.replaceRatingHistory([
        {
          contestId: 1000,
          contestName: 'Round 1',
          rank: 50,
          oldRating: 1200,
          newRating: 1350,
          ratingUpdateTime: 1700000100
        }
      ])
      expect(ctx.submissions.count()).toBe(1)
      expect(ctx.submissions.getRatingSummary().currentRating).toBe(1350)

      const fetchFn = vi
        .fn()
        .mockResolvedValueOnce(
          jsonResponse({ status: 'OK', result: [makeSub(500, 1, 'A', 'OK', 1700000500)] })
        )
      const client = new CfApiClient({ fetchFn, sleepFn: async () => undefined })
      await ctx.submissions.syncFromClient(client, { handle: 'Charlie', pageSize: 10 })

      expect(ctx.submissions.count()).toBe(1)
      expect(ctx.submissions.getMeta()?.handle).toBe('Charlie')
      expect(ctx.submissions.getRatingSummary().currentRating).toBeNull()
    } finally {
      ctx.close()
    }
  })
})

describe('Migration 003 on a copy with pre-migration backup', () => {
  it('upgrades a v2 database file to v3 and writes a backup first', async () => {
    const tempDir = makeTempDir('cf-mig003-')
    const dbPath = path.join(tempDir, 'workspace.db')
    const backupsDir = path.join(tempDir, 'backups')
    const migDir = path.join(tempDir, 'migs-v2')
    mkdirSync(migDir, { recursive: true })

    for (const m of BUILTIN_MIGRATIONS.filter((x) => x.version <= 2)) {
      writeFileSync(path.join(migDir, `00${m.version}_${m.name}.sql`), m.sql, 'utf8')
    }

    // Create v2 DB
    const dbV2 = openDatabase(dbPath)
    await runMigrations(dbV2, { dbPath, migrationsDir: migDir, backupsDir })
    closeDatabase(dbV2)

    // Migrate to v3+ using built-in migrations
    const dbV3 = openDatabase(dbPath)
    try {
      const result = await runMigrations(dbV3, { dbPath, backupsDir })
      expect(result.appliedVersions).toEqual([3, 4, 5, 6, 7])
      expect(result.currentVersion).toBe(7)
      expect(result.backupPath).not.toBeNull()
      expect(existsSync(result.backupPath!)).toBe(true)
      expect(readdirSync(backupsDir).some((f) => f.includes('v2-to-v7'))).toBe(true)
    } finally {
      closeDatabase(dbV3)
    }
  })
})

describe('Sync suggestions (rules a, b, c), ignore-until-newer, and move engine apply', () => {
  it('computes rules a, b, and c and hides ignored items until a newer submission arrives', async () => {
    const ctx = await initializeDatabase(':memory:')
    try {
      const pSolved = ctx.problems.upsertByKey({
        key: '4:A',
        contestId: 4,
        idx: 'A',
        groupRating: 800,
        status: 'todo'
      })
      ctx.problems.upsertByKey({
        key: '1:A',
        contestId: 1,
        idx: 'A',
        groupRating: 1000,
        status: 'unreviewed'
      })
      ctx.problems.upsertByKey({
        key: '2:A',
        contestId: 2,
        idx: 'A',
        groupRating: 800,
        status: 'solved'
      })

      ctx.submissions.insertSubmissionsBatch([
        {
          submissionId: 10,
          contestId: 4,
          problemIndex: 'A',
          verdict: 'OK',
          creationTime: 1700000010,
          language: 'Python 3',
          passedTestCount: 10,
          timeMs: 10,
          memoryBytes: 1024
        },
        {
          submissionId: 11,
          contestId: 1,
          problemIndex: 'A',
          verdict: 'WRONG_ANSWER',
          creationTime: 1700000011,
          language: 'Python 3',
          passedTestCount: 2,
          timeMs: 10,
          memoryBytes: 1024
        }
      ])

      const suggestions = getWorkspaceSyncSuggestions(ctx.problems, ctx.submissions)
      expect(suggestions.find((s) => s.problemKey === '4:A')?.kind).toBe('suggest_solved')
      expect(suggestions.find((s) => s.problemKey === '1:A')?.kind).toBe('suggest_attempted')
      expect(suggestions.find((s) => s.problemKey === '2:A')?.kind).toBe('solved_no_ok_note')

      // Library read-time enrichment includes attempts & solvedOnCf
      const lib = ctx.problems.getLibrary()
      const lib4A = lib.problems.find((p) => p.id === pSolved.id)!
      expect(lib4A.cfAttempts).toBe(1)
      expect(lib4A.cfSolvedOnCf).toBe(true)

      // Ignore 1:A at submission 11 -> disappears
      ctx.submissions.ignoreSuggestion('1:A', 11)
      expect(
        getWorkspaceSyncSuggestions(ctx.problems, ctx.submissions).find(
          (s) => s.problemKey === '1:A'
        )
      ).toBeUndefined()

      // Newer submission 12 arrives for 1:A -> reappears
      ctx.submissions.insertSubmissionsBatch([
        {
          submissionId: 12,
          contestId: 1,
          problemIndex: 'A',
          verdict: 'TIME_LIMIT_EXCEEDED',
          creationTime: 1700000012,
          language: 'Python 3',
          passedTestCount: 3,
          timeMs: 2000,
          memoryBytes: 1024
        }
      ])
      expect(
        getWorkspaceSyncSuggestions(ctx.problems, ctx.submissions).find(
          (s) => s.problemKey === '1:A'
        )?.kind
      ).toBe('suggest_attempted')
    } finally {
      ctx.close()
    }
  })

  it('applies a suggestion through the move engine (physical move + journal + history)', async () => {
    const workspace = makeTempDir('cf-apply-move-')
    mkdirSync(path.join(workspace, 'r_800', 'todo'), { recursive: true })
    const srcFile = path.join(workspace, 'r_800', 'todo', '4a.py')
    const dstFile = path.join(workspace, 'r_800', '4a.py')
    writeFileSync(srcFile, 'print("YES")\n', 'utf8')

    const ctx = await initializeDatabase(':memory:')
    try {
      const problem = ctx.problems.upsertByKey({
        key: '4:A',
        contestId: 4,
        idx: 'A',
        groupRating: 800,
        status: 'todo',
        relPath: 'r_800/todo/4a.py'
      })

      const applyRes = await applyProblemStatusChange(
        {
          db: ctx.db,
          problemsRepo: ctx.problems,
          statusHistoryRepo: ctx.statusHistory,
          operationJournalRepo: ctx.operationJournal,
          workspacePath: workspace
        },
        { problemId: problem.id, toStatus: 'solved' }
      )

      expect(applyRes.ok).toBe(true)
      expect(existsSync(srcFile)).toBe(false)
      expect(existsSync(dstFile)).toBe(true)
      expect(ctx.problems.findById(problem.id)?.status).toBe('solved')
      expect(ctx.statusHistory.listByProblem(problem.id)).toHaveLength(1)
    } finally {
      ctx.close()
    }
  })
})
