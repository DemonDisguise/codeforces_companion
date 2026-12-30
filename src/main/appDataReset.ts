import { lstat, readdir, realpath, rmdir, unlink } from 'node:fs/promises'
import path from 'node:path'

export const APP_DATA_DELETE_TARGETS = [
  'workspace-dbs',
  'backups',
  'logs',
  'settings.json',
  'settings.json.bak',
  'companion.db'
] as const

export interface DeleteAllAppDataResult {
  removedPaths: string[]
  skippedLinks: string[]
  errors: string[]
}

function isStrictlyInside(parentReal: string, candidatePath: string): boolean {
  const rel = path.relative(parentReal, candidatePath)
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
}

function isSameOrInside(parentReal: string, candidatePath: string): boolean {
  const rel = path.relative(parentReal, candidatePath)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

/**
 * Recursively deletes a directory strictly inside `rootReal` WITHOUT following symlinks or junctions.
 * If a symlink or junction is encountered, it is never traversed; the link entry itself is skipped
 * (so targets outside userData can never be touched).
 */
async function removeDirectorySafely(
  rootReal: string,
  dirPath: string,
  result: DeleteAllAppDataResult
): Promise<void> {
  if (!isStrictlyInside(rootReal, dirPath)) {
    result.errors.push(`Refusing to delete path outside userData: ${dirPath}`)
    return
  }

  let st
  try {
    st = await lstat(dirPath)
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return
    }
    result.errors.push(err instanceof Error ? err.message : String(err))
    return
  }

  if (st.isSymbolicLink()) {
    result.skippedLinks.push(dirPath)
    return
  }

  if (!st.isDirectory()) {
    await unlink(dirPath)
    result.removedPaths.push(dirPath)
    return
  }

  const resolvedDir = await realpath(dirPath)
  if (!isStrictlyInside(rootReal, resolvedDir)) {
    result.errors.push(`Refusing to descend into path escaping userData: ${dirPath}`)
    return
  }

  const entries = await readdir(resolvedDir)
  for (const name of entries) {
    const childPath = path.join(resolvedDir, name)
    if (!isStrictlyInside(rootReal, childPath)) {
      result.errors.push(`Refusing to delete child escaping userData: ${childPath}`)
      continue
    }

    let childStat
    try {
      childStat = await lstat(childPath)
    } catch {
      continue
    }

    if (childStat.isSymbolicLink()) {
      result.skippedLinks.push(childPath)
      continue
    }

    if (childStat.isDirectory()) {
      await removeDirectorySafely(rootReal, childPath, result)
    } else {
      try {
        await unlink(childPath)
        result.removedPaths.push(childPath)
      } catch (err) {
        result.errors.push(
          `Failed to delete ${childPath}: ${err instanceof Error ? err.message : String(err)}`
        )
      }
    }
  }

  // Only remove the directory itself if we did not skip any symlink/junction inside it.
  const remaining = await readdir(resolvedDir)
  if (remaining.length === 0) {
    try {
      await rmdir(resolvedDir)
      result.removedPaths.push(resolvedDir)
    } catch (err) {
      result.errors.push(
        `Failed to remove directory ${resolvedDir}: ${err instanceof Error ? err.message : String(err)}`
      )
    }
  }
}

/**
 * Deletes only app-owned data inside the resolved `userDataDir`:
 * databases/snapshots (`workspace-dbs`), manual backups (`backups`),
 * diagnostic logs (`logs`), `settings.json`, `settings.json.bak`, and legacy `companion.db`.
 *
 * Safety guarantees:
 * - Never follows symlinks or junctions (skips them instead of recursing into targets).
 * - Never deletes anything outside `userDataDir`.
 * - Refuses to run if `workspacePath` is inside `userDataDir` or equals it.
 */
export async function deleteAllAppDataInUserData(
  userDataDir: string,
  options: { workspacePath?: string | null } = {}
): Promise<DeleteAllAppDataResult> {
  const result: DeleteAllAppDataResult = {
    removedPaths: [],
    skippedLinks: [],
    errors: []
  }

  let userDataReal: string
  try {
    userDataReal = await realpath(userDataDir)
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return result
    }
    result.errors.push(err instanceof Error ? err.message : String(err))
    return result
  }

  if (options.workspacePath) {
    try {
      const workspaceReal = await realpath(options.workspacePath)
      if (isSameOrInside(userDataReal, workspaceReal)) {
        throw new Error(
          'Refusing to delete app data because the solutions workspace is inside the userData directory.'
        )
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes('Refusing to delete app data')) {
        throw err
      }
      // If workspace folder does not exist / cannot be resolved, proceed with userData-only cleanup.
    }
  }

  for (const targetName of APP_DATA_DELETE_TARGETS) {
    const targetPath = path.join(userDataReal, targetName)
    if (!isStrictlyInside(userDataReal, targetPath)) {
      result.errors.push(`Refusing to delete path outside userData: ${targetPath}`)
      continue
    }

    let st
    try {
      st = await lstat(targetPath)
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        continue
      }
      result.errors.push(err instanceof Error ? err.message : String(err))
      continue
    }

    if (st.isSymbolicLink()) {
      result.skippedLinks.push(targetPath)
      continue
    }

    try {
      if (st.isDirectory()) {
        await removeDirectorySafely(userDataReal, targetPath, result)
      } else {
        await unlink(targetPath)
        result.removedPaths.push(targetPath)
      }
    } catch (err) {
      result.errors.push(
        `Failed to delete ${targetPath}: ${err instanceof Error ? err.message : String(err)}`
      )
    }
  }

  return result
}
