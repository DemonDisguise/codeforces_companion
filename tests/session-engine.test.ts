import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  computeActiveTimeForLocalDate,
  computePracticeStreaks,
  DEFAULT_HEARTBEAT_INTERVAL_MS,
  MAX_HEARTBEAT_GAP_MS,
  toUtcIso
} from '../src/core'
import {
  BUILTIN_MIGRATIONS,
  initializeDatabase,
  openDatabase,
  runMigrations,
  SessionsRepository
} from '../src/database'
import { SessionManager } from '../src/main/sessionManager'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function createFakeClock(initialMs: number): {
  now: () => number
  advance: (ms: number) => number
  set: (ms: number) => void
} {
  let current = initialMs
  return {
    now: () => current,
    advance: (ms: number) => {
      current += ms
      return current
    },
    set: (ms: number) => {
      current = ms
    }
  }
}

function insertSampleProblems(
  db: Awaited<ReturnType<typeof initializeDatabase>>['db'],
  clock: () => number
): [number, number, number] {
  const nowIso = toUtcIso(clock())
  const p1 = db
    .prepare(
      `INSERT INTO problems (key, contest_id, idx, name, group_rating, status, rel_path, created_at)
       VALUES ('1000:A', 1000, 'A', 'Problem A', 800, 'todo', NULL, ?);`
    )
    .run(nowIso)
  const p2 = db
    .prepare(
      `INSERT INTO problems (key, contest_id, idx, name, group_rating, status, rel_path, created_at)
       VALUES ('1000:B', 1000, 'B', 'Problem B', 900, 'attempted', 'r_900/attempted/1000B.py', ?);`
    )
    .run(nowIso)
  const p3 = db
    .prepare(
      `INSERT INTO problems (key, contest_id, idx, name, group_rating, status, rel_path, created_at)
       VALUES ('1000:C', 1000, 'C', 'Problem C', 1000, 'todo', NULL, ?);`
    )
    .run(nowIso)
  return [Number(p1.lastInsertRowid), Number(p2.lastInsertRowid), Number(p3.lastInsertRowid)]
}

afterEach(() => {
  for (const dir of tempDirs.splice(0, tempDirs.length)) {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})

describe('Session and time engine', () => {
  it('runs a normal multi-problem flow with auto timers, queue edits, skip, and derived totals', async () => {
    const dir = makeTempDir('cf-s4-flow-')
    const dbPath = path.join(dir, 'test.db')
    const ctx = await initializeDatabase(dbPath)
    const clock = createFakeClock(Date.UTC(2026, 11, 20, 10, 0, 0))
    const repo = new SessionsRepository(ctx.db, clock.now)

    const [p1, p2, p3] = insertSampleProblems(ctx.db, clock.now)

    // Start session with p1 and p2; p1 becomes current and its timer starts automatically.
    const started = repo.startSession({
      problemIds: [p1, p2],
      targetCount: 3,
      targetMinutes: 60
    })
    expect(started.session.status).toBe('active')
    expect(started.session.currentProblemId).toBe(p1)
    expect(started.segments).toHaveLength(1)
    expect(started.segments[0].problemId).toBe(p1)
    expect(started.segments[0].endedAt).toBeNull()

    // Add p3 to queue and reorder.
    repo.updateQueue(started.session.id, { type: 'add', problemIds: [p3] })
    const reordered = repo.updateQueue(started.session.id, {
      type: 'reorder',
      orderedProblemIds: [p1, p3, p2]
    })
    expect(reordered.queue.map((q) => q.problemId)).toEqual([p1, p3, p2])

    // Work on p1 for 5 minutes, then record solved.
    clock.advance(5 * 60_000)
    const afterP1 = repo.recordOutcome(started.session.id, 'solved')
    expect(afterP1.session.currentProblemId).toBeNull()
    expect(afterP1.segments[0].endedAt).toBe(toUtcIso(clock.now()))
    expect(afterP1.problemActiveTimeMs[p1]).toBe(5 * 60_000)
    // Engine only records outcome; problems.status is untouched.
    const p1Row = ctx.db.prepare('SELECT status FROM problems WHERE id = ?;').get(p1) as {
      status: string
    }
    expect(p1Row.status).toBe('todo')

    // Switch to p2 for 3 minutes, then skip (leaves p2 in queue with problems.status unchanged).
    repo.setCurrentProblem(started.session.id, p2)
    clock.advance(3 * 60_000)
    const afterSkip = repo.recordOutcome(started.session.id, 'skipped')
    expect(afterSkip.queue.find((q) => q.problemId === p2)?.outcome).toBe('skipped')
    const p2Row = ctx.db.prepare('SELECT status FROM problems WHERE id = ?;').get(p2) as {
      status: string
    }
    expect(p2Row.status).toBe('attempted')

    // Switch to p3 for 2 minutes, then finish session directly.
    repo.setCurrentProblem(started.session.id, p3)
    clock.advance(2 * 60_000)
    const finished = repo.finishSession(started.session.id)
    expect(finished.session.status).toBe('ended')
    expect(finished.session.endedAt).toBe(toUtcIso(clock.now()))
    expect(finished.totalActiveTimeMs).toBe(10 * 60_000)
    expect(finished.problemActiveTimeMs[p1]).toBe(5 * 60_000)
    expect(finished.problemActiveTimeMs[p2]).toBe(3 * 60_000)
    expect(finished.problemActiveTimeMs[p3]).toBe(2 * 60_000)

    ctx.close()
  })

  it('closes open segment on pause and opens a new segment on resume', async () => {
    const dir = makeTempDir('cf-s4-pause-')
    const ctx = await initializeDatabase(path.join(dir, 'test.db'))
    const clock = createFakeClock(Date.UTC(2026, 11, 20, 12, 0, 0))
    const repo = new SessionsRepository(ctx.db, clock.now)
    const [p1] = insertSampleProblems(ctx.db, clock.now)

    const s = repo.startSession({ problemIds: [p1] })
    clock.advance(120_000)
    const paused = repo.pauseSession(s.session.id)
    expect(paused.session.status).toBe('paused')
    expect(paused.segments).toHaveLength(1)
    expect(paused.segments[0].endedAt).not.toBeNull()
    expect(paused.totalActiveTimeMs).toBe(120_000)

    // 10 minutes pass while paused — must not be counted.
    clock.advance(10 * 60_000)
    const resumed = repo.resumeSession(s.session.id)
    expect(resumed.session.status).toBe('active')
    expect(resumed.segments).toHaveLength(2)
    expect(resumed.segments[1].endedAt).toBeNull()

    clock.advance(60_000)
    const ended = repo.finishSession(s.session.id)
    expect(ended.totalActiveTimeMs).toBe(180_000)

    ctx.close()
  })

  it('enforces single unfinished session via repo and bundled SQLite partial unique index, while allowing multiple ended sessions on the same day', async () => {
    const dir = makeTempDir('cf-s4-single-')
    const ctx = await initializeDatabase(path.join(dir, 'test.db'))
    const clock = createFakeClock(Date.UTC(2026, 11, 20, 9, 0, 0))
    const repo = new SessionsRepository(ctx.db, clock.now)
    const [p1, p2] = insertSampleProblems(ctx.db, clock.now)

    const s1 = repo.startSession({ problemIds: [p1] })
    expect(() => repo.startSession({ problemIds: [p2] })).toThrow(/unfinished session/i)

    // Verify bundled SQLite enforces the partial unique index directly on raw INSERT.
    const nowIso = toUtcIso(clock.now())
    expect(() =>
      ctx.db
        .prepare(
          `INSERT INTO practice_sessions (started_at, ended_at, status, last_seen_at)
           VALUES (?, NULL, 'paused', ?);`
        )
        .run(nowIso, nowIso)
    ).toThrow(/UNIQUE constraint failed/i)

    // Finish s1, then start another session on the same local date.
    repo.finishSession(s1.session.id)
    clock.advance(30 * 60_000)
    const s2 = repo.startSession({ problemIds: [p2] })
    expect(s2.session.id).not.toBe(s1.session.id)
    repo.finishSession(s2.session.id)

    ctx.close()
  })

  it('protects attempt history with ON DELETE RESTRICT on session_problems -> problems', async () => {
    const dir = makeTempDir('cf-s4-fk-')
    const ctx = await initializeDatabase(path.join(dir, 'test.db'))
    const clock = createFakeClock(Date.UTC(2026, 11, 20, 9, 0, 0))
    const repo = new SessionsRepository(ctx.db, clock.now)
    const [p1] = insertSampleProblems(ctx.db, clock.now)

    const s = repo.startSession({ problemIds: [p1] })
    repo.finishSession(s.session.id)

    expect(() => ctx.db.prepare('DELETE FROM problems WHERE id = ?;').run(p1)).toThrow(
      /FOREIGN KEY constraint failed/i
    )

    ctx.close()
  })

  it('recovers open segments at last_seen_at after simulated kill with no double counting', async () => {
    const dir = makeTempDir('cf-s4-recover-')
    const dbPath = path.join(dir, 'test.db')
    const clock = createFakeClock(Date.UTC(2026, 11, 20, 14, 0, 0))

    // Run 1: start session, send 2 heartbeats (30 s), then simulate abrupt crash/kill.
    let ctx = await initializeDatabase(dbPath)
    let repo = new SessionsRepository(ctx.db, clock.now)
    const [p1] = insertSampleProblems(ctx.db, clock.now)

    const s = repo.startSession({ problemIds: [p1] })
    clock.advance(DEFAULT_HEARTBEAT_INTERVAL_MS)
    repo.recordHeartbeat(s.session.id)
    clock.advance(DEFAULT_HEARTBEAT_INTERVAL_MS)
    repo.recordHeartbeat(s.session.id)
    const lastHeartbeatIso = toUtcIso(clock.now())
    ctx.close()

    // App was closed for 2 hours.
    clock.advance(2 * 60 * 60_000)

    // Run 2: startup recovery closes open segment at last_seen_at, pauses session, flags decision.
    ctx = await initializeDatabase(dbPath)
    const manager = new SessionManager()
    const recovered = manager.onWorkspaceActivated(ctx)
    expect(recovered).not.toBeNull()
    expect(recovered!.session.status).toBe('paused')
    expect(recovered!.session.needsRecoveryDecision).toBe(true)
    expect(recovered!.segments).toHaveLength(1)
    expect(recovered!.segments[0].endedAt).toBe(lastHeartbeatIso)
    expect(recovered!.totalActiveTimeMs).toBe(30_000)

    // Running recovery again is idempotent (no double counting).
    repo = new SessionsRepository(ctx.db, clock.now)
    const secondRecovery = repo.recoverStartupSessions()
    expect(secondRecovery.currentSession!.totalActiveTimeMs).toBe(30_000)

    // Test 'review' decision clears flag and stays paused; then 'resume' opens a new segment.
    const reviewed = repo.applyRecoveryDecision(s.session.id, 'review')
    expect(reviewed.session.needsRecoveryDecision).toBe(false)
    expect(reviewed.session.status).toBe('paused')

    const resumed = repo.applyRecoveryDecision(s.session.id, 'resume')
    expect(resumed.session.status).toBe('active')
    expect(resumed.segments).toHaveLength(2)

    manager.stop()
    ctx.close()
  })

  it('never pauses on normal 15 s heartbeats or short freezes under 60 s, and handles backwards clock and >60 s sleep gap', async () => {
    const dir = makeTempDir('cf-s4-hb-')
    const ctx = await initializeDatabase(path.join(dir, 'test.db'))
    const clock = createFakeClock(Date.UTC(2026, 11, 20, 15, 0, 0))
    const repo = new SessionsRepository(ctx.db, clock.now)
    const [p1] = insertSampleProblems(ctx.db, clock.now)

    const s = repo.startSession({ problemIds: [p1] })

    // Normal 15 s heartbeat
    clock.advance(DEFAULT_HEARTBEAT_INTERVAL_MS)
    const hb1 = repo.recordHeartbeat(s.session.id)
    expect(hb1.sleepGapDetected).toBe(false)
    expect(hb1.snapshot.session.status).toBe('active')

    // Short UI freeze under 60 s (e.g. 45 s) must NOT pause the session.
    clock.advance(45_000)
    const hb2 = repo.recordHeartbeat(s.session.id)
    expect(hb2.sleepGapDetected).toBe(false)
    expect(hb2.snapshot.session.status).toBe('active')
    expect(hb2.snapshot.totalActiveTimeMs).toBe(60_000)
    const validLastSeen = hb2.snapshot.session.lastSeenAt

    // Backwards system clock must not move last_seen_at backwards.
    clock.set(Date.parse(validLastSeen) - 30_000)
    const hbBack = repo.recordHeartbeat(s.session.id)
    expect(hbBack.clockMovedBackwards).toBe(true)
    expect(hbBack.snapshot.session.lastSeenAt).toBe(validLastSeen)
    expect(hbBack.snapshot.totalActiveTimeMs).toBe(60_000)

    // Sleep/suspend gap > MAX_HEARTBEAT_GAP_MS (60 s): closes at last_seen_at and pauses.
    clock.set(Date.parse(validLastSeen) + MAX_HEARTBEAT_GAP_MS + 5_000)
    const hbSleep = repo.recordHeartbeat(s.session.id)
    expect(hbSleep.sleepGapDetected).toBe(true)
    expect(hbSleep.snapshot.session.status).toBe('paused')
    expect(hbSleep.snapshot.session.needsRecoveryDecision).toBe(true)
    expect(hbSleep.snapshot.segments[0].endedAt).toBe(validLastSeen)
    expect(hbSleep.snapshot.totalActiveTimeMs).toBe(60_000)

    ctx.close()
  })

  it('supports segment editing (edited = true) and segment deletion with updated totals', async () => {
    const dir = makeTempDir('cf-s4-edit-')
    const ctx = await initializeDatabase(path.join(dir, 'test.db'))
    const clock = createFakeClock(Date.UTC(2026, 11, 20, 16, 0, 0))
    const repo = new SessionsRepository(ctx.db, clock.now)
    const [p1, p2] = insertSampleProblems(ctx.db, clock.now)

    const s = repo.startSession({ problemIds: [p1, p2] })
    clock.advance(100_000)
    repo.setCurrentProblem(s.session.id, p2)
    clock.advance(50_000)
    const finished = repo.finishSession(s.session.id)

    const seg1 = finished.segments[0]
    const seg2 = finished.segments[1]
    expect(finished.totalActiveTimeMs).toBe(150_000)

    const afterEdit = repo.editSegment({
      segmentId: seg1.id,
      action: 'update',
      durationMs: 240_000
    })
    expect(afterEdit.segments[0].edited).toBe(true)
    expect(afterEdit.problemActiveTimeMs[p1]).toBe(240_000)
    expect(afterEdit.totalActiveTimeMs).toBe(290_000)

    const afterDelete = repo.editSegment({
      segmentId: seg2.id,
      action: 'delete'
    })
    expect(afterDelete.segments).toHaveLength(1)
    expect(afterDelete.problemActiveTimeMs[p2]).toBeUndefined()
    expect(afterDelete.totalActiveTimeMs).toBe(240_000)

    ctx.close()
  })

  it('computes practice streaks, timezone day boundaries, and midnight-crossing active time', () => {
    // 2026-12-20T20:00:00Z is 2026-12-20 in UTC, but 2026-12-21T01:30:00 in Asia/Kolkata (+05:30).
    const utcNow = Date.UTC(2026, 11, 20, 20, 0, 0)
    const events = [
      { outcome: 'attempted' as const, outcomeAt: '2026-12-18T12:00:00.000Z' },
      { outcome: 'solved' as const, outcomeAt: '2026-12-19T12:00:00.000Z' },
      { outcome: 'skipped' as const, outcomeAt: '2026-12-20T12:00:00.000Z' },
      { outcome: 'later' as const, outcomeAt: '2026-12-20T13:00:00.000Z' },
      { outcome: 'solved' as const, outcomeAt: '2026-12-20T20:00:00.000Z' }
    ]

    const utcStreaks = computePracticeStreaks(events, utcNow, 'UTC')
    expect(utcStreaks.practiceDays).toEqual(['2026-12-18', '2026-12-19', '2026-12-20'])
    expect(utcStreaks.currentStreak).toBe(3)
    expect(utcStreaks.longestStreak).toBe(3)

    // In Asia/Kolkata, 2026-12-20T20:00:00Z falls on 2026-12-21, leaving a gap on 2026-12-20.
    const istStreaks = computePracticeStreaks(events, utcNow, 'Asia/Kolkata')
    expect(istStreaks.practiceDays).toEqual(['2026-12-18', '2026-12-19', '2026-12-21'])
    expect(istStreaks.currentStreak).toBe(1)
    expect(istStreaks.longestStreak).toBe(2)

    // Segment crossing UTC midnight: 23:50:00Z to 00:20:00Z (10 min on Dec 20, 20 min on Dec 21).
    const segments = [
      {
        startedAt: '2026-12-20T23:50:00.000Z',
        endedAt: '2026-12-21T00:20:00.000Z',
        lastSeenAt: '2026-12-21T00:20:00.000Z'
      }
    ]
    expect(computeActiveTimeForLocalDate(segments, '2026-12-20', 'UTC')).toBe(10 * 60_000)
    expect(computeActiveTimeForLocalDate(segments, '2026-12-21', 'UTC')).toBe(20 * 60_000)
  })

  it('aggregates problem attempt history across multiple sessions', async () => {
    const dir = makeTempDir('cf-s4-history-')
    const ctx = await initializeDatabase(path.join(dir, 'test.db'))
    const clock = createFakeClock(Date.UTC(2026, 11, 18, 10, 0, 0))
    const repo = new SessionsRepository(ctx.db, clock.now)
    const [p1] = insertSampleProblems(ctx.db, clock.now)

    const s1 = repo.startSession({ problemIds: [p1] })
    clock.advance(4 * 60_000)
    repo.recordOutcome(s1.session.id, 'attempted')
    const firstAttemptIso = toUtcIso(clock.now())
    repo.finishSession(s1.session.id)

    clock.advance(24 * 60 * 60_000)
    const s2 = repo.startSession({ problemIds: [p1] })
    clock.advance(6 * 60_000)
    repo.recordOutcome(s2.session.id, 'solved')
    const solvedIso = toUtcIso(clock.now())
    repo.finishSession(s2.session.id)

    const history = repo.getProblemAttemptHistory(p1)
    expect(history).not.toBeNull()
    expect(history!.attemptCount).toBe(2)
    expect(history!.firstAttemptedAt).toBe(firstAttemptIso)
    expect(history!.mostRecentAttemptAt).toBe(solvedIso)
    expect(history!.solvedAt).toBe(solvedIso)
    expect(history!.totalActiveTimeMs).toBe(10 * 60_000)
    expect(history!.sessionReferences).toHaveLength(2)
    expect(history!.sessionReferences.map((r) => r.activeTimeMs)).toEqual([4 * 60_000, 6 * 60_000])

    ctx.close()
  })

  it('applies migration 005 on an existing v4 database leaving all existing tables intact', async () => {
    const dir = makeTempDir('cf-s4-mig-')
    const migDir = path.join(dir, 'migrations-v4')
    fs.mkdirSync(migDir)
    for (const m of BUILTIN_MIGRATIONS.filter((x) => x.version <= 4)) {
      fs.writeFileSync(
        path.join(migDir, `${String(m.version).padStart(3, '0')}_${m.name}.sql`),
        m.sql,
        'utf8'
      )
    }

    const dbPath = path.join(dir, 'v4.db')

    // Create a v4 database with existing problems, catalogue, and meta rows.
    const db1 = openDatabase(dbPath)
    try {
      const v4Res = await runMigrations(db1, { dbPath, migrationsDir: migDir })
      expect(v4Res.appliedVersions).toEqual([1, 2, 3, 4])
      db1
        .prepare(
          `INSERT INTO problems (key, contest_id, idx, name, group_rating, status, created_at)
           VALUES ('4:A', 4, 'A', 'Watermelon', 800, 'solved', '2026-12-01T00:00:00.000Z');`
        )
        .run()
      db1
        .prepare(
          `INSERT INTO catalogue (contest_id, problem_index, name, rating, tags)
           VALUES (4, 'A', 'Watermelon', 800, '["math"]');`
        )
        .run()
      db1
        .prepare(
          `INSERT INTO meta (id, workspace_id, canonical_path, created_at, app_version, import_completed_at)
           VALUES (1, 'ws-1', 'c:/ws', '2026-12-01T00:00:00.000Z', '0.1.0', '2026-12-01T00:00:00.000Z');`
        )
        .run()
    } finally {
      db1.close()
    }

    // Upgrade to latest schema via initializeDatabase.
    const ctx = await initializeDatabase(dbPath)
    expect(ctx.migrationResult.appliedVersions).toEqual([5, 6, 7])
    expect(ctx.migrationResult.backupPath).not.toBeNull()

    const problem = ctx.db.prepare('SELECT key, status FROM problems WHERE key = ?;').get('4:A') as
      { key: string; status: string } | undefined
    expect(problem).toEqual({ key: '4:A', status: 'solved' })

    const catalogueCount = ctx.db.prepare('SELECT COUNT(*) AS c FROM catalogue;').get() as {
      c: number
    }
    expect(catalogueCount.c).toBe(1)

    const metaRow = ctx.db.prepare('SELECT workspace_id FROM meta WHERE id = 1;').get() as {
      workspace_id: string
    }
    expect(metaRow.workspace_id).toBe('ws-1')

    ctx.close()
  })
})
