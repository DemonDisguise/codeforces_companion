import { execFileSync } from 'node:child_process'
import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  buildUpdatedGitignoreContent,
  computeGitignoreProposal,
  computeTargetRelPath,
  executeMove,
  normalizeComparisonPath
} from '../src/core'
import { applyWorkspaceGitignore, getWorkspaceGitStatus, parseGitPorcelainZ } from '../src/main/git'
import { ensureWorkspaceRatingFolder } from '../src/main/workspace'

const tempDirs: string[] = []

async function createTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function isGitAvailable(): boolean {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore', timeout: 3000 })
    return true
  } catch {
    return false
  }
}

const gitAvailable = isGitAvailable()

function runGit(args: string[], cwd: string): void {
  execFileSync('git', args, { cwd, stdio: 'pipe', timeout: 5000 })
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      await rm(dir, { recursive: true, force: true })
    }
  }
})

describe('S2.5: .gitignore diff proposal and line-ending preservation', () => {
  it('proposes all four managed entries when no .gitignore exists', () => {
    const proposal = computeGitignoreProposal(null)

    expect(proposal.hasGitignore).toBe(false)
    expect(proposal.needsUpdate).toBe(true)
    expect(proposal.missingEntries).toEqual(['**/todo/', '**/attempted/', '**/later/', 'reports/'])
    expect(proposal.alreadyPresentEntries).toEqual([])
    expect(proposal.diffText).toContain('--- /dev/null')
    expect(proposal.diffText).toContain('+++ .gitignore')
    expect(proposal.diffText).toContain('+**/todo/')
    expect(proposal.diffText).toContain('+**/attempted/')
    expect(proposal.diffText).toContain('+**/later/')
    expect(proposal.diffText).toContain('+reports/')

    const { content } = buildUpdatedGitignoreContent(null)
    expect(content).toBe('**/todo/\n**/attempted/\n**/later/\nreports/\n')
  })

  it('preserves CRLF line endings and existing lines such as edu/', () => {
    const existing = 'edu/\r\n*.pyc\r\n'
    const proposal = computeGitignoreProposal(existing)

    expect(proposal.hasGitignore).toBe(true)
    expect(proposal.lineEnding).toBe('CRLF')
    expect(proposal.needsUpdate).toBe(true)
    expect(proposal.missingEntries).toEqual(['**/todo/', '**/attempted/', '**/later/', 'reports/'])

    const { content } = buildUpdatedGitignoreContent(existing)
    expect(content).toBe('edu/\r\n*.pyc\r\n**/todo/\r\n**/attempted/\r\n**/later/\r\nreports/\r\n')
  })

  it('preserves LF line endings and supports selective entry inclusion', () => {
    const existing = 'edu/\n*.log\n'
    const proposal = computeGitignoreProposal(existing, ['**/todo/', 'reports/'])

    expect(proposal.lineEnding).toBe('LF')
    expect(proposal.missingEntries).toEqual(['**/todo/', '**/attempted/', '**/later/', 'reports/'])
    expect(proposal.selectedMissingEntries).toEqual(['**/todo/', 'reports/'])
    expect(proposal.diffText).toContain('+**/todo/')
    expect(proposal.diffText).toContain('+reports/')
    expect(proposal.diffText).not.toContain('+**/attempted/')

    const { content } = buildUpdatedGitignoreContent(existing, ['**/todo/', 'reports/'])
    expect(content).toBe('edu/\n*.log\n**/todo/\nreports/\n')
  })

  it('ensures a newline before appending when trailing newline is missing', () => {
    const lfNoNewline = 'edu/\n*.pyc'
    const lfProposal = computeGitignoreProposal(lfNoNewline)
    expect(lfProposal.diffText).toContain('\\ No newline at end of file')
    expect(buildUpdatedGitignoreContent(lfNoNewline).content).toBe(
      'edu/\n*.pyc\n**/todo/\n**/attempted/\n**/later/\nreports/\n'
    )

    const crlfNoNewline = 'edu/\r\n*.pyc'
    expect(buildUpdatedGitignoreContent(crlfNoNewline).content).toBe(
      'edu/\r\n*.pyc\r\n**/todo/\r\n**/attempted/\r\n**/later/\r\nreports/\r\n'
    )
  })

  it('proposes only missing lines when some entries are already present', () => {
    const existing = 'edu/\n**/todo/\n**/later/\n'
    const proposal = computeGitignoreProposal(existing)

    expect(proposal.needsUpdate).toBe(true)
    expect(proposal.alreadyPresentEntries).toEqual(['**/todo/', '**/later/'])
    expect(proposal.missingEntries).toEqual(['**/attempted/', 'reports/'])
    expect(proposal.diffText).not.toContain('+**/todo/')
    expect(proposal.diffText).not.toContain('+**/later/')
    expect(proposal.diffText).toContain('+**/attempted/')
    expect(proposal.diffText).toContain('+reports/')

    const { content } = buildUpdatedGitignoreContent(existing)
    expect(content).toBe('edu/\n**/todo/\n**/later/\n**/attempted/\nreports/\n')
  })

  it('reports no update needed when all four entries are already present', () => {
    const existing = 'edu/\r\n**/todo/\r\n**/attempted/\r\n**/later/\r\nreports/\r\n'
    const proposal = computeGitignoreProposal(existing)

    expect(proposal.needsUpdate).toBe(false)
    expect(proposal.missingEntries).toEqual([])
    expect(proposal.alreadyPresentEntries).toEqual([
      '**/todo/',
      '**/attempted/',
      '**/later/',
      'reports/'
    ])
    expect(proposal.diffText).toBe('')
    expect(buildUpdatedGitignoreContent(existing).content).toBe(existing)
  })
})

describe('S2.5: git status porcelain parser and read-only workspace Git helper', () => {
  it('parses NUL-separated porcelain v1 entries including renames and untracked files', () => {
    const sample = ' M r_800/4A.py\0R  r_800/old.py\0r_800/new.py\0?? r_900/71A.py\0'
    const parsed = parseGitPorcelainZ(sample)

    expect(parsed.changedFiles).toEqual([
      { status: ' M', path: 'r_800/4A.py' },
      { status: 'R ', path: 'r_800/old.py' }
    ])
    expect(parsed.untrackedFiles).toEqual([{ status: '??', path: 'r_900/71A.py' }])
  })

  it('handles non-repository workspaces gracefully without writing .gitignore', async () => {
    const workspace = await createTempDir('cf-non-git-')
    await writeFile(path.join(workspace, '.gitignore'), 'edu/\n', 'utf8')

    const status = await getWorkspaceGitStatus(workspace)
    expect(status.gitInstalled).toBe(gitAvailable)
    expect(status.isRepo).toBe(false)
    expect(status.repoRoot).toBeNull()
    expect(status.gitignoreProposal.needsUpdate).toBe(true)
    expect(status.gitignoreProposal.missingEntries).toEqual([
      '**/todo/',
      '**/attempted/',
      '**/later/',
      'reports/'
    ])

    const afterInspect = await readFile(path.join(workspace, '.gitignore'), 'utf8')
    expect(afterInspect).toBe('edu/\n')
  })

  const repoTest = gitAvailable ? it : it.skip

  if (!gitAvailable) {
    console.warn('Skipping temporary Git repository tests: git executable is not available.')
  }

  repoTest(
    'reports branch, root, changed/untracked files, ignore rules for all 4 folders, and applies selected .gitignore on confirm',
    async () => {
      const workspace = await createTempDir('cf-git-root-')
      runGit(['init', '-b', 'main'], workspace)
      runGit(['config', 'user.email', 'test@example.com'], workspace)
      runGit(['config', 'user.name', 'Test User'], workspace)

      await writeFile(path.join(workspace, '.gitignore'), 'edu/\r\n', 'utf8')
      await mkdir(path.join(workspace, 'r_800', 'todo'), { recursive: true })
      await mkdir(path.join(workspace, 'r_800', 'attempted'), { recursive: true })
      await mkdir(path.join(workspace, 'r_800', 'later'), { recursive: true })
      await mkdir(path.join(workspace, 'reports'), { recursive: true })
      await writeFile(path.join(workspace, 'r_800', '4A.py'), '', 'utf8')
      runGit(['add', 'r_800/4A.py'], workspace)
      runGit(['commit', '-m', 'Initial commit'], workspace)

      await writeFile(path.join(workspace, 'r_800', '4A.py'), 'print(1)\n', 'utf8')
      await writeFile(path.join(workspace, 'r_800', '71A.py'), '', 'utf8')

      const beforeApply = await getWorkspaceGitStatus(workspace)
      expect(beforeApply.gitInstalled).toBe(true)
      expect(beforeApply.isRepo).toBe(true)
      expect(beforeApply.isWorkspaceRepoRoot).toBe(true)
      expect(beforeApply.branch).toBe('main')
      expect(beforeApply.todoIgnored).toBe(false)
      expect(beforeApply.attemptedIgnored).toBe(false)
      expect(beforeApply.laterIgnored).toBe(false)
      expect(beforeApply.reportsIgnored).toBe(false)
      expect(beforeApply.changedFiles.some((f) => f.path === 'r_800/4A.py')).toBe(true)
      expect(beforeApply.untrackedFiles.some((f) => f.path === 'r_800/71A.py')).toBe(true)

      const applied = await applyWorkspaceGitignore(workspace)
      expect(applied.applied).toBe(true)
      expect(applied.addedEntries).toEqual(['**/todo/', '**/attempted/', '**/later/', 'reports/'])
      expect(applied.gitStatus.todoIgnored).toBe(true)
      expect(applied.gitStatus.attemptedIgnored).toBe(true)
      expect(applied.gitStatus.laterIgnored).toBe(true)
      expect(applied.gitStatus.reportsIgnored).toBe(true)
      expect(applied.gitStatus.gitignoreProposal.needsUpdate).toBe(false)

      const updatedContent = await readFile(path.join(workspace, '.gitignore'), 'utf8')
      expect(updatedContent).toBe('edu/\r\n**/todo/\r\n**/attempted/\r\n**/later/\r\nreports/\r\n')
    }
  )

  repoTest('detects and flags when the Git repository root is a parent folder', async () => {
    const parentRepo = await createTempDir('cf-git-parent-')
    const workspace = path.join(parentRepo, 'codeforces')
    await mkdir(workspace, { recursive: true })
    runGit(['init', '-b', 'main'], parentRepo)

    const status = await getWorkspaceGitStatus(workspace)
    expect(status.gitInstalled).toBe(true)
    expect(status.isRepo).toBe(true)
    expect(status.isWorkspaceRepoRoot).toBe(false)
    expect(status.repoRoot).not.toBeNull()
    const isWindows = process.platform === 'win32'
    expect(normalizeComparisonPath(status.repoRoot ?? '', isWindows)).toBe(
      normalizeComparisonPath(parentRepo, isWindows)
    )
  })
})

describe('S2.5 follow-up: folder creation confinement for Classify and Add problem', () => {
  it('Classify creates missing attempted/ folder inside the validated rating folder only', async () => {
    const workspace = await createTempDir('cf-classify-mkdir-')
    await mkdir(path.join(workspace, 'r_800'), { recursive: true })
    await writeFile(path.join(workspace, 'r_800', '4A.py'), '', 'utf8')

    const target = computeTargetRelPath('r_800/4A.py', 800, 'attempted')
    expect(target.ok).toBe(true)
    const result = await executeMove({
      workspacePath: workspace,
      sourceRelPath: 'r_800/4A.py',
      destinationRelPath: target.ok ? target.destinationRelPath : ''
    })

    expect(result.ok).toBe(true)
    expect(result.destinationRelPath).toBe('r_800/attempted/4A.py')
    const createdDir = await lstat(path.join(workspace, 'r_800', 'attempted'))
    expect(createdDir.isDirectory()).toBe(true)
  })

  it('Add problem creates a missing rating folder inside the workspace only after confirmation', async () => {
    const workspace = await createTempDir('cf-add-mkdir-')

    const unconfirmed = await ensureWorkspaceRatingFolder(workspace, 1400, false)
    expect(unconfirmed).toEqual({ ratingFolderName: 'r_1400', exists: false, created: false })
    await expect(lstat(path.join(workspace, 'r_1400'))).rejects.toThrow()

    const confirmed = await ensureWorkspaceRatingFolder(workspace, 1400, true)
    expect(confirmed).toEqual({ ratingFolderName: 'r_1400', exists: true, created: true })
    const folderStats = await lstat(path.join(workspace, 'r_1400'))
    expect(folderStats.isDirectory()).toBe(true)
  })
})
