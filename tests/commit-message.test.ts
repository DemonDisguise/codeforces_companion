import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  aggregateDailyReport,
  formatSuggestedCommitMessage,
  type DailyReportData,
  type ReportProblemMetadata,
  type ReportSessionInput,
  type ReportSessionProblemInput
} from '../src/core'
import {
  buildDailyReportDataFromDb,
  initializeDatabase,
  type DatabaseContext
} from '../src/database'
import { validateCommitMessageRequest, validateCopyCommitMessageRequest } from '../src/shared/ipc'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})

function makeProblem(id: number, contestId: number, idx: string): ReportProblemMetadata {
  return {
    id,
    key: `${contestId}:${idx}`,
    contestId,
    idx,
    name: `Problem ${contestId}${idx}`,
    groupRating: 800,
    catalogueRating: 800,
    url: `https://codeforces.com/problemset/problem/${contestId}/${idx}`
  }
}

function makeReport(options: {
  localDate: string
  timeZone?: string
  sessions?: ReportSessionInput[]
  sessionProblems: ReportSessionProblemInput[]
  problems: ReportProblemMetadata[]
}): DailyReportData {
  const problemsById = new Map<number, ReportProblemMetadata>()
  for (const p of options.problems) {
    problemsById.set(p.id, p)
  }
  const sessions: ReportSessionInput[] = options.sessions ?? [
    {
      id: 1,
      startedAt: `${options.localDate}T08:00:00.000Z`,
      endedAt: `${options.localDate}T10:00:00.000Z`,
      status: 'ended'
    }
  ]
  return aggregateDailyReport({
    localDate: options.localDate,
    timeZone: options.timeZone ?? 'UTC',
    sessions,
    sessionProblems: options.sessionProblems,
    segments: [],
    problemsById,
    reflection: ''
  })
}

function insertProblemRow(ctx: DatabaseContext, contestId: number, idx: string): number {
  const res = ctx.db
    .prepare(
      `INSERT INTO problems (key, contest_id, idx, name, group_rating, catalogue_rating, url, status, created_at)
       VALUES (?, ?, ?, ?, 800, 800, ?, 'solved', '2026-12-28T00:00:00.000Z');`
    )
    .run(
      `${contestId}:${idx}`,
      contestId,
      idx,
      `Problem ${contestId}${idx}`,
      `https://codeforces.com/problemset/problem/${contestId}/${idx}`
    )
  return Number(res.lastInsertRowid)
}

describe('formatSuggestedCommitMessage', () => {
  it('returns null when there is no activity on the date', () => {
    const report = makeReport({
      localDate: '2026-12-28',
      sessions: [],
      sessionProblems: [],
      problems: []
    })
    expect(formatSuggestedCommitMessage('2026-12-28', report)).toBeNull()
  })

  it('ignores skipped, later, and pending outcomes and returns null if none are solved/attempted', () => {
    const problems = [makeProblem(1, 4, 'A'), makeProblem(2, 71, 'A'), makeProblem(3, 1367, 'B')]
    const report = makeReport({
      localDate: '2026-12-28',
      problems,
      sessionProblems: [
        {
          sessionId: 1,
          problemId: 1,
          position: 0,
          outcome: 'skipped',
          outcomeAt: '2026-12-28T08:10:00.000Z'
        },
        {
          sessionId: 1,
          problemId: 2,
          position: 1,
          outcome: 'later',
          outcomeAt: '2026-12-28T08:20:00.000Z'
        },
        {
          sessionId: 1,
          problemId: 3,
          position: 2,
          outcome: 'pending',
          outcomeAt: '2026-12-28T08:30:00.000Z'
        }
      ]
    })
    expect(formatSuggestedCommitMessage('2026-12-28', report)).toBeNull()
  })

  it('formats a single solved problem and omits attempted when 0', () => {
    const report = makeReport({
      localDate: '2026-12-28',
      problems: [makeProblem(1, 4, 'A')],
      sessionProblems: [
        {
          sessionId: 1,
          problemId: 1,
          position: 0,
          outcome: 'solved',
          outcomeAt: '2026-12-28T08:15:00.000Z'
        }
      ]
    })
    expect(formatSuggestedCommitMessage('2026-12-28', report)).toBe(
      'Practice 2026-12-28: solved 1 (4A)'
    )
  })

  it('formats attempted only and omits solved when 0', () => {
    const report = makeReport({
      localDate: '2026-12-28',
      problems: [makeProblem(1, 4, 'A'), makeProblem(2, 71, 'A')],
      sessionProblems: [
        {
          sessionId: 1,
          problemId: 1,
          position: 0,
          outcome: 'attempted',
          outcomeAt: '2026-12-28T08:15:00.000Z'
        },
        {
          sessionId: 1,
          problemId: 2,
          position: 1,
          outcome: 'attempted',
          outcomeAt: '2026-12-28T08:30:00.000Z'
        }
      ]
    })
    expect(formatSuggestedCommitMessage('2026-12-28', report)).toBe(
      'Practice 2026-12-28: attempted 2'
    )
  })

  it('formats multiple solved plus attempted, ordering solved keys by outcome time', () => {
    const problems = [
      makeProblem(1, 4, 'A'),
      makeProblem(2, 71, 'A'),
      makeProblem(3, 1367, 'B'),
      makeProblem(4, 200, 'C')
    ]
    const report = makeReport({
      localDate: '2026-12-13',
      problems,
      sessionProblems: [
        {
          sessionId: 1,
          problemId: 3,
          position: 0,
          outcome: 'solved',
          outcomeAt: '2026-12-13T09:00:00.000Z'
        },
        {
          sessionId: 1,
          problemId: 1,
          position: 1,
          outcome: 'solved',
          outcomeAt: '2026-12-13T08:10:00.000Z'
        },
        {
          sessionId: 1,
          problemId: 2,
          position: 2,
          outcome: 'solved',
          outcomeAt: '2026-12-13T08:40:00.000Z'
        },
        {
          sessionId: 1,
          problemId: 4,
          position: 3,
          outcome: 'attempted',
          outcomeAt: '2026-12-13T09:20:00.000Z'
        }
      ]
    })
    const first = formatSuggestedCommitMessage('2026-12-13', report)
    const second = formatSuggestedCommitMessage('2026-12-13', report)
    expect(first).toBe('Practice 2026-12-13: solved 3 (4A, 71A, 1367B), attempted 1')
    expect(second).toBe(first)
  })

  it('truncates solved list after 8 problems and appends +K more inside parentheses', () => {
    const specs: Array<[number, string]> = [
      [10, 'A'],
      [20, 'A'],
      [30, 'A'],
      [40, 'A'],
      [50, 'A'],
      [60, 'A'],
      [70, 'A'],
      [80, 'A'],
      [90, 'A'],
      [100, 'A'],
      [110, 'A']
    ]
    const problems = specs.map(([contestId, idx], i) => makeProblem(i + 1, contestId, idx))
    const sessionProblems: ReportSessionProblemInput[] = specs.map((_, i) => ({
      sessionId: 1,
      problemId: i + 1,
      position: i,
      outcome: 'solved',
      outcomeAt: `2026-12-28T08:${String(i * 4).padStart(2, '0')}:00.000Z`
    }))
    const report = makeReport({
      localDate: '2026-12-28',
      problems,
      sessionProblems
    })
    expect(formatSuggestedCommitMessage('2026-12-28', report)).toBe(
      'Practice 2026-12-28: solved 11 (10A, 20A, 30A, 40A, 50A, 60A, 70A, 80A, +3 more)'
    )
  })

  it('excludes outcomes on a different local date and respects non-UTC midnight boundaries', () => {
    // Asia/Kolkata is UTC+05:30
    // 2026-12-28T18:29:00Z -> 2026-12-28 23:59 IST
    // 2026-12-28T18:31:00Z -> 2026-12-29 00:01 IST
    const problems = [makeProblem(1, 4, 'A'), makeProblem(2, 71, 'A'), makeProblem(3, 100, 'C')]
    const sessionProblems: ReportSessionProblemInput[] = [
      {
        sessionId: 1,
        problemId: 1,
        position: 0,
        outcome: 'solved',
        outcomeAt: '2026-12-28T18:29:00.000Z'
      },
      {
        sessionId: 1,
        problemId: 2,
        position: 1,
        outcome: 'solved',
        outcomeAt: '2026-12-28T18:31:00.000Z'
      },
      {
        sessionId: 1,
        problemId: 3,
        position: 2,
        outcome: 'attempted',
        outcomeAt: '2026-12-27T18:20:00.000Z' // 2026-12-27 23:50 IST
      }
    ]
    const sessions: ReportSessionInput[] = [
      {
        id: 1,
        startedAt: '2026-12-28T18:00:00.000Z',
        endedAt: '2026-12-28T19:00:00.000Z',
        status: 'ended'
      }
    ]

    const day28 = makeReport({
      localDate: '2026-12-28',
      timeZone: 'Asia/Kolkata',
      sessions,
      sessionProblems,
      problems
    })
    const day29 = makeReport({
      localDate: '2026-12-29',
      timeZone: 'Asia/Kolkata',
      sessions,
      sessionProblems,
      problems
    })

    expect(formatSuggestedCommitMessage('2026-12-28', day28)).toBe(
      'Practice 2026-12-28: solved 1 (4A)'
    )
    expect(formatSuggestedCommitMessage('2026-12-29', day29)).toBe(
      'Practice 2026-12-29: solved 1 (71A)'
    )
  })

  it('aggregates a multi-session day from SQLite matching the daily report data', async () => {
    const userDataDir = makeTempDir('cf-s54-userdata-')
    const dbPath = path.join(userDataDir, 'companion.db')
    const context = await initializeDatabase(dbPath)
    try {
      const p1 = insertProblemRow(context, 4, 'A')
      const p2 = insertProblemRow(context, 71, 'A')
      const p3 = insertProblemRow(context, 1367, 'B')
      const p4 = insertProblemRow(context, 231, 'A')

      const s1 = Number(
        context.db
          .prepare(
            `INSERT INTO practice_sessions (started_at, ended_at, status, last_seen_at)
             VALUES ('2026-12-28T09:00:00.000Z', '2026-12-28T10:00:00.000Z', 'ended', '2026-12-28T10:00:00.000Z');`
          )
          .run().lastInsertRowid
      )
      const s2 = Number(
        context.db
          .prepare(
            `INSERT INTO practice_sessions (started_at, ended_at, status, last_seen_at)
             VALUES ('2026-12-28T14:00:00.000Z', '2026-12-28T15:00:00.000Z', 'ended', '2026-12-28T15:00:00.000Z');`
          )
          .run().lastInsertRowid
      )

      const insertSp = context.db.prepare(
        `INSERT INTO session_problems (session_id, problem_id, position, outcome, outcome_at)
         VALUES (?, ?, ?, ?, ?);`
      )
      insertSp.run(s1, p3, 0, 'solved', '2026-12-28T09:40:00.000Z')
      insertSp.run(s1, p4, 1, 'skipped', '2026-12-28T09:50:00.000Z')
      insertSp.run(s2, p1, 0, 'solved', '2026-12-28T14:15:00.000Z')
      insertSp.run(s2, p2, 1, 'attempted', '2026-12-28T14:45:00.000Z')

      const report = buildDailyReportDataFromDb(context.db, '2026-12-28', 'UTC')
      expect(report.sessionCount).toBe(2)
      expect(report.counts).toEqual({ solved: 2, attempted: 1, postponed: 0, skipped: 1 })
      expect(formatSuggestedCommitMessage('2026-12-28', report)).toBe(
        'Practice 2026-12-28: solved 2 (1367B, 4A), attempted 1'
      )
    } finally {
      context.db.close()
    }
  })

  it('validates commit message IPC requests', () => {
    expect(validateCommitMessageRequest(undefined)).toEqual({})
    expect(validateCommitMessageRequest({ localDate: '2026-12-28' })).toEqual({
      localDate: '2026-12-28'
    })
    expect(() => validateCommitMessageRequest({ localDate: '2026-13-01' })).toThrow()
    expect(() => validateCommitMessageRequest('bad')).toThrow()

    expect(
      validateCopyCommitMessageRequest({ text: 'Practice 2026-12-28: solved 1 (4A)' })
    ).toEqual({ text: 'Practice 2026-12-28: solved 1 (4A)' })
    expect(() => validateCopyCommitMessageRequest({ text: '   ' })).toThrow()
    expect(() => validateCopyCommitMessageRequest({ text: 'x'.repeat(2001) })).toThrow()
  })
})
