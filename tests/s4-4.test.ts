import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  BUILTIN_MIGRATIONS,
  closeDatabase,
  dismissAttemptedProblem,
  getDashboardSummary,
  initializeDatabase,
  openDatabase,
  ProblemsRepository,
  runMigrations,
  SessionsRepository
} from '../src/database'
import { writeFile } from 'node:fs/promises'

const tempDirs: string[] = []

async function createTempDir(prefix = 'cf-companion-s44-'): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function seedProblem(
  problems: ProblemsRepository,
  input: {
    key: string
    contestId: number
    idx: string
    groupRating: number
    status: 'todo' | 'attempted' | 'later' | 'solved'
    relPath?: string | null
  }
): number {
  const record = problems.upsertByKey({
    key: input.key,
    contestId: input.contestId,
    idx: input.idx,
    groupRating: input.groupRating,
    status: input.status,
    relPath: input.relPath ?? null,
    solvedAt: input.status === 'solved' ? '2026-12-20T10:00:00.000Z' : null
  })
  return record.id
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('S4.4 dashboard summary, dismissal, migration 006, and recovery', () => {
  it('computes stats, streak edge cases, todo counts, and unfinished session summary', async () => {
    const dir = await createTempDir()
    const dbPath = path.join(dir, 'companion.db')
    const ctx = await initializeDatabase(dbPath)
    try {
      const p1 = seedProblem(ctx.problems, {
        key: '1000:A',
        contestId: 1000,
        idx: 'A',
        groupRating: 800,
        status: 'todo'
      })
      const p2 = seedProblem(ctx.problems, {
        key: '1000:B',
        contestId: 1000,
        idx: 'B',
        groupRating: 800,
        status: 'todo'
      })
      const p3 = seedProblem(ctx.problems, {
        key: '1200:A',
        contestId: 1200,
        idx: 'A',
        groupRating: 1200,
        status: 'todo'
      })
      const p4 = seedProblem(ctx.problems, {
        key: '1200:B',
        contestId: 1200,
        idx: 'B',
        groupRating: 1200,
        status: 'todo'
      })
      // Enrich p3 with catalogue rating 1400 to confirm COALESCE(catalogue, group_rating).
      ctx.db
        .prepare(
          `INSERT INTO catalogue (contest_id, problem_index, name, rating, tags)
           VALUES (1200, 'A', 'Catalogue Named', 1400, '["greedy"]');`
        )
        .run()

      // Day 1 (2026-12-26 UTC): solved p1, active 20m.
      let nowMs = Date.parse('2026-12-26T10:00:00.000Z')
      const sessions = new SessionsRepository(ctx.db, () => nowMs)
      const s1 = sessions.startSession({ problemIds: [p1] })
      nowMs += 20 * 60_000
      sessions.recordOutcome(s1.session.id, 'solved')
      sessions.finishSession(s1.session.id)

      // Day 2 (2026-12-27 UTC): attempted p2, active 15m.
      nowMs = Date.parse('2026-12-27T11:00:00.000Z')
      const s2 = sessions.startSession({ problemIds: [p2] })
      nowMs += 15 * 60_000
      sessions.recordOutcome(s2.session.id, 'attempted')
      sessions.finishSession(s2.session.id)

      // Day 3 (2026-12-28 UTC): unfinished session with p3 solved (10m) and p4 pending (5m).
      nowMs = Date.parse('2026-12-28T09:00:00.000Z')
      const s3 = sessions.startSession({ problemIds: [p3, p4] })
      nowMs += 10 * 60_000
      sessions.recordOutcome(s3.session.id, 'solved')
      sessions.setCurrentProblem(s3.session.id, p4)
      for (let i = 0; i < 10; i++) {
        nowMs += 30_000
        sessions.recordHeartbeat(s3.session.id)
      }

      // Check summary right after activity today (UTC).
      const summary = getDashboardSummary(
        { db: ctx.db, sessions },
        { clock: () => nowMs, timeZone: 'UTC' }
      )
      expect(summary.todayLocalDate).toBe('2026-12-28')
      expect(summary.solvedToday).toBe(1)
      expect(summary.activeTimeTodayMs).toBe(15 * 60_000)
      expect(summary.currentStreak).toBe(3)
      expect(summary.longestStreak).toBe(3)
      expect(summary.isPracticedToday).toBe(true)
      expect(summary.totalProblemCount).toBe(4)
      expect(summary.totalTodoCount).toBe(4)
      expect(summary.todoCountsByRating).toEqual([
        { rating: 800, count: 2 },
        { rating: 1200, count: 1 },
        { rating: 1400, count: 1 }
      ])
      expect(summary.unfinishedSession).toMatchObject({
        sessionId: s3.session.id,
        status: 'active',
        needsRecoveryDecision: false,
        doneCount: 1,
        totalCount: 2,
        activeTimeMs: 15 * 60_000,
        ratings: [1200, 1400],
        currentProblemId: p4
      })

      // Edge case: if clock is tomorrow (no activity yet today), streak still holds from yesterday.
      const tomorrowSummary = getDashboardSummary(
        { db: ctx.db, sessions },
        { clock: () => Date.parse('2026-12-29T08:00:00.000Z'), timeZone: 'UTC' }
      )
      expect(tomorrowSummary.solvedToday).toBe(0)
      expect(tomorrowSummary.activeTimeTodayMs).toBe(0)
      expect(tomorrowSummary.currentStreak).toBe(3)
      expect(tomorrowSummary.isPracticedToday).toBe(false)

      // Edge case: two days later with no activity breaks current streak, preserves longestStreak.
      const brokenSummary = getDashboardSummary(
        { db: ctx.db, sessions },
        { clock: () => Date.parse('2026-12-30T08:00:00.000Z'), timeZone: 'UTC' }
      )
      expect(brokenSummary.currentStreak).toBe(0)
      expect(brokenSummary.longestStreak).toBe(3)
    } finally {
      ctx.close()
    }
  })

  it('orders pick-up list by most recent attempt first and handles dismissal + reappear on newer attempt', async () => {
    const ctx = await initializeDatabase(':memory:')
    try {
      const pOld = seedProblem(ctx.problems, {
        key: '100:A',
        contestId: 100,
        idx: 'A',
        groupRating: 800,
        status: 'attempted'
      })
      const pMid = seedProblem(ctx.problems, {
        key: '200:A',
        contestId: 200,
        idx: 'A',
        groupRating: 1000,
        status: 'attempted'
      })
      const pNew = seedProblem(ctx.problems, {
        key: '300:A',
        contestId: 300,
        idx: 'A',
        groupRating: 1200,
        status: 'attempted'
      })

      let nowMs = Date.parse('2026-12-20T10:00:00.000Z')
      const sessions = new SessionsRepository(ctx.db, () => nowMs)

      // Attempt pOld at Dec 20
      const s1 = sessions.startSession({ problemIds: [pOld] })
      nowMs = Date.parse('2026-12-20T10:05:00.000Z')
      sessions.recordOutcome(s1.session.id, 'attempted')
      sessions.finishSession(s1.session.id)

      // Attempt pMid at Dec 22
      nowMs = Date.parse('2026-12-22T10:00:00.000Z')
      const s2 = sessions.startSession({ problemIds: [pMid] })
      nowMs = Date.parse('2026-12-22T10:05:00.000Z')
      sessions.recordOutcome(s2.session.id, 'attempted')
      sessions.finishSession(s2.session.id)

      // Attempt pNew at Dec 25
      nowMs = Date.parse('2026-12-25T10:00:00.000Z')
      const s3 = sessions.startSession({ problemIds: [pNew] })
      nowMs = Date.parse('2026-12-25T10:05:00.000Z')
      sessions.recordOutcome(s3.session.id, 'attempted')
      sessions.finishSession(s3.session.id)

      const initial = getDashboardSummary(
        { db: ctx.db, sessions },
        { clock: () => Date.parse('2026-12-28T10:00:00.000Z'), timeZone: 'UTC' }
      )
      expect(initial.pickUpList.map((i) => i.displayId)).toEqual(['300A', '200A', '100A'])

      // Dismiss pNew at Dec 26: hides from pick-up list without changing problem status.
      dismissAttemptedProblem(ctx.db, pNew, '2026-12-26T00:00:00.000Z')
      expect(ctx.problems.findById(pNew)?.status).toBe('attempted')

      const afterDismiss = getDashboardSummary(
        { db: ctx.db, sessions },
        { clock: () => Date.parse('2026-12-28T10:00:00.000Z'), timeZone: 'UTC' }
      )
      expect(afterDismiss.pickUpList.map((i) => i.displayId)).toEqual(['200A', '100A'])

      // Record a newer attempt on pNew at Dec 27: it must reappear at the top.
      nowMs = Date.parse('2026-12-27T10:00:00.000Z')
      const s4 = sessions.startSession({ problemIds: [pNew] })
      nowMs = Date.parse('2026-12-27T10:05:00.000Z')
      sessions.recordOutcome(s4.session.id, 'attempted')
      sessions.finishSession(s4.session.id)

      const afterReattempt = getDashboardSummary(
        { db: ctx.db, sessions },
        { clock: () => Date.parse('2026-12-28T10:00:00.000Z'), timeZone: 'UTC' }
      )
      expect(afterReattempt.pickUpList.map((i) => i.displayId)).toEqual(['300A', '200A', '100A'])
      expect(afterReattempt.pickUpList[0].attempts).toBe(2)
    } finally {
      ctx.close()
    }
  })

  it('migrates an existing v5 DB to v6 with a pre-migration backup snapshot', async () => {
    const dir = await createTempDir()
    const dbPath = path.join(dir, 'existing-v5.db')
    const migrationsV5Dir = path.join(dir, 'migrations-v5')
    const { mkdir } = await import('node:fs/promises')
    await mkdir(migrationsV5Dir, { recursive: true })

    // Write migrations 001..005 only to simulate an existing v5 DB.
    for (const m of BUILTIN_MIGRATIONS.filter((x) => x.version <= 5)) {
      await writeFile(
        path.join(migrationsV5Dir, `${String(m.version).padStart(3, '0')}_${m.name}.sql`),
        m.sql,
        'utf8'
      )
    }

    const v5Db = openDatabase(dbPath)
    try {
      const v5Result = await runMigrations(v5Db, { dbPath, migrationsDir: migrationsV5Dir })
      expect(v5Result.currentVersion).toBe(5)
      v5Db
        .prepare(
          `INSERT INTO problems (key, contest_id, idx, group_rating, status, created_at)
           VALUES ('500:A', 500, 'A', 900, 'attempted', '2026-12-20T00:00:00.000Z');`
        )
        .run()
    } finally {
      closeDatabase(v5Db)
    }

    // Upgrade to v6 using the built-in migrator.
    const upgraded = await initializeDatabase(dbPath)
    try {
      expect(upgraded.migrationResult.appliedVersions).toEqual([6, 7])
      expect(upgraded.migrationResult.currentVersion).toBe(7)
      expect(upgraded.migrationResult.backupPath).not.toBeNull()
      expect(existsSync(upgraded.migrationResult.backupPath!)).toBe(true)

      const existing = upgraded.problems.findByKey('500:A')
      expect(existing?.status).toBe('attempted')

      const dismissal = dismissAttemptedProblem(
        upgraded.db,
        existing!.id,
        '2026-12-28T10:00:00.000Z'
      )
      expect(dismissal.problemId).toBe(existing!.id)
    } finally {
      upgraded.close()
    }
  })

  it('supports recovery decision paths (resume, review, end) and segment edit/delete totals', async () => {
    const ctx = await initializeDatabase(':memory:')
    try {
      const p1 = seedProblem(ctx.problems, {
        key: '1367:B',
        contestId: 1367,
        idx: 'B',
        groupRating: 800,
        status: 'todo'
      })
      const p2 = seedProblem(ctx.problems, {
        key: '977:C',
        contestId: 977,
        idx: 'C',
        groupRating: 1200,
        status: 'todo'
      })

      let nowMs = Date.parse('2026-12-28T08:00:00.000Z')
      const sessions = new SessionsRepository(ctx.db, () => nowMs)

      const started = sessions.startSession({ problemIds: [p1, p2] })
      for (let i = 0; i < 20; i++) {
        nowMs += 30_000
        sessions.recordHeartbeat(started.session.id)
      }
      sessions.setCurrentProblem(started.session.id, p2)
      for (let i = 0; i < 40; i++) {
        nowMs += 30_000
        sessions.recordHeartbeat(started.session.id)
      }

      // Simulate crash/relaunch recovery.
      const recovered = sessions.recoverStartupSessions()
      expect(recovered.recoveredSessionIds).toEqual([started.session.id])
      expect(recovered.currentSession?.session.status).toBe('paused')
      expect(recovered.currentSession?.session.needsRecoveryDecision).toBe(true)
      expect(recovered.currentSession?.totalActiveTimeMs).toBe(30 * 60_000)

      const [seg1, seg2] = recovered.currentSession!.segments

      // Edit seg1 duration from 10m to 5m -> edited=true, total=25m.
      const afterEdit = sessions.editSegment({
        segmentId: seg1.id,
        action: 'update',
        durationMs: 5 * 60_000
      })
      expect(afterEdit.segments.find((s) => s.id === seg1.id)?.edited).toBe(true)
      expect(afterEdit.totalActiveTimeMs).toBe(25 * 60_000)
      expect(afterEdit.problemActiveTimeMs[p1]).toBe(5 * 60_000)

      // Delete seg2 (20m) -> total=5m.
      const afterDelete = sessions.editSegment({
        segmentId: seg2.id,
        action: 'delete'
      })
      expect(afterDelete.segments).toHaveLength(1)
      expect(afterDelete.totalActiveTimeMs).toBe(5 * 60_000)

      // Apply 'review' clears needsRecoveryDecision while staying paused.
      const reviewed = sessions.applyRecoveryDecision(started.session.id, 'review')
      expect(reviewed.session.status).toBe('paused')
      expect(reviewed.session.needsRecoveryDecision).toBe(false)

      // Apply 'resume' activates the session again.
      nowMs = Date.parse('2026-12-28T09:00:00.000Z')
      const resumed = sessions.applyRecoveryDecision(started.session.id, 'resume')
      expect(resumed.session.status).toBe('active')
      expect(resumed.session.needsRecoveryDecision).toBe(false)

      // Recover again and choose 'end': closes at last_seen_at (not later wall clock).
      sessions.recoverStartupSessions()
      nowMs = Date.parse('2026-12-29T12:00:00.000Z')
      const ended = sessions.applyRecoveryDecision(started.session.id, 'end')
      expect(ended.session.status).toBe('ended')
      expect(ended.session.endedAt).toBe('2026-12-28T09:00:00.000Z')
    } finally {
      ctx.close()
    }
  })
})
