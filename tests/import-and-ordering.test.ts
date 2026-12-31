import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { compareProblemOrder, parseCodeforcesId, scanWorkspace } from '../src/core'
import { addTodoProblem, commitWorkspaceImport, initializeDatabase } from '../src/database'
import {
  getAllowedImportStatuses,
  validateAddProblemRequest,
  validateCommitImportRequest,
  validateProblemListFilter
} from '../src/shared/ipc'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
    }
  }
})

describe('import consistency, idempotency, conflicts, ordering, and add-problem', () => {
  it('enforces location-consistent allowed import statuses', () => {
    expect(getAllowedImportStatuses('root', true, false)).toEqual(['solved', 'unreviewed'])
    expect(getAllowedImportStatuses('todo', true, false)).toEqual(['todo', 'unreviewed'])
    expect(getAllowedImportStatuses('attempted', true, false)).toEqual(['attempted', 'unreviewed'])
    expect(getAllowedImportStatuses('later', true, false)).toEqual(['later', 'unreviewed'])
    expect(getAllowedImportStatuses('root', false, false)).toEqual(['unreviewed'])
    expect(getAllowedImportStatuses('todo', true, true)).toEqual(['unreviewed'])
  })

  it('persists import with history, handles unrecognised files, and is idempotent on re-import', async () => {
    const workspace = makeTempDir('cf-s22-ws-')
    mkdirSync(path.join(workspace, 'r_800', 'todo'), { recursive: true })
    mkdirSync(path.join(workspace, 'r_1200', 'attempted'), { recursive: true })
    mkdirSync(path.join(workspace, 'r_1200', 'later'), { recursive: true })

    writeFileSync(path.join(workspace, 'r_800', '4A.py'), '# 4A\n', 'utf8')
    writeFileSync(path.join(workspace, 'r_800', 'notes.py'), '# unrecognised\n', 'utf8')
    writeFileSync(path.join(workspace, 'r_800', 'todo', '71a.py'), '', 'utf8')
    writeFileSync(path.join(workspace, 'r_1200', 'attempted', '1367B-even.py'), '', 'utf8')
    writeFileSync(path.join(workspace, 'r_1200', 'later', '1900c2.py'), '', 'utf8')

    const dbDir = makeTempDir('cf-s22-db-')
    const ctx = await initializeDatabase(path.join(dbDir, 'companion.db'))

    try {
      const scan1 = await scanWorkspace(workspace)
      const result1 = commitWorkspaceImport({
        db: ctx.db,
        problemsRepo: ctx.problems,
        statusHistoryRepo: ctx.statusHistory,
        scan: scan1,
        decisions: {
          'r_800/4A.py': 'solved',
          'r_800/notes.py': 'unreviewed',
          'r_800/todo/71a.py': 'todo',
          'r_1200/attempted/1367B-even.py': 'attempted',
          'r_1200/later/1900c2.py': 'later'
        }
      })

      expect(result1).toEqual({
        importedCount: 5,
        skippedExistingCount: 0,
        skippedConflictCount: 0,
        unrecognisedCount: 1
      })

      const p4a = ctx.problems.findByKey('4:A')
      expect(p4a?.status).toBe('solved')
      expect(p4a?.groupRating).toBe(800)
      expect(p4a?.relPath).toBe('r_800/4A.py')
      expect(p4a?.solvedAt).not.toBeNull()

      const pNotes = ctx.problems.findByKey('local:r_800/notes.py')
      expect(pNotes?.status).toBe('unreviewed')
      expect(pNotes?.contestId).toBeNull()
      expect(pNotes?.idx).toBeNull()
      expect(pNotes?.groupRating).toBe(800)

      const history4a = ctx.statusHistory.listByProblem(p4a!.id)
      expect(history4a).toHaveLength(1)
      expect(history4a[0]?.reason).toBe('import')
      expect(history4a[0]?.fromStatus).toBeNull()
      expect(history4a[0]?.toStatus).toBe('solved')

      // Simulate later status change on 71:A and a new file added to workspace
      ctx.problems.upsertByKey({
        key: '71:A',
        contestId: 71,
        idx: 'A',
        status: 'attempted'
      })
      writeFileSync(path.join(workspace, 'r_800', '231a.py'), '', 'utf8')

      const scan2 = await scanWorkspace(workspace)
      const result2 = commitWorkspaceImport({
        db: ctx.db,
        problemsRepo: ctx.problems,
        statusHistoryRepo: ctx.statusHistory,
        scan: scan2,
        decisions: {
          'r_800/4A.py': 'unreviewed',
          'r_800/notes.py': 'unreviewed',
          'r_800/todo/71a.py': 'todo',
          'r_1200/attempted/1367B-even.py': 'attempted',
          'r_1200/later/1900c2.py': 'later',
          'r_800/231a.py': 'solved'
        }
      })

      expect(result2).toEqual({
        importedCount: 1,
        skippedExistingCount: 5,
        skippedConflictCount: 0,
        unrecognisedCount: 0
      })

      // Existing problems keep their status and history
      expect(ctx.problems.findByKey('4:A')?.status).toBe('solved')
      expect(ctx.problems.findByKey('71:A')?.status).toBe('attempted')
      expect(ctx.statusHistory.listByProblem(p4a!.id)).toHaveLength(1)

      // New file was added
      expect(ctx.problems.findByKey('231:A')?.status).toBe('solved')
      // Workspace files were not moved or deleted
      expect(readdirSync(path.join(workspace, 'r_800', 'todo'))).toEqual(['71a.py'])
    } finally {
      ctx.close()
    }
  })

  it('rejects inconsistent import decisions and rolls back atomically', async () => {
    const workspace = makeTempDir('cf-s22-inconsistent-')
    mkdirSync(path.join(workspace, 'r_800', 'todo'), { recursive: true })
    writeFileSync(path.join(workspace, 'r_800', '4A.py'), '', 'utf8')
    writeFileSync(path.join(workspace, 'r_800', 'todo', '71a.py'), '', 'utf8')

    const ctx = await initializeDatabase(':memory:')
    try {
      const scan = await scanWorkspace(workspace)
      expect(() =>
        commitWorkspaceImport({
          db: ctx.db,
          problemsRepo: ctx.problems,
          statusHistoryRepo: ctx.statusHistory,
          scan,
          decisions: {
            'r_800/4A.py': 'solved',
            'r_800/todo/71a.py': 'solved'
          }
        })
      ).toThrow(/not allowed/i)

      expect(ctx.problems.list()).toHaveLength(0)
    } finally {
      ctx.close()
    }
  })

  it('skips duplicate-key conflicts during import', async () => {
    const workspace = makeTempDir('cf-s22-conflict-')
    mkdirSync(path.join(workspace, 'r_800', 'todo'), { recursive: true })
    writeFileSync(path.join(workspace, 'r_800', '4a.py'), '', 'utf8')
    writeFileSync(path.join(workspace, 'r_800', 'todo', '4A.py'), '', 'utf8')
    writeFileSync(path.join(workspace, 'r_800', '71a.py'), '', 'utf8')

    const ctx = await initializeDatabase(':memory:')
    try {
      const scan = await scanWorkspace(workspace)
      expect(scan.conflicts).toHaveLength(1)

      const result = commitWorkspaceImport({
        db: ctx.db,
        problemsRepo: ctx.problems,
        statusHistoryRepo: ctx.statusHistory,
        scan,
        decisions: {
          'r_800/71a.py': 'solved'
        }
      })

      expect(result).toEqual({
        importedCount: 1,
        skippedExistingCount: 0,
        skippedConflictCount: 2,
        unrecognisedCount: 0
      })
      expect(ctx.problems.findByKey('4:A')).toBeNull()
      expect(ctx.problems.findByKey('71:A')?.status).toBe('solved')
    } finally {
      ctx.close()
    }
  })

  it('sorts problems numerically by contest then index and filters by search/tag/rating', async () => {
    const ctx = await initializeDatabase(':memory:')
    try {
      const inputs = [
        {
          key: '1900:C10',
          contestId: 1900,
          idx: 'C10',
          groupRating: 1600,
          status: 'todo' as const
        },
        { key: '1900:C2', contestId: 1900, idx: 'C2', groupRating: 1600, status: 'todo' as const },
        { key: '71:A', contestId: 71, idx: 'A', groupRating: 800, status: 'solved' as const },
        {
          key: 'local:r_800/notes.py',
          contestId: null,
          idx: null,
          groupRating: 800,
          status: 'unreviewed' as const,
          relPath: 'r_800/notes.py'
        },
        { key: '4:A', contestId: 4, idx: 'A', groupRating: 800, status: 'solved' as const },
        { key: '1900:C1', contestId: 1900, idx: 'C1', groupRating: 1600, status: 'todo' as const },
        {
          key: '1367:B',
          contestId: 1367,
          idx: 'B',
          name: 'Even Array',
          groupRating: 800,
          status: 'attempted' as const
        }
      ]
      for (const item of inputs) {
        const rec = ctx.problems.upsertByKey(item)
        if (item.key === '1367:B') {
          ctx.problems.replaceTags(rec.id, ['greedy', 'math'])
        }
      }

      const lib = ctx.problems.getLibrary()
      expect(lib.problems.map((p) => p.key)).toEqual([
        '4:A',
        '71:A',
        '1367:B',
        '1900:C1',
        '1900:C2',
        '1900:C10',
        'local:r_800/notes.py'
      ])
      expect(lib.counts).toEqual({
        all: 7,
        todo: 3,
        attempted: 1,
        later: 0,
        solved: 2,
        unreviewed: 1
      })
      expect(lib.availableRatings).toEqual([800, 1600])
      expect(lib.availableTags).toEqual(['greedy', 'math'])

      // Compact ID search and tag filter
      expect(ctx.problems.getLibrary({ search: '1367b' }).problems.map((p) => p.key)).toEqual([
        '1367:B'
      ])
      expect(ctx.problems.getLibrary({ tag: 'greedy' }).problems.map((p) => p.key)).toEqual([
        '1367:B'
      ])
      expect(
        compareProblemOrder(
          { contestId: 4, idx: 'A', key: '4:A' },
          { contestId: 71, idx: 'A', key: '71:A' }
        )
      ).toBeLessThan(0)
    } finally {
      ctx.close()
    }
  })

  it('validates and adds a todo problem without creating any file', async () => {
    expect(parseCodeforcesId('1367b')).toEqual({
      contestId: 1367,
      problemIndex: 'B',
      canonicalKey: '1367:B',
      displayId: '1367B'
    })
    expect(parseCodeforcesId('1900:c1')?.canonicalKey).toBe('1900:C1')
    expect(parseCodeforcesId('0A')).toBeNull()
    expect(parseCodeforcesId('4A_extra')).toBeNull()
    expect(parseCodeforcesId('123')).toBeNull()

    const ctx = await initializeDatabase(':memory:')
    try {
      const added = addTodoProblem({
        db: ctx.db,
        problemsRepo: ctx.problems,
        statusHistoryRepo: ctx.statusHistory,
        problemId: '1367b',
        groupRating: 800
      })

      expect(added.key).toBe('1367:B')
      expect(added.displayId).toBe('1367B')
      expect(added.status).toBe('todo')
      expect(added.groupRating).toBe(800)
      expect(added.relPath).toBeNull()
      expect(added.folder).toBeNull()

      const history = ctx.statusHistory.listByProblem(added.id)
      expect(history).toHaveLength(1)
      expect(history[0]?.reason).toBe('user')
      expect(history[0]?.toStatus).toBe('todo')

      expect(() =>
        addTodoProblem({
          db: ctx.db,
          problemsRepo: ctx.problems,
          statusHistoryRepo: ctx.statusHistory,
          problemId: '1367B',
          groupRating: 800
        })
      ).toThrow(/already in your library/i)

      expect(() =>
        addTodoProblem({
          db: ctx.db,
          problemsRepo: ctx.problems,
          statusHistoryRepo: ctx.statusHistory,
          problemId: 'bad-id',
          groupRating: 800
        })
      ).toThrow(/Invalid Codeforces problem ID/i)

      expect(() =>
        addTodoProblem({
          db: ctx.db,
          problemsRepo: ctx.problems,
          statusHistoryRepo: ctx.statusHistory,
          problemId: '4A',
          groupRating: 700
        })
      ).toThrow(/r_800 and r_3500/i)
    } finally {
      ctx.close()
    }
  })

  it('validates import and add-problem IPC payloads', () => {
    expect(
      validateCommitImportRequest({
        workspacePath: 'C:\\cf',
        decisions: { 'r_800/4a.py': 'solved' }
      })
    ).toEqual({
      workspacePath: 'C:\\cf',
      decisions: { 'r_800/4a.py': 'solved' }
    })
    expect(() =>
      validateCommitImportRequest({
        workspacePath: 'C:\\cf',
        decisions: { 'r_800/4a.py': 'invalid' }
      })
    ).toThrow()

    expect(validateProblemListFilter({ status: 'todo', rating: 800, search: ' 4A ' })).toEqual({
      status: 'todo',
      rating: 800,
      search: '4A'
    })
    expect(() => validateProblemListFilter({ status: 'bogus' })).toThrow()

    expect(validateAddProblemRequest({ problemId: ' 4A ', groupRating: 800 })).toEqual({
      problemId: '4A',
      groupRating: 800
    })
    expect(() => validateAddProblemRequest({ problemId: '', groupRating: 800 })).toThrow()
    expect(() => validateAddProblemRequest({ problemId: '4A', groupRating: 500 })).toThrow()
  })
})
