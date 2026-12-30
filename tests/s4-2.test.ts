import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  buildCodeforcesProblemUrl,
  buildTodoRelativePath,
  ensureEmptyTodoFile,
  isValidCodeforcesProblemUrl
} from '../src/core/practiceFile'
import {
  applyProblemStatusChange,
  closeDatabase,
  OperationJournalRepository,
  openDatabase,
  ProblemsRepository,
  runMigrations,
  SessionsRepository,
  StatusHistoryRepository
} from '../src/database'
import {
  getNextPendingProblemId,
  mapPracticeShortcutKey,
  shouldShowProblemTags
} from '../src/renderer/src/features/practice/practiceModel'
import { validateOpenExternalRequest } from '../src/shared/ipc'

const tempDirs: string[] = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

describe('S4.2 empty todo file creation (spec 6.3)', () => {
  it('creates an empty <contestId><index>.py inside r_<rating>/todo/ and creates todo/ if missing', async () => {
    const workspace = await makeTempDir('cf-s42-empty-')
    const result = await ensureEmptyTodoFile({
      workspacePath: workspace,
      contestId: 1367,
      idx: 'B',
      groupRating: 1000
    })

    expect(result.ok).toBe(true)
    expect(result.created).toBe(true)
    expect(result.reusedExisting).toBe(false)
    expect(result.relPath).toBe(buildTodoRelativePath(1000, 1367, 'B'))

    const filePath = join(workspace, 'r_1000', 'todo', '1367b.py')
    const info = await stat(filePath)
    expect(info.size).toBe(0)
    expect(await readFile(filePath, 'utf8')).toBe('')
  })

  it('reuses an existing file without overwriting its contents', async () => {
    const workspace = await makeTempDir('cf-s42-reuse-')
    const todoDir = join(workspace, 'r_1000', 'todo')
    await mkdir(todoDir, { recursive: true })
    const filePath = join(todoDir, '1367b.py')
    await writeFile(filePath, '# existing user code\nprint(1)\n', 'utf8')

    const result = await ensureEmptyTodoFile({
      workspacePath: workspace,
      contestId: 1367,
      idx: 'B',
      groupRating: 1000
    })

    expect(result.ok).toBe(true)
    expect(result.created).toBe(false)
    expect(result.reusedExisting).toBe(true)
    expect(await readFile(filePath, 'utf8')).toBe('# existing user code\nprint(1)\n')
  })

  it('rejects invalid index/traversal attempts outside the workspace', async () => {
    const workspace = await makeTempDir('cf-s42-confine-')
    const bad = await ensureEmptyTodoFile({
      workspacePath: workspace,
      contestId: 1367,
      idx: '../evil',
      groupRating: 1000
    })
    expect(bad.ok).toBe(false)
    expect(bad.created).toBe(false)
  })
})

describe('S4.2 outcome flow, history session_id, skip, and move failures', () => {
  it('moves file on confirmed Solved and records problem_status_history with reason user and session_id', async () => {
    const workspace = await makeTempDir('cf-s42-outcome-')
    const dbDir = await makeTempDir('cf-s42-db-')
    const dbPath = join(dbDir, 'test.db')
    const db = openDatabase(dbPath)
    try {
      await runMigrations(db, { dbPath })
      const problems = new ProblemsRepository(db)
      const statusHistory = new StatusHistoryRepository(db)
      const operationJournal = new OperationJournalRepository(db)
      const sessions = new SessionsRepository(db)
      await mkdir(join(workspace, 'r_1000', 'todo'), { recursive: true })
      const src = join(workspace, 'r_1000', 'todo', '1367b.py')
      await writeFile(src, 'print(42)\n', 'utf8')

      const p1 = problems.upsertByKey({
        key: 'cf:1367:B',
        contestId: 1367,
        idx: 'B',
        name: 'Even Array',
        groupRating: 1000,
        status: 'todo',
        relPath: 'r_1000/todo/1367b.py'
      })
      const p2 = problems.upsertByKey({
        key: 'cf:1426:B',
        contestId: 1426,
        idx: 'B',
        name: 'Symmetric Matrix',
        groupRating: 1000,
        status: 'todo',
        relPath: null
      })

      const started = sessions.startSession({ problemIds: [p1.id, p2.id] })
      expect(started.session.currentProblemId).toBe(p1.id)

      const moveRes = await applyProblemStatusChange(
        {
          db,
          problemsRepo: problems,
          statusHistoryRepo: statusHistory,
          operationJournalRepo: operationJournal,
          workspacePath: workspace
        },
        {
          problemId: p1.id,
          toStatus: 'solved',
          sessionId: started.session.id
        }
      )
      expect(moveRes.ok).toBe(true)
      expect(moveRes.problem?.relPath).toBe('r_1000/1367b.py')

      const history = statusHistory.listByProblem(p1.id)
      expect(history).toHaveLength(1)
      expect(history[0].reason).toBe('user')
      expect(history[0].sessionId).toBe(started.session.id)
      expect(history[0].fromStatus).toBe('todo')
      expect(history[0].toStatus).toBe('solved')

      const afterOutcome = sessions.recordOutcome(started.session.id, 'solved')
      expect(afterOutcome.session.currentProblemId).toBeNull()

      const nextId = getNextPendingProblemId(afterOutcome.queue, p1.id)
      expect(nextId).toBe(p2.id)

      // Skip leaves status and file unchanged and keeps item in queue
      const afterAdvance = sessions.setCurrentProblem(started.session.id, p2.id)
      expect(afterAdvance.session.currentProblemId).toBe(p2.id)
      const afterSkip = sessions.recordOutcome(started.session.id, 'skipped')
      expect(afterSkip.queue.find((q) => q.problemId === p2.id)?.outcome).toBe('skipped')
      expect(problems.findById(p2.id)?.status).toBe('todo')
    } finally {
      closeDatabase(db)
    }
  })

  it('does not record status history or outcome when move collides/fails', async () => {
    const workspace = await makeTempDir('cf-s42-fail-')
    const dbDir = await makeTempDir('cf-s42-fail-db-')
    const dbPath = join(dbDir, 'test.db')
    const db = openDatabase(dbPath)
    try {
      await runMigrations(db, { dbPath })
      const problems = new ProblemsRepository(db)
      const statusHistory = new StatusHistoryRepository(db)
      const operationJournal = new OperationJournalRepository(db)
      const sessions = new SessionsRepository(db)
      await mkdir(join(workspace, 'r_1000', 'todo'), { recursive: true })
      await writeFile(join(workspace, 'r_1000', 'todo', '1367b.py'), 'src\n', 'utf8')
      // Colliding destination file
      await writeFile(join(workspace, 'r_1000', '1367b.py'), 'dest\n', 'utf8')

      const p1 = problems.upsertByKey({
        key: 'cf:1367:B',
        contestId: 1367,
        idx: 'B',
        groupRating: 1000,
        status: 'todo',
        relPath: 'r_1000/todo/1367b.py'
      })
      const started = sessions.startSession({ problemIds: [p1.id] })

      const moveRes = await applyProblemStatusChange(
        {
          db,
          problemsRepo: problems,
          statusHistoryRepo: statusHistory,
          operationJournalRepo: operationJournal,
          workspacePath: workspace
        },
        {
          problemId: p1.id,
          toStatus: 'solved',
          sessionId: started.session.id
        }
      )

      expect(moveRes.ok).toBe(false)
      expect(moveRes.collision).toBe(true)
      expect(problems.findById(p1.id)?.status).toBe('todo')
      expect(statusHistory.listByProblem(p1.id)).toHaveLength(0)
      expect(sessions.getCurrentSession()?.session.currentProblemId).toBe(p1.id)
    } finally {
      closeDatabase(db)
    }
  })
})

describe('S4.2 tags visibility, Codeforces URL validation, and keyboard shortcuts', () => {
  it('hides tags until solved unless setting is enabled', () => {
    expect(
      shouldShowProblemTags({
        problemStatus: 'todo',
        sessionOutcome: 'pending',
        showTagsDuringPractice: false
      })
    ).toBe(false)
    expect(
      shouldShowProblemTags({
        problemStatus: 'attempted',
        sessionOutcome: 'attempted',
        showTagsDuringPractice: false
      })
    ).toBe(false)
    expect(
      shouldShowProblemTags({
        problemStatus: 'solved',
        sessionOutcome: 'pending',
        showTagsDuringPractice: false
      })
    ).toBe(true)
    expect(
      shouldShowProblemTags({
        problemStatus: 'todo',
        sessionOutcome: 'solved',
        showTagsDuringPractice: false
      })
    ).toBe(true)
    expect(
      shouldShowProblemTags({
        problemStatus: 'todo',
        sessionOutcome: 'pending',
        showTagsDuringPractice: true
      })
    ).toBe(true)
  })

  it('builds and strictly validates Codeforces problem URLs', () => {
    expect(buildCodeforcesProblemUrl(1367, 'b')).toBe(
      'https://codeforces.com/problemset/problem/1367/B'
    )
    expect(buildCodeforcesProblemUrl(null, 'A')).toBeNull()
    expect(isValidCodeforcesProblemUrl('https://codeforces.com/problemset/problem/1367/B')).toBe(
      true
    )
    expect(isValidCodeforcesProblemUrl('http://codeforces.com/problemset/problem/1367/B')).toBe(
      false
    )
    expect(isValidCodeforcesProblemUrl('https://example.com/problemset/problem/1367/B')).toBe(false)
    expect(() =>
      validateOpenExternalRequest({ url: 'https://evil.example/problemset/problem/1/A' })
    ).toThrow()
    expect(
      validateOpenExternalRequest({ url: 'https://codeforces.com/problemset/problem/1/A' }).url
    ).toBe('https://codeforces.com/problemset/problem/1/A')
  })

  it('maps S, A, L, K shortcuts only outside editable inputs and without modifiers', () => {
    const buttonTarget = { tagName: 'BUTTON' } as unknown as EventTarget
    const inputTarget = { tagName: 'INPUT' } as unknown as EventTarget
    const textareaTarget = { tagName: 'TEXTAREA' } as unknown as EventTarget
    const selectTarget = { tagName: 'SELECT' } as unknown as EventTarget
    const editableTarget = { isContentEditable: true } as unknown as EventTarget

    expect(mapPracticeShortcutKey({ key: 's', target: buttonTarget })).toBe('solved')
    expect(mapPracticeShortcutKey({ key: 'A', target: buttonTarget })).toBe('attempted')
    expect(mapPracticeShortcutKey({ key: 'l', target: buttonTarget })).toBe('later')
    expect(mapPracticeShortcutKey({ key: 'k', target: buttonTarget })).toBe('skip')
    expect(mapPracticeShortcutKey({ key: 's', ctrlKey: true, target: buttonTarget })).toBeNull()
    expect(mapPracticeShortcutKey({ key: 's', target: inputTarget })).toBeNull()
    expect(mapPracticeShortcutKey({ key: 'a', target: textareaTarget })).toBeNull()
    expect(mapPracticeShortcutKey({ key: 'l', target: selectTarget })).toBeNull()
    expect(mapPracticeShortcutKey({ key: 'k', target: editableTarget })).toBeNull()
  })
})
