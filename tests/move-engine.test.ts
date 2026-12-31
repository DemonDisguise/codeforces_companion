import { existsSync } from 'fs'
import * as fsPromises from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  executeMove,
  LOCKED_FILE_MESSAGE,
  nodeMoveFileSystem,
  planMove,
  type MoveFileSystem
} from '../src/core'
import {
  addTodoProblem,
  applyProblemStatusChange,
  initializeDatabase,
  previewProblemStatusChange,
  reconcilePendingJournal,
  type DatabaseContext
} from '../src/database'
import { validateClassifyPreviewRequest, validateRevealFileRequest } from '../src/shared/ipc'

const tempDirs: string[] = []
const openDbs: DatabaseContext[] = []

async function makeTempWorkspace(): Promise<{ root: string; workspace: string; dbPath: string }> {
  const root = await fsPromises.mkdtemp(join(tmpdir(), 'cf-s23-'))
  tempDirs.push(root)
  const workspace = join(root, 'workspace')
  await fsPromises.mkdir(workspace, { recursive: true })
  return { root, workspace, dbPath: join(root, 'companion.db') }
}

async function openTestDb(dbPath: string): Promise<DatabaseContext> {
  const ctx = await initializeDatabase(dbPath)
  openDbs.push(ctx)
  return ctx
}

afterEach(async () => {
  while (openDbs.length > 0) {
    openDbs.pop()?.close()
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await fsPromises.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})

describe('move engine, journal, transitions, and recovery', () => {
  it('supports dry-run planning without touching files or journal', async () => {
    const { workspace, dbPath } = await makeTempWorkspace()
    const db = await openTestDb(dbPath)
    await fsPromises.mkdir(join(workspace, 'r_1200', 'todo'), { recursive: true })
    await fsPromises.writeFile(join(workspace, 'r_1200', 'todo', '1367b.py'), 'print(1)\n', 'utf8')

    const problem = db.problems.upsertByKey({
      key: '1367:B',
      contestId: 1367,
      idx: 'B',
      groupRating: 1200,
      status: 'unreviewed',
      relPath: 'r_1200/todo/1367b.py'
    })

    const preview = await previewProblemStatusChange(
      {
        db: db.db,
        problemsRepo: db.problems,
        statusHistoryRepo: db.statusHistory,
        operationJournalRepo: db.operationJournal,
        workspacePath: workspace
      },
      { problemId: problem.id, toStatus: 'solved' }
    )

    expect(preview.ok).toBe(true)
    expect(preview.needsFileMove).toBe(true)
    expect(preview.sourceRelPath).toBe('r_1200/todo/1367b.py')
    expect(preview.destinationRelPath).toBe('r_1200/1367b.py')
    expect(preview.collision).toBe(false)
    expect(existsSync(join(workspace, 'r_1200', 'todo', '1367b.py'))).toBe(true)
    expect(existsSync(join(workspace, 'r_1200', '1367b.py'))).toBe(false)
    expect(db.operationJournal.listAll()).toHaveLength(0)
  })

  it('moves file safely, records journal done, and updates status + history in one transaction', async () => {
    const { workspace, dbPath } = await makeTempWorkspace()
    const db = await openTestDb(dbPath)
    await fsPromises.mkdir(join(workspace, 'r_1200', 'todo'), { recursive: true })
    await fsPromises.writeFile(join(workspace, 'r_1200', 'todo', '1367b.py'), 'print(42)\n', 'utf8')

    const problem = db.problems.upsertByKey({
      key: '1367:B',
      contestId: 1367,
      idx: 'B',
      groupRating: 1200,
      status: 'unreviewed',
      relPath: 'r_1200/todo/1367b.py'
    })

    const result = await applyProblemStatusChange(
      {
        db: db.db,
        problemsRepo: db.problems,
        statusHistoryRepo: db.statusHistory,
        operationJournalRepo: db.operationJournal,
        workspacePath: workspace
      },
      { problemId: problem.id, toStatus: 'attempted' }
    )

    expect(result.ok).toBe(true)
    expect(result.problem?.status).toBe('attempted')
    expect(result.problem?.relPath).toBe('r_1200/attempted/1367b.py')
    expect(existsSync(join(workspace, 'r_1200', 'todo', '1367b.py'))).toBe(false)
    expect(existsSync(join(workspace, 'r_1200', 'attempted', '1367b.py'))).toBe(true)

    const history = db.statusHistory.listByProblem(problem.id)
    expect(history).toHaveLength(1)
    expect(history[0].fromStatus).toBe('unreviewed')
    expect(history[0].toStatus).toBe('attempted')
    expect(history[0].reason).toBe('user')

    const journal = db.operationJournal.listAll()
    expect(journal).toHaveLength(1)
    expect(journal[0].state).toBe('done')
    expect(journal[0].source).toBe('r_1200/todo/1367b.py')
    expect(journal[0].destination).toBe('r_1200/attempted/1367b.py')
  })

  it('stops on exact and case-insensitive collisions without overwriting', async () => {
    const { workspace, dbPath } = await makeTempWorkspace()
    const db = await openTestDb(dbPath)
    await fsPromises.mkdir(join(workspace, 'r_1000', 'todo'), { recursive: true })
    await fsPromises.writeFile(join(workspace, 'r_1000', 'todo', '100a.py'), 'src\n', 'utf8')
    await fsPromises.writeFile(join(workspace, 'r_1000', '100A.py'), 'existing\n', 'utf8')

    const problem = db.problems.upsertByKey({
      key: '100:A',
      contestId: 100,
      idx: 'A',
      groupRating: 1000,
      status: 'todo',
      relPath: 'r_1000/todo/100a.py'
    })

    const result = await applyProblemStatusChange(
      {
        db: db.db,
        problemsRepo: db.problems,
        statusHistoryRepo: db.statusHistory,
        operationJournalRepo: db.operationJournal,
        workspacePath: workspace,
        caseInsensitive: true
      },
      { problemId: problem.id, toStatus: 'solved' }
    )

    expect(result.ok).toBe(false)
    expect(result.collision).toBe(true)
    expect(result.collidingPath).toBe(join(workspace, 'r_1000', '100A.py'))
    expect(await fsPromises.readFile(join(workspace, 'r_1000', '100A.py'), 'utf8')).toBe(
      'existing\n'
    )
    expect(await fsPromises.readFile(join(workspace, 'r_1000', 'todo', '100a.py'), 'utf8')).toBe(
      'src\n'
    )
    expect(db.problems.findById(problem.id)?.status).toBe('todo')
  })

  it('retries EBUSY/EPERM/EACCES 3 times and fails with actionable message when still locked', async () => {
    const { workspace, dbPath } = await makeTempWorkspace()
    const db = await openTestDb(dbPath)
    await fsPromises.mkdir(join(workspace, 'r_900', 'todo'), { recursive: true })
    await fsPromises.writeFile(join(workspace, 'r_900', 'todo', '50a.py'), 'lockme\n', 'utf8')

    const problem = db.problems.upsertByKey({
      key: '50:A',
      contestId: 50,
      idx: 'A',
      groupRating: 900,
      status: 'todo',
      relPath: 'r_900/todo/50a.py'
    })

    let renameAttempts = 0
    const lockedFs: MoveFileSystem = {
      ...nodeMoveFileSystem,
      rename: async () => {
        renameAttempts += 1
        const err = new Error('Resource busy') as NodeJS.ErrnoException
        err.code = renameAttempts % 2 === 1 ? 'EBUSY' : 'EPERM'
        throw err
      }
    }

    const result = await applyProblemStatusChange(
      {
        db: db.db,
        problemsRepo: db.problems,
        statusHistoryRepo: db.statusHistory,
        operationJournalRepo: db.operationJournal,
        workspacePath: workspace,
        fs: lockedFs,
        backoffMs: [0, 0, 0]
      },
      { problemId: problem.id, toStatus: 'attempted' }
    )

    expect(renameAttempts).toBe(4) // initial + 3 retries
    expect(result.ok).toBe(false)
    expect(result.lockedFileError).toBe(true)
    expect(result.error).toBe(LOCKED_FILE_MESSAGE)
    expect(db.problems.findById(problem.id)?.status).toBe('todo')

    const journal = db.operationJournal.listAll()
    expect(journal).toHaveLength(1)
    expect(journal[0].state).toBe('failed')
    expect(journal[0].error).toBe(LOCKED_FILE_MESSAGE)
  })

  it('handles EXDEV with exclusive-create copy, size+hash verification, then source removal', async () => {
    const { workspace } = await makeTempWorkspace()
    await fsPromises.mkdir(join(workspace, 'r_800', 'todo'), { recursive: true })
    await fsPromises.writeFile(join(workspace, 'r_800', 'todo', '4a.py'), 'watermelon\n', 'utf8')

    const operations: string[] = []
    const exdevFs: MoveFileSystem = {
      ...nodeMoveFileSystem,
      rename: async () => {
        operations.push('rename:EXDEV')
        const err = new Error('Cross-device link') as NodeJS.ErrnoException
        err.code = 'EXDEV'
        throw err
      },
      open: async (path, flags) => {
        operations.push(`open:${flags}`)
        return nodeMoveFileSystem.open(path, flags)
      },
      unlink: async (path) => {
        operations.push('unlink')
        return nodeMoveFileSystem.unlink(path)
      }
    }

    const res = await executeMove({
      workspacePath: workspace,
      sourceRelPath: 'r_800/todo/4a.py',
      destinationRelPath: 'r_800/later/4a.py',
      fs: exdevFs,
      backoffMs: [0, 0, 0]
    })

    expect(res.ok).toBe(true)
    expect(res.method).toBe('copy_verify_unlink')
    expect(operations).toEqual(['rename:EXDEV', 'open:wx', 'unlink'])
    expect(existsSync(join(workspace, 'r_800', 'todo', '4a.py'))).toBe(false)
    expect(await fsPromises.readFile(join(workspace, 'r_800', 'later', '4a.py'), 'utf8')).toBe(
      'watermelon\n'
    )
  })

  it('reconciles pending journal rows on startup after simulated crash', async () => {
    const { workspace, dbPath } = await makeTempWorkspace()
    const db = await openTestDb(dbPath)
    await fsPromises.mkdir(join(workspace, 'r_1400', 'todo'), { recursive: true })

    // Case 1: file already moved to destination before crash
    await fsPromises.writeFile(join(workspace, 'r_1400', '200a.py'), 'solved\n', 'utf8')
    const p1 = db.problems.upsertByKey({
      key: '200:A',
      contestId: 200,
      idx: 'A',
      groupRating: 1400,
      status: 'todo',
      relPath: 'r_1400/todo/200a.py'
    })
    const j1 = db.operationJournal.createPending({
      kind: 'move',
      source: 'r_1400/todo/200a.py',
      destination: 'r_1400/200a.py'
    })

    // Case 2: file remained at source before crash
    await fsPromises.writeFile(join(workspace, 'r_1400', 'todo', '200b.py'), 'still_todo\n', 'utf8')
    const p2 = db.problems.upsertByKey({
      key: '200:B',
      contestId: 200,
      idx: 'B',
      groupRating: 1400,
      status: 'todo',
      relPath: 'r_1400/todo/200b.py'
    })
    const j2 = db.operationJournal.createPending({
      kind: 'move',
      source: 'r_1400/todo/200b.py',
      destination: 'r_1400/attempted/200b.py'
    })

    const report = await reconcilePendingJournal({
      db: db.db,
      problemsRepo: db.problems,
      statusHistoryRepo: db.statusHistory,
      operationJournalRepo: db.operationJournal,
      workspacePath: workspace
    })

    expect(report.reconciledCount).toBe(2)
    expect(db.operationJournal.listPending()).toHaveLength(0)

    const updatedP1 = db.problems.findById(p1.id)
    expect(updatedP1?.status).toBe('solved')
    expect(updatedP1?.relPath).toBe('r_1400/200a.py')
    const h1 = db.statusHistory.listByProblem(p1.id)
    expect(h1).toHaveLength(1)
    expect(h1[0].reason).toBe('reconcile')

    const updatedP2 = db.problems.findById(p2.id)
    expect(updatedP2?.status).toBe('todo')
    expect(updatedP2?.relPath).toBe('r_1400/todo/200b.py')

    const allJournal = db.operationJournal.listAll()
    expect(allJournal.find((j) => j.id === j1.id)?.state).toBe('done')
    expect(allJournal.find((j) => j.id === j2.id)?.state).toBe('failed')
  })

  it('rejects traversal, reserved Windows names, and workspace junction escapes', async () => {
    const { root, workspace } = await makeTempWorkspace()
    const outsideDir = join(root, 'outside')
    await fsPromises.mkdir(outsideDir, { recursive: true })
    await fsPromises.writeFile(join(outsideDir, 'secret.py'), 'x=1\n', 'utf8')

    const traversal = await planMove({
      workspacePath: workspace,
      sourceRelPath: '../outside/secret.py',
      destinationRelPath: 'r_800/secret.py'
    })
    expect(traversal.ok).toBe(false)

    const reserved = await planMove({
      workspacePath: workspace,
      sourceRelPath: 'r_800/CON.py',
      destinationRelPath: 'r_800/todo/CON.py'
    })
    expect(reserved.ok).toBe(false)
    expect(reserved.error).toContain('reserved Windows name')

    const junctionPath = join(workspace, 'r_800', 'link_dir')
    await fsPromises.mkdir(join(workspace, 'r_800'), { recursive: true })
    await fsPromises.symlink(outsideDir, junctionPath, 'junction')

    const junctionPlan = await planMove({
      workspacePath: workspace,
      sourceRelPath: 'r_800/link_dir/secret.py',
      destinationRelPath: 'r_800/secret.py'
    })
    expect(junctionPlan.ok).toBe(false)
    expect(junctionPlan.error).toContain('Symlink or junction')
  })

  it('requires explicit confirmation with warning to demote solved problems and logs correction', async () => {
    const { workspace, dbPath } = await makeTempWorkspace()
    const db = await openTestDb(dbPath)
    await fsPromises.mkdir(join(workspace, 'r_1500'), { recursive: true })
    await fsPromises.writeFile(join(workspace, 'r_1500', '300a.py'), 'ans\n', 'utf8')

    const problem = db.problems.upsertByKey({
      key: '300:A',
      contestId: 300,
      idx: 'A',
      groupRating: 1500,
      status: 'solved',
      relPath: 'r_1500/300a.py'
    })

    const preview = await previewProblemStatusChange(
      {
        db: db.db,
        problemsRepo: db.problems,
        statusHistoryRepo: db.statusHistory,
        operationJournalRepo: db.operationJournal,
        workspacePath: workspace
      },
      { problemId: problem.id, toStatus: 'attempted' }
    )
    expect(preview.requiresSolvedDemotionWarning).toBe(true)
    expect(preview.warningMessage).toContain('explicit correction')

    const unconfirmed = await applyProblemStatusChange(
      {
        db: db.db,
        problemsRepo: db.problems,
        statusHistoryRepo: db.statusHistory,
        operationJournalRepo: db.operationJournal,
        workspacePath: workspace
      },
      { problemId: problem.id, toStatus: 'attempted', confirmSolvedDemotion: false }
    )
    expect(unconfirmed.ok).toBe(false)
    expect(existsSync(join(workspace, 'r_1500', '300a.py'))).toBe(true)

    const confirmed = await applyProblemStatusChange(
      {
        db: db.db,
        problemsRepo: db.problems,
        statusHistoryRepo: db.statusHistory,
        operationJournalRepo: db.operationJournal,
        workspacePath: workspace
      },
      { problemId: problem.id, toStatus: 'attempted', confirmSolvedDemotion: true }
    )
    expect(confirmed.ok).toBe(true)
    expect(confirmed.problem?.status).toBe('attempted')
    expect(confirmed.problem?.relPath).toBe('r_1500/attempted/300a.py')

    const history = db.statusHistory.listByProblem(problem.id)
    expect(history).toHaveLength(1)
    expect(history[0].reason).toBe('correction')
  })

  it('updates todo problems without a file in the database only', async () => {
    const { workspace, dbPath } = await makeTempWorkspace()
    const db = await openTestDb(dbPath)

    const added = addTodoProblem({
      db: db.db,
      problemsRepo: db.problems,
      statusHistoryRepo: db.statusHistory,
      problemId: '1900C1',
      groupRating: 1300
    })

    const res = await applyProblemStatusChange(
      {
        db: db.db,
        problemsRepo: db.problems,
        statusHistoryRepo: db.statusHistory,
        operationJournalRepo: db.operationJournal,
        workspacePath: workspace
      },
      { problemId: added.id, toStatus: 'later' }
    )

    expect(res.ok).toBe(true)
    expect(res.problem?.status).toBe('later')
    expect(res.problem?.relPath).toBeNull()
    expect(db.operationJournal.listAll()).toHaveLength(0)
    expect(await fsPromises.readdir(workspace)).toHaveLength(0)

    const history = db.statusHistory.listByProblem(added.id)
    expect(history.map((h) => `${h.fromStatus ?? 'null'}->${h.toStatus}`)).toEqual([
      'null->todo',
      'todo->later'
    ])
  })

  it('validates classify and reveal IPC payloads', () => {
    expect(validateClassifyPreviewRequest({ problemId: 5, toStatus: 'solved' })).toEqual({
      problemId: 5,
      toStatus: 'solved'
    })
    expect(() => validateClassifyPreviewRequest({ problemId: 5, toStatus: 'unreviewed' })).toThrow()
    expect(() => validateRevealFileRequest({ path: 'a\0b' })).toThrow()
  })
})
