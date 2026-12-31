import { lstat, mkdir, open, realpath } from 'fs/promises'
import { join } from 'path'
import { isPathInsideWorkspace, validateRelativeWorkspacePath } from './moveEngine'
import { isValidRating, parseRatingFolder } from './ratingFolder'

export const EMPTY_FILE_EXTENSION = '.py'

export interface EnsureEmptyTodoFileInput {
  workspacePath: string
  contestId: number
  idx: string
  groupRating: number
  caseInsensitive?: boolean
}

export interface EnsureEmptyTodoFileResult {
  ok: boolean
  relPath: string | null
  absPath: string | null
  created: boolean
  reusedExisting: boolean
  error: string | null
}

/**
 * Formats the relative path for a todo problem file:
 * `r_<rating>/todo/<contestId><index lowercase>.py`
 */
export function buildTodoRelativePath(groupRating: number, contestId: number, idx: string): string {
  const cleanIdx = idx.trim().toLowerCase()
  return `r_${groupRating}/todo/${contestId}${cleanIdx}${EMPTY_FILE_EXTENSION}`
}

export { buildCodeforcesProblemUrl, isValidCodeforcesProblemUrl } from '../shared/browserSafe'

/**
 * Spec 6.3: When a todo problem with no local file becomes the current problem
 * in a running session, create an EMPTY `<contestId><index lowercase>.py` in
 * `r_<rating>/todo/` (creating `todo/` if missing) using exclusive create (`wx`).
 * Never overwrites. If the file already exists, reuse it without writing to it.
 */
export async function ensureEmptyTodoFile(
  input: EnsureEmptyTodoFileInput
): Promise<EnsureEmptyTodoFileResult> {
  const caseInsensitive = input.caseInsensitive ?? process.platform === 'win32'

  if (!Number.isInteger(input.contestId) || input.contestId <= 0) {
    return {
      ok: false,
      relPath: null,
      absPath: null,
      created: false,
      reusedExisting: false,
      error: 'Cannot create a file because this problem has no valid Codeforces contest ID.'
    }
  }

  const cleanIdx = input.idx.trim().toLowerCase()
  if (!/^[a-z0-9]+$/.test(cleanIdx)) {
    return {
      ok: false,
      relPath: null,
      absPath: null,
      created: false,
      reusedExisting: false,
      error: 'Cannot create a file because this problem has an invalid index.'
    }
  }

  if (!isValidRating(input.groupRating)) {
    return {
      ok: false,
      relPath: null,
      absPath: null,
      created: false,
      reusedExisting: false,
      error:
        'Cannot create a file in an invalid rating folder. Tracked folders are r_800 to r_3500 in steps of 100.'
    }
  }

  const relPath = buildTodoRelativePath(input.groupRating, input.contestId, cleanIdx)
  if (parseRatingFolder(`r_${input.groupRating}`) === null) {
    return {
      ok: false,
      relPath: null,
      absPath: null,
      created: false,
      reusedExisting: false,
      error:
        'Cannot create a file in an invalid rating folder. Tracked folders are r_800 to r_3500 in steps of 100.'
    }
  }
  const validated = validateRelativeWorkspacePath(relPath)
  if (!validated.ok) {
    return {
      ok: false,
      relPath: null,
      absPath: null,
      created: false,
      reusedExisting: false,
      error: validated.error
    }
  }

  let workspaceRealPath: string
  try {
    workspaceRealPath = await realpath(input.workspacePath)
  } catch {
    return {
      ok: false,
      relPath: null,
      absPath: null,
      created: false,
      reusedExisting: false,
      error: 'Workspace folder could not be accessed.'
    }
  }

  const ratingDirName = validated.segments[0]
  const todoDirPath = join(workspaceRealPath, ratingDirName, 'todo')
  const ratingDirPath = join(workspaceRealPath, ratingDirName)
  const targetAbsPath = join(workspaceRealPath, ...validated.segments)

  if (!isPathInsideWorkspace(workspaceRealPath, ratingDirPath, caseInsensitive)) {
    return {
      ok: false,
      relPath: null,
      absPath: null,
      created: false,
      reusedExisting: false,
      error: 'Target rating folder is outside the workspace.'
    }
  }

  if (!isPathInsideWorkspace(workspaceRealPath, todoDirPath, caseInsensitive)) {
    return {
      ok: false,
      relPath: null,
      absPath: null,
      created: false,
      reusedExisting: false,
      error: 'Target todo folder is outside the workspace.'
    }
  }

  if (!isPathInsideWorkspace(workspaceRealPath, targetAbsPath, caseInsensitive)) {
    return {
      ok: false,
      relPath: null,
      absPath: null,
      created: false,
      reusedExisting: false,
      error: 'Target file path is outside the workspace.'
    }
  }

  try {
    const ratingStats = await lstat(ratingDirPath)
    if (ratingStats.isSymbolicLink() || !ratingStats.isDirectory()) {
      return {
        ok: false,
        relPath: null,
        absPath: null,
        created: false,
        reusedExisting: false,
        error: `Rating folder "${ratingDirName}" is not a regular directory.`
      }
    }
    const ratingReal = await realpath(ratingDirPath)
    if (!isPathInsideWorkspace(workspaceRealPath, ratingReal, caseInsensitive)) {
      return {
        ok: false,
        relPath: null,
        absPath: null,
        created: false,
        reusedExisting: false,
        error: `Rating folder "${ratingDirName}" resolves outside the workspace.`
      }
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'ENOENT') {
      await mkdir(ratingDirPath, { recursive: true })
    } else {
      return {
        ok: false,
        relPath: null,
        absPath: null,
        created: false,
        reusedExisting: false,
        error: `Could not access rating folder "${ratingDirName}".`
      }
    }
  }

  try {
    const todoStats = await lstat(todoDirPath)
    if (todoStats.isSymbolicLink() || !todoStats.isDirectory()) {
      return {
        ok: false,
        relPath: null,
        absPath: null,
        created: false,
        reusedExisting: false,
        error: `Folder "${ratingDirName}/todo" is not a regular directory.`
      }
    }
    const todoReal = await realpath(todoDirPath)
    if (!isPathInsideWorkspace(workspaceRealPath, todoReal, caseInsensitive)) {
      return {
        ok: false,
        relPath: null,
        absPath: null,
        created: false,
        reusedExisting: false,
        error: `Folder "${ratingDirName}/todo" resolves outside the workspace.`
      }
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'ENOENT') {
      await mkdir(todoDirPath, { recursive: true })
    } else {
      return {
        ok: false,
        relPath: null,
        absPath: null,
        created: false,
        reusedExisting: false,
        error: `Could not create folder "${ratingDirName}/todo".`
      }
    }
  }

  // Exclusive create ('wx'): never overwrite an existing file. Write nothing into it.
  try {
    const handle = await open(targetAbsPath, 'wx')
    await handle.close()
    return {
      ok: true,
      relPath,
      absPath: targetAbsPath,
      created: true,
      reusedExisting: false,
      error: null
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'EEXIST') {
      try {
        const existingStats = await lstat(targetAbsPath)
        if (existingStats.isSymbolicLink() || !existingStats.isFile()) {
          return {
            ok: false,
            relPath: null,
            absPath: null,
            created: false,
            reusedExisting: false,
            error: `A non-file entry already exists at "${relPath}".`
          }
        }
        const existingReal = await realpath(targetAbsPath)
        if (!isPathInsideWorkspace(workspaceRealPath, existingReal, caseInsensitive)) {
          return {
            ok: false,
            relPath: null,
            absPath: null,
            created: false,
            reusedExisting: false,
            error: `Existing file "${relPath}" resolves outside the workspace.`
          }
        }
        return {
          ok: true,
          relPath,
          absPath: targetAbsPath,
          created: false,
          reusedExisting: true,
          error: null
        }
      } catch {
        return {
          ok: false,
          relPath: null,
          absPath: null,
          created: false,
          reusedExisting: false,
          error: `Could not inspect existing file "${relPath}".`
        }
      }
    }
    if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') {
      return {
        ok: false,
        relPath: null,
        absPath: null,
        created: false,
        reusedExisting: false,
        error: `Permission denied when creating "${relPath}". Check folder permissions.`
      }
    }
    return {
      ok: false,
      relPath: null,
      absPath: null,
      created: false,
      reusedExisting: false,
      error: `Could not create "${relPath}".`
    }
  }
}
