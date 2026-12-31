import { constants } from 'node:fs'
import { access, lstat, mkdir, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { isPathInsideWorkspace, parseRatingFolder, scanWorkspace } from '../core'
import type { WorkspaceScanPayload } from '../shared/ipc'

export type WorkspaceValidationResult = { ok: true; path: string } | { ok: false; reason: string }

/**
 * Validates that a workspace path exists, is a directory, and is readable.
 * Strictly read-only: never writes anything into the target directory.
 */
export async function validateWorkspacePath(rawPath: string): Promise<WorkspaceValidationResult> {
  const trimmed = rawPath.trim()
  if (trimmed.length === 0) {
    return { ok: false, reason: 'Workspace path cannot be empty.' }
  }

  const resolved = path.resolve(trimmed)

  try {
    const info = await stat(resolved)
    if (!info.isDirectory()) {
      return { ok: false, reason: 'Selected path is not a folder.' }
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'ENOENT') {
      return { ok: false, reason: 'Folder does not exist.' }
    }
    if (code === 'EACCES' || code === 'EPERM') {
      return { ok: false, reason: 'Permission denied when reading folder.' }
    }
    return { ok: false, reason: 'Unable to access folder.' }
  }

  try {
    await access(resolved, constants.R_OK)
  } catch {
    return { ok: false, reason: 'Folder is not readable.' }
  }

  return { ok: true, path: resolved }
}

/**
 * Checks read-only for `.git` and `.gitignore` at the workspace root.
 */
export async function inspectWorkspaceRepoState(
  workspacePath: string
): Promise<{ hasGit: boolean; hasGitignore: boolean }> {
  const [hasGit, hasGitignore] = await Promise.all([
    lstat(path.join(workspacePath, '.git'))
      .then(() => true)
      .catch(() => false),
    lstat(path.join(workspacePath, '.gitignore'))
      .then((s) => s.isFile())
      .catch(() => false)
  ])

  return { hasGit, hasGitignore }
}

/**
 * Validates the workspace path and performs a strictly read-only scan.
 */
export async function scanWorkspaceWithRepoState(
  workspacePath: string
): Promise<WorkspaceScanPayload> {
  const validation = await validateWorkspacePath(workspacePath)
  if (!validation.ok) {
    throw new Error(validation.reason)
  }

  const [scan, repoState] = await Promise.all([
    scanWorkspace(validation.path),
    inspectWorkspaceRepoState(validation.path)
  ])

  return {
    scan,
    hasGit: repoState.hasGit,
    hasGitignore: repoState.hasGitignore
  }
}

export interface EnsureRatingFolderResult {
  ratingFolderName: string
  exists: boolean
  created: boolean
}

/**
 * Checks whether `<workspace>/r_<rating>` exists and, only when `createIfMissing` is true,
 * creates that single directory confined inside the validated workspace realpath.
 */
export async function ensureWorkspaceRatingFolder(
  workspacePath: string,
  groupRating: number,
  createIfMissing: boolean
): Promise<EnsureRatingFolderResult> {
  const validation = await validateWorkspacePath(workspacePath)
  if (!validation.ok) {
    throw new Error(validation.reason)
  }

  const ratingFolderName = `r_${groupRating}`
  if (parseRatingFolder(ratingFolderName) === null) {
    throw new Error('Choose a valid rating folder between r_800 and r_3500 in steps of 100.')
  }

  const workspaceRealPath = await realpath(validation.path)
  const targetFolder = path.join(workspaceRealPath, ratingFolderName)
  if (!isPathInsideWorkspace(workspaceRealPath, targetFolder)) {
    throw new Error('Target rating folder is outside the configured workspace.')
  }

  try {
    const info = await lstat(targetFolder)
    if (info.isSymbolicLink()) {
      throw new Error(`Rating folder ${ratingFolderName} cannot be a symlink or junction.`)
    }
    if (!info.isDirectory()) {
      throw new Error(`${ratingFolderName} exists in the workspace but is not a folder.`)
    }
    return { ratingFolderName, exists: true, created: false }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw err
    }
  }

  if (!createIfMissing) {
    return { ratingFolderName, exists: false, created: false }
  }

  await mkdir(targetFolder, { recursive: false })
  return { ratingFolderName, exists: true, created: true }
}
