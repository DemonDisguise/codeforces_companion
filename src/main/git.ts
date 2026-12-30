import { execFile } from 'node:child_process'
import { lstat, readFile, realpath, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import {
  buildUpdatedGitignoreContent,
  computeGitignoreProposal,
  isPathInsideWorkspace,
  normalizeComparisonPath,
  normalizeReportsIgnoreEntry,
  type GitignoreProposal
} from '../core'
import type { ApplyGitignoreResult, GitFileEntry, GitStatusPayload } from '../shared/ipc'
import { validateWorkspacePath } from './workspace'

const execFileAsync = promisify(execFile)

const GIT_TIMEOUT_MS = 5000
const GIT_MAX_BUFFER = 1024 * 1024

interface GitExecResult {
  exitCode: number
  stdout: string
  stderr: string
  enoent: boolean
  timedOut: boolean
}

async function runGitCommand(args: readonly string[], cwd: string): Promise<GitExecResult> {
  try {
    const { stdout, stderr } = await execFileAsync('git', [...args], {
      cwd,
      timeout: GIT_TIMEOUT_MS,
      maxBuffer: GIT_MAX_BUFFER,
      windowsHide: true,
      encoding: 'utf8'
    })
    return {
      exitCode: 0,
      stdout,
      stderr,
      enoent: false,
      timedOut: false
    }
  } catch (err) {
    const execErr = err as NodeJS.ErrnoException & {
      code?: string | number
      killed?: boolean
      signal?: string
      stdout?: string
      stderr?: string
    }
    const enoent = execErr.code === 'ENOENT'
    const timedOut = Boolean(execErr.killed) || execErr.signal === 'SIGTERM'
    const exitCode = typeof execErr.code === 'number' ? execErr.code : 1
    return {
      exitCode,
      stdout: typeof execErr.stdout === 'string' ? execErr.stdout : '',
      stderr: typeof execErr.stderr === 'string' ? execErr.stderr : '',
      enoent,
      timedOut
    }
  }
}

export function parseGitPorcelainZ(stdout: string): {
  changedFiles: GitFileEntry[]
  untrackedFiles: GitFileEntry[]
} {
  const changedFiles: GitFileEntry[] = []
  const untrackedFiles: GitFileEntry[] = []
  const tokens = stdout.split('\0')

  let i = 0
  while (i < tokens.length) {
    const token = tokens[i]
    if (!token) {
      i += 1
      continue
    }

    const code = token.slice(0, 2)
    const filePath = token.slice(3)
    const isRenameOrCopy = code[0] === 'R' || code[0] === 'C'

    if (code === '??') {
      untrackedFiles.push({ path: filePath, status: code })
    } else {
      changedFiles.push({ path: filePath, status: code })
    }

    i += isRenameOrCopy ? 2 : 1
  }

  return { changedFiles, untrackedFiles }
}

async function readWorkspaceGitignore(workspacePath: string): Promise<{
  content: string | null
  error: string | null
}> {
  const workspaceRealPath = await realpath(workspacePath)
  const gitignorePath = path.join(workspaceRealPath, '.gitignore')

  if (!isPathInsideWorkspace(workspaceRealPath, gitignorePath)) {
    return { content: null, error: 'Resolved .gitignore path is outside the workspace.' }
  }

  try {
    const stats = await lstat(gitignorePath)
    if (stats.isSymbolicLink()) {
      return { content: null, error: '.gitignore is a symlink or junction and cannot be edited.' }
    }
    if (!stats.isFile()) {
      return { content: null, error: '.gitignore exists but is not a regular file.' }
    }
    const content = await readFile(gitignorePath, 'utf8')
    return { content, error: null }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return { content: null, error: null }
    }
    return {
      content: null,
      error: err instanceof Error ? err.message : 'Unable to read .gitignore.'
    }
  }
}

/**
 * Computes read-only Git status and `.gitignore` proposal for the workspace.
 */
export async function getWorkspaceGitStatus(
  workspacePath: string,
  reportsFolderName?: string | null
): Promise<GitStatusPayload> {
  const validation = await validateWorkspacePath(workspacePath)
  if (!validation.ok) {
    throw new Error(validation.reason)
  }

  const reportsEntry = normalizeReportsIgnoreEntry(reportsFolderName)
  const reportsDirName = reportsEntry.slice(0, -1)

  const resolvedWorkspace = validation.path
  const { content: gitignoreContent, error: gitignoreError } =
    await readWorkspaceGitignore(resolvedWorkspace)
  const gitignoreProposal: GitignoreProposal = computeGitignoreProposal(
    gitignoreContent,
    undefined,
    reportsDirName
  )

  const versionResult = await runGitCommand(['--version'], resolvedWorkspace)
  if (versionResult.enoent) {
    return {
      gitInstalled: false,
      gitVersion: null,
      isRepo: false,
      repoRoot: null,
      isWorkspaceRepoRoot: false,
      branch: null,
      changedFiles: [],
      untrackedFiles: [],
      todoIgnored: false,
      attemptedIgnored: false,
      laterIgnored: false,
      reportsIgnored: false,
      gitignoreProposal,
      error: gitignoreError
    }
  }

  if (versionResult.timedOut) {
    return {
      gitInstalled: false,
      gitVersion: null,
      isRepo: false,
      repoRoot: null,
      isWorkspaceRepoRoot: false,
      branch: null,
      changedFiles: [],
      untrackedFiles: [],
      todoIgnored: false,
      attemptedIgnored: false,
      laterIgnored: false,
      reportsIgnored: false,
      gitignoreProposal,
      error: 'Git command timed out.'
    }
  }

  const gitVersion = versionResult.stdout.trim() || null
  const topLevelResult = await runGitCommand(['rev-parse', '--show-toplevel'], resolvedWorkspace)

  if (topLevelResult.exitCode !== 0 || topLevelResult.stdout.trim().length === 0) {
    return {
      gitInstalled: true,
      gitVersion,
      isRepo: false,
      repoRoot: null,
      isWorkspaceRepoRoot: false,
      branch: null,
      changedFiles: [],
      untrackedFiles: [],
      todoIgnored: false,
      attemptedIgnored: false,
      laterIgnored: false,
      reportsIgnored: false,
      gitignoreProposal,
      error: gitignoreError
    }
  }

  const repoRoot = path.resolve(topLevelResult.stdout.trim())
  const workspaceRealPath = await realpath(resolvedWorkspace)
  const repoRootRealPath = await realpath(repoRoot).catch(() => repoRoot)
  const isWindows = process.platform === 'win32'
  const isWorkspaceRepoRoot =
    normalizeComparisonPath(repoRootRealPath, isWindows) ===
    normalizeComparisonPath(workspaceRealPath, isWindows)

  const [branchResult, statusResult, ignoreResult] = await Promise.all([
    runGitCommand(['branch', '--show-current'], resolvedWorkspace),
    runGitCommand(['status', '--porcelain=v1', '-z'], resolvedWorkspace),
    runGitCommand(
      [
        'check-ignore',
        'r_800/todo/',
        'todo/',
        'r_800/attempted/',
        'attempted/',
        'r_800/later/',
        'later/',
        reportsEntry
      ],
      resolvedWorkspace
    )
  ])

  let branch: string | null = branchResult.stdout.trim() || null
  if (!branch) {
    const headResult = await runGitCommand(['rev-parse', '--short', 'HEAD'], resolvedWorkspace)
    if (headResult.exitCode === 0 && headResult.stdout.trim().length > 0) {
      branch = `detached (${headResult.stdout.trim()})`
    }
  }

  const { changedFiles, untrackedFiles } =
    statusResult.exitCode === 0
      ? parseGitPorcelainZ(statusResult.stdout)
      : { changedFiles: [], untrackedFiles: [] }

  const ignoredTokens = new Set(
    ignoreResult.stdout
      .split(/\r?\n/)
      .map((item) => item.trim().replace(/\/$/, ''))
      .filter((item) => item.length > 0)
  )

  return {
    gitInstalled: true,
    gitVersion,
    isRepo: true,
    repoRoot,
    isWorkspaceRepoRoot,
    branch,
    changedFiles,
    untrackedFiles,
    todoIgnored: ignoredTokens.has('r_800/todo') || ignoredTokens.has('todo'),
    attemptedIgnored: ignoredTokens.has('r_800/attempted') || ignoredTokens.has('attempted'),
    laterIgnored: ignoredTokens.has('r_800/later') || ignoredTokens.has('later'),
    reportsIgnored: ignoredTokens.has(reportsDirName),
    gitignoreProposal,
    error: gitignoreError
  }
}

/**
 * Appends only missing todo and reports ignore entries to `<workspace>/.gitignore`.
 * Validated in main process and strictly confined to `.gitignore` at the workspace root.
 */
export async function applyWorkspaceGitignore(
  workspacePath: string,
  selectedEntries?: readonly string[],
  reportsFolderName?: string | null
): Promise<ApplyGitignoreResult> {
  const validation = await validateWorkspacePath(workspacePath)
  if (!validation.ok) {
    throw new Error(validation.reason)
  }

  const workspaceRealPath = await realpath(validation.path)
  const gitignorePath = path.join(workspaceRealPath, '.gitignore')

  if (!isPathInsideWorkspace(workspaceRealPath, gitignorePath)) {
    throw new Error('Target .gitignore path is outside the configured workspace.')
  }

  const { content: existingContent, error } = await readWorkspaceGitignore(workspaceRealPath)
  if (error) {
    throw new Error(error)
  }

  const { content: nextContent, proposal } = buildUpdatedGitignoreContent(
    existingContent,
    selectedEntries,
    reportsFolderName
  )
  if (proposal.selectedMissingEntries.length === 0) {
    return {
      applied: false,
      addedEntries: [],
      gitStatus: await getWorkspaceGitStatus(workspaceRealPath, reportsFolderName)
    }
  }

  await writeFile(gitignorePath, nextContent, 'utf8')

  return {
    applied: true,
    addedEntries: proposal.selectedMissingEntries,
    gitStatus: await getWorkspaceGitStatus(workspaceRealPath, reportsFolderName)
  }
}
