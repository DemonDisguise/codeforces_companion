import { lstat, readdir, realpath, unlink } from 'node:fs/promises'
import path from 'node:path'

export const LOG_RETENTION_DAYS = 14
export const CURRENT_LOG_FILENAME = 'companion.log'

export interface LogPruneResult {
  removedCount: number
  removedBytes: number
  skippedCount: number
  errors: string[]
}

function isInsideDir(parentReal: string, candidatePath: string): boolean {
  const rel = path.relative(parentReal, candidatePath)
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
}

/**
 * Deletes diagnostic log files older than LOG_RETENTION_DAYS from `<userData>/logs` only.
 * Never deletes the current active log (`companion.log`) and never follows symlinks/junctions.
 */
export async function pruneOldDiagnosticLogs(
  userDataDir: string,
  options: { nowMs?: number; retentionDays?: number; currentLogName?: string } = {}
): Promise<LogPruneResult> {
  const nowMs = options.nowMs ?? Date.now()
  const retentionDays = options.retentionDays ?? LOG_RETENTION_DAYS
  const currentLogName = (options.currentLogName ?? CURRENT_LOG_FILENAME).toLowerCase()
  const cutoffMs = nowMs - retentionDays * 24 * 60 * 60 * 1000

  const result: LogPruneResult = {
    removedCount: 0,
    removedBytes: 0,
    skippedCount: 0,
    errors: []
  }

  let userDataReal: string
  try {
    userDataReal = await realpath(userDataDir)
  } catch {
    return result
  }

  const logsDir = path.join(userDataReal, 'logs')
  if (!isInsideDir(userDataReal, logsDir)) {
    result.errors.push('Logs directory resolves outside userData.')
    return result
  }

  let logsStat
  try {
    logsStat = await lstat(logsDir)
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code
    if (code === 'ENOENT') {
      return result
    }
    result.errors.push(err instanceof Error ? err.message : String(err))
    return result
  }

  if (logsStat.isSymbolicLink() || !logsStat.isDirectory()) {
    result.errors.push('Refusing to prune logs through a symlink or non-directory.')
    return result
  }

  const logsReal = await realpath(logsDir)
  if (!isInsideDir(userDataReal, logsReal)) {
    result.errors.push('Resolved logs directory escapes userData.')
    return result
  }

  let entries: string[]
  try {
    entries = await readdir(logsReal)
  } catch (err) {
    result.errors.push(err instanceof Error ? err.message : String(err))
    return result
  }

  for (const name of entries) {
    if (name.toLowerCase() === currentLogName) {
      result.skippedCount += 1
      continue
    }

    const fullPath = path.join(logsReal, name)
    if (!isInsideDir(logsReal, fullPath)) {
      result.skippedCount += 1
      continue
    }

    let st
    try {
      st = await lstat(fullPath)
    } catch {
      result.skippedCount += 1
      continue
    }

    // Never follow symlinks/junctions and never delete subdirectories.
    if (st.isSymbolicLink() || !st.isFile()) {
      result.skippedCount += 1
      continue
    }

    if (st.mtimeMs >= cutoffMs) {
      result.skippedCount += 1
      continue
    }

    try {
      await unlink(fullPath)
      result.removedCount += 1
      result.removedBytes += st.size
    } catch (err) {
      result.errors.push(
        `Failed to remove ${name}: ${err instanceof Error ? err.message : String(err)}`
      )
    }
  }

  return result
}
