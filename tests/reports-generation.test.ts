import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  aggregateDailyReport,
  renderDailyReportMarkdown,
  renderReportsIndexMarkdown,
  validateReportsFolderName,
  type ReportProblemMetadata
} from '../src/core'
import {
  BUILTIN_MIGRATIONS,
  initializeDatabase,
  openDatabase,
  runMigrations
} from '../src/database'
import { ReportService, type ReportFsAdapter } from '../src/main/reportService'
import { validateReportSetReflectionRequest, validateReportsPrefsPatch } from '../src/shared/ipc'

const tempDirs: string[] = []

function makeTempDir(prefix = 'cf-reports-'): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function seedProblem(
  ctx: Awaited<ReturnType<typeof initializeDatabase>>,
  opts: {
    key: string
    contestId?: number | null
    idx?: string | null
    name?: string | null
    groupRating?: number | null
    catalogueRating?: number | null
    url?: string | null
  }
): number {
  const res = ctx.db
    .prepare(
      `INSERT INTO problems (key, contest_id, idx, name, group_rating, catalogue_rating, url, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'todo', ?);`
    )
    .run(
      opts.key,
      opts.contestId ?? null,
      opts.idx ?? null,
      opts.name ?? null,
      opts.groupRating ?? null,
      opts.catalogueRating ?? null,
      opts.url ?? null,
      '2026-12-28T00:00:00.000Z'
    )
  return Number(res.lastInsertRowid)
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
    }
  }
})

describe('reports folder validation', () => {
  it('accepts valid single folder names and rejects unsafe/forbidden names', () => {
    expect(validateReportsFolderName('reports')).toEqual({ ok: true, folderName: 'reports' })
    expect(validateReportsFolderName('my_reports-2026')).toEqual({
      ok: true,
      folderName: 'my_reports-2026'
    })

    const bad = [
      '',
      '   ',
      'a/b',
      'a\\b',
      '..',
      '../outside',
      'reports..bak',
      '.',
      'edu',
      'EDU',
      '.git',
      '.GIT',
      'node_modules',
      'r_800',
      'r_1200',
      'R_1900',
      'CON',
      'nul.txt',
      'reports.',
      'bad:name',
      'bad*name'
    ]
    for (const value of bad) {
      expect(validateReportsFolderName(value).ok, `expected "${value}" to be rejected`).toBe(false)
    }

    expect(() => validateReportsPrefsPatch({ folderName: '../escape' })).toThrow()
    expect(() => validateReportsPrefsPatch({ folderName: 'edu' })).toThrow()
    expect(() => validateReportsPrefsPatch({ folderName: 'r_800' })).toThrow()
    expect(validateReportsPrefsPatch({ enabled: false, folderName: 'daily_logs' })).toEqual({
      enabled: false,
      folderName: 'daily_logs'
    })
  })
})

describe('pure aggregation and deterministic Markdown rendering', () => {
  it('aggregates two sessions on one date, applies 3-solved average rule, and renders deterministically', () => {
    const problemsById = new Map<number, ReportProblemMetadata>([
      [
        1,
        {
          id: 1,
          key: '1000:A',
          contestId: 1000,
          idx: 'A',
          name: 'Alpha | One',
          groupRating: 800,
          catalogueRating: 900,
          url: 'https://codeforces.com/problemset/problem/1000/A'
        }
      ],
      [
        2,
        {
          id: 2,
          key: '1000:B',
          contestId: 1000,
          idx: 'B',
          name: null,
          groupRating: null,
          catalogueRating: 1200,
          url: null
        }
      ],
      [
        3,
        {
          id: 3,
          key: '1000:C',
          contestId: 1000,
          idx: 'C',
          name: 'Gamma',
          groupRating: 1200,
          catalogueRating: null,
          url: 'https://codeforces.com/problemset/problem/1000/C'
        }
      ],
      [
        4,
        {
          id: 4,
          key: 'local:mystery',
          contestId: null,
          idx: null,
          name: null,
          groupRating: null,
          catalogueRating: null,
          url: null
        }
      ]
    ])

    const input = {
      localDate: '2026-12-28',
      timeZone: 'UTC',
      sessions: [
        {
          id: 1,
          startedAt: '2026-12-28T09:00:00.000Z',
          endedAt: '2026-12-28T10:00:00.000Z',
          status: 'ended' as const
        },
        {
          id: 2,
          startedAt: '2026-12-28T14:00:00.000Z',
          endedAt: '2026-12-28T15:00:00.000Z',
          status: 'ended' as const
        }
      ],
      sessionProblems: [
        {
          sessionId: 1,
          problemId: 1,
          position: 0,
          outcome: 'solved' as const,
          outcomeAt: '2026-12-28T09:20:00.000Z'
        },
        {
          sessionId: 1,
          problemId: 2,
          position: 1,
          outcome: 'solved' as const,
          outcomeAt: '2026-12-28T09:50:00.000Z'
        },
        {
          sessionId: 2,
          problemId: 3,
          position: 0,
          outcome: 'solved' as const,
          outcomeAt: '2026-12-28T14:40:00.000Z'
        },
        {
          sessionId: 2,
          problemId: 4,
          position: 1,
          outcome: 'attempted' as const,
          outcomeAt: '2026-12-28T14:55:00.000Z'
        }
      ],
      segments: [
        {
          id: 1,
          sessionId: 1,
          problemId: 1,
          startedAt: '2026-12-28T09:00:00.000Z',
          endedAt: '2026-12-28T09:20:00.000Z',
          lastSeenAt: '2026-12-28T09:20:00.000Z',
          edited: false
        },
        {
          id: 2,
          sessionId: 1,
          problemId: 2,
          startedAt: '2026-12-28T09:20:00.000Z',
          endedAt: '2026-12-28T09:50:00.000Z',
          lastSeenAt: '2026-12-28T09:50:00.000Z',
          edited: false
        },
        {
          id: 3,
          sessionId: 2,
          problemId: 3,
          startedAt: '2026-12-28T14:00:00.000Z',
          endedAt: '2026-12-28T14:40:00.000Z',
          lastSeenAt: '2026-12-28T14:40:00.000Z',
          edited: false
        }
      ],
      problemsById,
      reflection: 'Focused on greedy proofs.'
    }

    const data = aggregateDailyReport(input)
    expect(data.sessionCount).toBe(2)
    expect(data.totalActiveTimeMs).toBe(90 * 60_000)
    expect(data.counts).toEqual({ solved: 3, attempted: 1, postponed: 0, skipped: 0 })
    // group_rating (800) wins over catalogue_rating (900); problem 2 falls back to catalogue_rating (1200)
    expect(data.solvedByRating).toEqual([
      { rating: 800, count: 1 },
      { rating: 1200, count: 2 }
    ])
    // 3 solved problems with tracked time: (20 + 30 + 40) / 3 = 30m
    expect(data.avgTimePerSolvedMs).toBe(30 * 60_000)

    const md1 = renderDailyReportMarkdown(data)
    const md2 = renderDailyReportMarkdown(aggregateDailyReport(input))
    expect(md1).toBe(md2)
    expect(md1).toMatchInlineSnapshot(`
      "# 2026-12-28 (Monday)

      ## Summary

      - Sessions: 2
      - Total active time: 1h 30m

      ## Outcomes

      - Solved: 3
      - Attempted: 1
      - Postponed: 0
      - Skipped: 0

      ## Solved by rating

      - 800: 1
      - 1200: 2

      ## Average time per solved problem

      30m 0s (across 3 solved problems with tracked time)

      ## Sessions

      - Session 1 (09:00:00 – 10:00:00, ended): 50m 0s; 2 solved, 0 attempted, 0 postponed, 0 skipped
      - Session 2 (14:00:00 – 15:00:00, ended): 40m 0s; 1 solved, 1 attempted, 0 postponed, 0 skipped

      ## Problems

      | ID | Name | Rating | Outcome | Time | Link |
      | --- | --- | --- | --- | --- | --- |
      | 1000A | Alpha \\| One | 800 | solved | 20m 0s | [link](https://codeforces.com/problemset/problem/1000/A) |
      | 1000B | not tracked | 1200 | solved | 30m 0s | not tracked |
      | 1000C | Gamma | 1200 | solved | 40m 0s | [link](https://codeforces.com/problemset/problem/1000/C) |
      | local:mystery | not tracked | not tracked | attempted | not tracked | not tracked |

      ## Reflection

      Focused on greedy proofs.
      "
    `)
  })

  it('omits average time per solved problem when fewer than 3 solved problems have tracked time', () => {
    const data = aggregateDailyReport({
      localDate: '2026-12-28',
      timeZone: 'UTC',
      sessions: [{ id: 1, startedAt: '2026-12-28T10:00:00.000Z', endedAt: null, status: 'paused' }],
      sessionProblems: [
        {
          sessionId: 1,
          problemId: 1,
          position: 0,
          outcome: 'solved',
          outcomeAt: '2026-12-28T10:15:00.000Z'
        },
        {
          sessionId: 1,
          problemId: 2,
          position: 1,
          outcome: 'solved',
          outcomeAt: '2026-12-28T10:30:00.000Z'
        },
        {
          sessionId: 1,
          problemId: 3,
          position: 2,
          outcome: 'solved',
          outcomeAt: '2026-12-28T10:35:00.000Z'
        }
      ],
      segments: [
        {
          id: 1,
          sessionId: 1,
          problemId: 1,
          startedAt: '2026-12-28T10:00:00.000Z',
          endedAt: '2026-12-28T10:15:00.000Z',
          lastSeenAt: '2026-12-28T10:15:00.000Z',
          edited: false
        },
        {
          id: 2,
          sessionId: 1,
          problemId: 2,
          startedAt: '2026-12-28T10:15:00.000Z',
          endedAt: '2026-12-28T10:30:00.000Z',
          lastSeenAt: '2026-12-28T10:30:00.000Z',
          edited: false
        }
      ],
      problemsById: new Map(),
      reflection: ''
    })

    expect(data.solvedWithTimeCount).toBe(2)
    expect(data.avgTimePerSolvedMs).toBeNull()
    const md = renderDailyReportMarkdown(data)
    expect(md).toContain(
      'not tracked (requires at least 3 solved problems with tracked time; 2 recorded)'
    )
    expect(md).toContain('No reflection recorded.')
  })

  it('splits segments across local midnight boundaries', () => {
    const common = {
      timeZone: 'UTC',
      sessions: [
        {
          id: 1,
          startedAt: '2026-12-27T23:30:00.000Z',
          endedAt: '2026-12-28T00:45:00.000Z',
          status: 'ended' as const
        }
      ],
      sessionProblems: [],
      segments: [
        {
          id: 1,
          sessionId: 1,
          problemId: 1,
          startedAt: '2026-12-27T23:30:00.000Z',
          endedAt: '2026-12-28T00:45:00.000Z',
          lastSeenAt: '2026-12-28T00:45:00.000Z',
          edited: false
        }
      ],
      problemsById: new Map(),
      reflection: ''
    }

    const day1 = aggregateDailyReport({ ...common, localDate: '2026-12-27' })
    const day2 = aggregateDailyReport({ ...common, localDate: '2026-12-28' })
    expect(day1.totalActiveTimeMs).toBe(30 * 60_000)
    expect(day2.totalActiveTimeMs).toBe(45 * 60_000)
  })

  it('orders index.md newest first with markdown links', () => {
    const index = renderReportsIndexMarkdown([
      {
        localDate: '2026-12-26',
        sessionCount: 1,
        totalActiveTimeMs: 600_000,
        hasTrackedTime: true,
        counts: { solved: 1, attempted: 0, postponed: 0, skipped: 0 },
        hasActivity: true
      },
      {
        localDate: '2026-12-28',
        sessionCount: 0,
        totalActiveTimeMs: 0,
        hasTrackedTime: false,
        counts: { solved: 0, attempted: 0, postponed: 0, skipped: 0 },
        hasActivity: false
      }
    ])

    expect(index.indexOf('2026-12-28')).toBeLessThan(index.indexOf('2026-12-26'))
    expect(index).toContain('- [2026-12-28](markdown/2026-12-28.md) — no activity')
    expect(index).toContain(
      '- [2026-12-26](markdown/2026-12-26.md) — 1 session, 10m 0s, 1 solved, 0 attempted'
    )
  })
})

describe('ReportService, reflection preservation, atomic writes, and migration 007', () => {
  it('writes atomically, preserves DB reflection over hand-edited file, updates index, and leaves no temp files', async () => {
    const workspace = makeTempDir('cf-reports-ws-')
    const dbDir = makeTempDir('cf-reports-db-')
    const ctx = await initializeDatabase(path.join(dbDir, 'companion.db'))
    try {
      const p1 = seedProblem(ctx, {
        key: '100:A',
        contestId: 100,
        idx: 'A',
        name: 'Test A',
        groupRating: 800
      })
      const started = ctx.sessions.startSession({ problemIds: [p1] })
      ctx.db
        .prepare('UPDATE practice_sessions SET started_at = ?, last_seen_at = ? WHERE id = ?;')
        .run('2026-12-28T08:00:00.000Z', '2026-12-28T08:10:00.000Z', started.session.id)
      ctx.db
        .prepare(
          'UPDATE time_segments SET started_at = ?, ended_at = ?, last_seen_at = ? WHERE session_id = ?;'
        )
        .run(
          '2026-12-28T08:00:00.000Z',
          '2026-12-28T08:10:00.000Z',
          '2026-12-28T08:10:00.000Z',
          started.session.id
        )
      ctx.db
        .prepare(
          "UPDATE session_problems SET outcome = 'solved', outcome_at = ? WHERE session_id = ?;"
        )
        .run('2026-12-28T08:10:00.000Z', started.session.id)
      ctx.db
        .prepare("UPDATE practice_sessions SET status = 'ended', ended_at = ? WHERE id = ?;")
        .run('2026-12-28T08:10:00.000Z', started.session.id)

      const service = new ReportService({ timeZone: 'UTC', debounceMs: 20, backoffMs: [0, 0, 0] })
      service.attachWorkspace(workspace, ctx)

      await service.setReflection('2026-12-28', 'Saved in SQLite.')
      const reportPath = path.join(workspace, 'reports', 'markdown', '2026-12-28.md')
      const indexPath = path.join(workspace, 'reports', 'index.md')
      expect(existsSync(reportPath)).toBe(true)
      expect(readFileSync(reportPath, 'utf8')).toContain('Saved in SQLite.')
      expect(existsSync(indexPath)).toBe(true)

      // Hand-edit the markdown file: regeneration must overwrite it with the DB reflection.
      writeFileSync(reportPath, '# Tampered\n\n## Reflection\n\nHand edited text.\n', 'utf8')
      const regen = await service.regenerate('2026-12-28')
      expect(regen.ok).toBe(true)
      const afterRegen = readFileSync(reportPath, 'utf8')
      expect(afterRegen).toContain('Saved in SQLite.')
      expect(afterRegen).not.toContain('Hand edited text.')

      // New date creates a new file and updates index ordering.
      await service.setReflection('2026-12-29', 'Next day note.')
      const nextDayPath = path.join(workspace, 'reports', 'markdown', '2026-12-29.md')
      expect(existsSync(nextDayPath)).toBe(true)
      expect(readFileSync(nextDayPath, 'utf8')).toContain('No activity recorded on this date.')
      expect(readFileSync(nextDayPath, 'utf8')).toContain('Next day note.')

      const mdFiles = readdirSync(path.join(workspace, 'reports', 'markdown'))
      expect(mdFiles.sort()).toEqual(['2026-12-28.md', '2026-12-29.md'])
      const indexContent = readFileSync(indexPath, 'utf8')
      expect(indexContent.indexOf('2026-12-29')).toBeLessThan(indexContent.indexOf('2026-12-28'))
      expect(service.getStatus().lastWrittenAt).not.toBeNull()
      expect(service.getStatus().lastError).toBeNull()
    } finally {
      ctx.close()
    }
  })

  it('writes nothing when disabled and does not throw on write failures', async () => {
    const workspace = makeTempDir('cf-reports-dis-')
    const dbDir = makeTempDir('cf-reports-dis-db-')
    const ctx = await initializeDatabase(path.join(dbDir, 'companion.db'))
    try {
      const service = new ReportService({ timeZone: 'UTC', backoffMs: [0, 0, 0] })
      service.attachWorkspace(workspace, ctx)
      service.setPrefs({ enabled: false })

      const skipped = await service.regenerate('2026-12-28')
      expect(skipped.ok).toBe(true)
      expect(skipped.skipped).toBe(true)
      expect(existsSync(path.join(workspace, 'reports'))).toBe(false)

      // Enable and inject a failing fs adapter (EBUSY) to ensure non-throwing error capture.
      service.setPrefs({ enabled: true })
      const failingFs: ReportFsAdapter = {
        realpath: (p) => Promise.resolve(p),
        lstat: () => Promise.reject(Object.assign(new Error('ENOENT'), { code: 'ENOENT' })),
        mkdir: () => Promise.resolve(undefined),
        open: () =>
          Promise.resolve({
            writeFile: () => Promise.resolve(),
            sync: () => Promise.resolve(),
            close: () => Promise.resolve()
          }),
        rename: () => Promise.reject(Object.assign(new Error('EBUSY'), { code: 'EBUSY' })),
        unlink: () => Promise.resolve(),
        readdir: () => Promise.resolve([])
      }
      const failingService = new ReportService({
        timeZone: 'UTC',
        backoffMs: [0, 0, 0],
        fs: failingFs
      })
      failingService.attachWorkspace(workspace, ctx)
      const failed = await failingService.regenerate('2026-12-28')
      expect(failed.ok).toBe(false)
      expect(failed.error).toContain('EBUSY')
      expect(failingService.getStatus().lastError).toContain('EBUSY')
    } finally {
      ctx.close()
    }
  })

  it('rejects overly long reflection text in IPC validator', () => {
    expect(() =>
      validateReportSetReflectionRequest({ localDate: '2026-12-28', text: 'x'.repeat(10_001) })
    ).toThrow()
    expect(() =>
      validateReportSetReflectionRequest({ localDate: 'not-a-date', text: 'ok' })
    ).toThrow()
  })

  it('applies migration 007 on a copy of an existing v6 database with automatic backup', async () => {
    const dir = makeTempDir('cf-reports-mig-')
    const dbPath = path.join(dir, 'v6.db')
    const migrationsDir = path.join(dir, 'migrations-v6')
    mkdirSync(migrationsDir, { recursive: true })
    for (const m of BUILTIN_MIGRATIONS.filter((item) => item.version <= 6)) {
      writeFileSync(
        path.join(migrationsDir, `${String(m.version).padStart(3, '0')}_${m.name}.sql`),
        m.sql,
        'utf8'
      )
    }

    const db = openDatabase(dbPath)
    try {
      const first = await runMigrations(db, { dbPath, migrationsDir })
      expect(first.currentVersion).toBe(6)
      const upgraded = await runMigrations(db, { dbPath })
      expect(upgraded.appliedVersions).toEqual([7])
      expect(upgraded.currentVersion).toBe(7)
      expect(upgraded.backupPath).not.toBeNull()
      expect(existsSync(upgraded.backupPath!)).toBe(true)

      const row = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'daily_notes';")
        .get() as { name: string } | undefined
      expect(row?.name).toBe('daily_notes')
    } finally {
      db.close()
    }
  })
})
