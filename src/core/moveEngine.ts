import { createHash } from 'crypto'
import { constants as fsConstants } from 'fs'
import * as fsPromises from 'fs/promises'
import { isAbsolute, join, posix, relative, resolve } from 'path'
import { isValidRating, parseRatingFolder } from './ratingFolder'

export type MoveTargetStatus = 'todo' | 'attempted' | 'later' | 'solved'

export const LOCKED_FILE_MESSAGE = 'Close the file in your editor and try again'

const RESERVED_WINDOWS_NAMES = new Set([
  'CON',
  'PRN',
  'AUX',
  'NUL',
  'COM1',
  'COM2',
  'COM3',
  'COM4',
  'COM5',
  'COM6',
  'COM7',
  'COM8',
  'COM9',
  'LPT1',
  'LPT2',
  'LPT3',
  'LPT4',
  'LPT5',
  'LPT6',
  'LPT7',
  'LPT8',
  'LPT9'
])

const INVALID_WINDOWS_CHARS_RE = /[<>:"|?*]/
const RETRYABLE_LOCK_CODES = new Set(['EBUSY', 'EPERM', 'EACCES'])
const DEFAULT_BACKOFF_MS = [50, 100, 200] as const

export interface MoveFsStats {
  isSymbolicLink(): boolean
  isDirectory(): boolean
  isFile(): boolean
  size: number
}

export interface MoveFileHandle {
  writeFile(data: Uint8Array): Promise<void>
  close(): Promise<void>
}

export interface MoveFileSystem {
  lstat(path: string): Promise<MoveFsStats>
  realpath(path: string): Promise<string>
  readdir(path: string): Promise<string[]>
  mkdir(path: string, options?: { recursive?: boolean }): Promise<string | undefined>
  rename(oldPath: string, newPath: string): Promise<void>
  open(path: string, flags: string): Promise<MoveFileHandle>
  readFile(path: string): Promise<Buffer>
  unlink(path: string): Promise<void>
}

export const nodeMoveFileSystem: MoveFileSystem = {
  lstat: (path) => fsPromises.lstat(path),
  realpath: (path) => fsPromises.realpath(path),
  readdir: (path) => fsPromises.readdir(path),
  mkdir: (path, options) => fsPromises.mkdir(path, options),
  rename: (oldPath, newPath) => fsPromises.rename(oldPath, newPath),
  open: async (path, flags) => {
    const handle = await fsPromises.open(path, flags)
    return {
      writeFile: (data: Uint8Array) => handle.writeFile(data),
      close: () => handle.close()
    }
  },
  readFile: (path) => fsPromises.readFile(path),
  unlink: (path) => fsPromises.unlink(path)
}

export interface MovePlanResult {
  ok: boolean
  needsMove: boolean
  sourceRelPath: string
  destinationRelPath: string
  sourceAbsPath: string | null
  destinationAbsPath: string | null
  collision: boolean
  collidingPath: string | null
  error: string | null
}

export interface ExecuteMoveOptions {
  workspacePath: string
  sourceRelPath: string
  destinationRelPath: string
  fs?: MoveFileSystem
  caseInsensitive?: boolean
  backoffMs?: readonly number[]
  onBeforeFsTouch?: (plan: {
    sourceRelPath: string
    destinationRelPath: string
  }) => void | Promise<void>
}

export interface ExecuteMoveResult {
  ok: boolean
  moved: boolean
  method: 'none' | 'rename' | 'copy_verify_unlink'
  sourceRelPath: string
  destinationRelPath: string
  sourceAbsPath: string | null
  destinationAbsPath: string | null
  collision: boolean
  collidingPath: string | null
  lockedFileError: boolean
  error: string | null
}

function getErrorCode(err: unknown): string | undefined {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const code = (err as { code?: unknown }).code
    return typeof code === 'string' ? code : undefined
  }
  return undefined
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) {
    return Promise.resolve()
  }
  return new Promise((resolveTimer) => setTimeout(resolveTimer, ms))
}

export async function withLockedFileRetry<T>(
  operation: () => Promise<T>,
  backoffMs: readonly number[] = DEFAULT_BACKOFF_MS
): Promise<T> {
  let attempt = 0
  while (true) {
    try {
      return await operation()
    } catch (err) {
      const code = getErrorCode(err)
      if (code && RETRYABLE_LOCK_CODES.has(code) && attempt < backoffMs.length) {
        await sleep(backoffMs[attempt])
        attempt += 1
        continue
      }
      throw err
    }
  }
}

export function normalizeComparisonPath(targetPath: string, caseInsensitive: boolean): string {
  const resolved = resolve(targetPath)
  return caseInsensitive ? resolved.toLowerCase() : resolved
}

export function isPathInsideWorkspace(
  workspaceRealPath: string,
  candidateRealPath: string,
  caseInsensitive: boolean = process.platform === 'win32'
): boolean {
  const normWorkspace = normalizeComparisonPath(workspaceRealPath, caseInsensitive)
  const normCandidate = normalizeComparisonPath(candidateRealPath, caseInsensitive)
  const rel = relative(normWorkspace, normCandidate)
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

export function validateRelativeWorkspacePath(relPath: string):
  | {
      ok: true
      segments: string[]
      normalizedRelPath: string
    }
  | {
      ok: false
      error: string
    } {
  if (typeof relPath !== 'string' || relPath.length === 0) {
    return { ok: false, error: 'Path cannot be empty.' }
  }
  if (relPath.includes('\0')) {
    return { ok: false, error: 'Path contains invalid NUL bytes.' }
  }
  if (isAbsolute(relPath) || relPath.startsWith('/') || relPath.startsWith('\\')) {
    return { ok: false, error: `Path "${relPath}" must be relative to the workspace.` }
  }
  if (/^[a-zA-Z]:/.test(relPath)) {
    return { ok: false, error: `Path "${relPath}" cannot include a drive letter.` }
  }

  const normalizedSlashes = relPath.replace(/\\/g, '/')
  const rawSegments = normalizedSlashes.split('/')

  for (const segment of rawSegments) {
    if (segment.length === 0) {
      return { ok: false, error: `Path "${relPath}" contains an empty segment.` }
    }
    if (segment === '.' || segment === '..') {
      return { ok: false, error: `Path traversal segment "${segment}" is not allowed.` }
    }
    if (INVALID_WINDOWS_CHARS_RE.test(segment)) {
      return { ok: false, error: `Path segment "${segment}" contains invalid characters.` }
    }
    if (segment.endsWith('.') || segment.endsWith(' ')) {
      return {
        ok: false,
        error: `Path segment "${segment}" cannot end with a dot or space on Windows.`
      }
    }
    const baseName = segment.split('.')[0].toUpperCase()
    if (RESERVED_WINDOWS_NAMES.has(baseName)) {
      return { ok: false, error: `Path segment "${segment}" uses a reserved Windows name.` }
    }
  }

  return {
    ok: true,
    segments: rawSegments,
    normalizedRelPath: rawSegments.join('/')
  }
}

export function computeTargetRelPath(
  currentRelPath: string,
  groupRating: number | null,
  toStatus: MoveTargetStatus
): { ok: true; destinationRelPath: string } | { ok: false; error: string } {
  const validatedSource = validateRelativeWorkspacePath(currentRelPath)
  if (!validatedSource.ok) {
    return validatedSource
  }

  const fileName = posix.basename(validatedSource.normalizedRelPath)
  let ratingFolderName: string | null = null
  if (groupRating !== null) {
    if (!isValidRating(groupRating)) {
      return {
        ok: false,
        error: `Cannot move into invalid rating folder r_${String(groupRating)}. Tracked folders are r_800 to r_3500 in steps of 100.`
      }
    }
    ratingFolderName = `r_${groupRating}`
  } else {
    const firstSegment = validatedSource.segments[0]
    if (firstSegment && parseRatingFolder(firstSegment) !== null) {
      ratingFolderName = firstSegment
    }
  }

  if (!ratingFolderName || parseRatingFolder(ratingFolderName) === null) {
    return {
      ok: false,
      error: 'Cannot determine a valid target rating folder (r_800 to r_3500 in steps of 100).'
    }
  }

  const destinationRelPath =
    toStatus === 'solved'
      ? posix.join(ratingFolderName, fileName)
      : posix.join(ratingFolderName, toStatus, fileName)

  const validatedDest = validateRelativeWorkspacePath(destinationRelPath)
  if (!validatedDest.ok) {
    return validatedDest
  }

  return { ok: true, destinationRelPath: validatedDest.normalizedRelPath }
}

async function resolveWorkspaceRealPath(
  workspacePath: string,
  fsApi: MoveFileSystem
): Promise<{ ok: true; workspaceRealPath: string } | { ok: false; error: string }> {
  try {
    const stats = await fsApi.lstat(workspacePath)
    if (stats.isSymbolicLink()) {
      return { ok: false, error: 'Workspace root cannot be a symlink or junction.' }
    }
    if (!stats.isDirectory()) {
      return { ok: false, error: 'Workspace path is not a directory.' }
    }
    const workspaceRealPath = await fsApi.realpath(workspacePath)
    return { ok: true, workspaceRealPath }
  } catch (err) {
    return {
      ok: false,
      error: `Workspace path is unavailable: ${err instanceof Error ? err.message : String(err)}`
    }
  }
}

async function verifyExistingSourceInsideWorkspace(
  workspaceRealPath: string,
  segments: string[],
  fsApi: MoveFileSystem,
  caseInsensitive: boolean
): Promise<{ ok: true; absPath: string } | { ok: false; error: string }> {
  let currentAbs = workspaceRealPath
  for (let i = 0; i < segments.length; i += 1) {
    currentAbs = join(currentAbs, segments[i])
    let stats: MoveFsStats
    try {
      stats = await fsApi.lstat(currentAbs)
    } catch (err) {
      const code = getErrorCode(err)
      if (code === 'ENOENT') {
        return { ok: false, error: `Source file does not exist: ${segments.join('/')}` }
      }
      return {
        ok: false,
        error: `Cannot inspect source path: ${err instanceof Error ? err.message : String(err)}`
      }
    }

    if (stats.isSymbolicLink()) {
      return { ok: false, error: `Symlink or junction is not allowed: ${segments[i]}` }
    }

    const resolvedReal = await fsApi.realpath(currentAbs)
    if (!isPathInsideWorkspace(workspaceRealPath, resolvedReal, caseInsensitive)) {
      return { ok: false, error: 'Source path escapes the workspace boundary.' }
    }

    if (i === segments.length - 1 && !stats.isFile()) {
      return { ok: false, error: 'Source path is not a regular file.' }
    }
  }

  return { ok: true, absPath: currentAbs }
}

async function verifyDestinationInsideWorkspaceAndCheckCollision(
  workspaceRealPath: string,
  segments: string[],
  fsApi: MoveFileSystem,
  caseInsensitive: boolean
): Promise<
  | { ok: true; absPath: string; collision: false; collidingPath: null }
  | { ok: true; absPath: string; collision: true; collidingPath: string }
  | { ok: false; error: string }
> {
  let currentDir = workspaceRealPath
  let existingDirExists = true

  for (let i = 0; i < segments.length - 1; i += 1) {
    currentDir = join(currentDir, segments[i])
    if (!existingDirExists) {
      continue
    }

    try {
      const stats = await fsApi.lstat(currentDir)
      if (stats.isSymbolicLink()) {
        return {
          ok: false,
          error: `Symlink or junction is not allowed in destination: ${segments[i]}`
        }
      }
      if (!stats.isDirectory()) {
        return {
          ok: false,
          error: `Destination parent "${segments[i]}" exists and is not a directory.`
        }
      }
      const resolvedReal = await fsApi.realpath(currentDir)
      if (!isPathInsideWorkspace(workspaceRealPath, resolvedReal, caseInsensitive)) {
        return { ok: false, error: 'Destination path escapes the workspace boundary.' }
      }
    } catch (err) {
      if (getErrorCode(err) === 'ENOENT') {
        existingDirExists = false
      } else {
        return {
          ok: false,
          error: `Cannot inspect destination path: ${err instanceof Error ? err.message : String(err)}`
        }
      }
    }
  }

  const destFileName = segments[segments.length - 1]
  const destAbsPath = join(currentDir, destFileName)

  if (existingDirExists) {
    // Check case-insensitively on Windows (or when configured) by reading directory entries
    try {
      const entries = await fsApi.readdir(currentDir)
      const targetKey = caseInsensitive ? destFileName.toLowerCase() : destFileName
      const match = entries.find((entry) =>
        caseInsensitive ? entry.toLowerCase() === targetKey : entry === targetKey
      )
      if (match) {
        return {
          ok: true,
          absPath: destAbsPath,
          collision: true,
          collidingPath: join(currentDir, match)
        }
      }
    } catch (err) {
      if (getErrorCode(err) !== 'ENOENT') {
        return {
          ok: false,
          error: `Cannot check destination directory: ${err instanceof Error ? err.message : String(err)}`
        }
      }
    }

    try {
      await fsApi.lstat(destAbsPath)
      return {
        ok: true,
        absPath: destAbsPath,
        collision: true,
        collidingPath: destAbsPath
      }
    } catch (err) {
      if (getErrorCode(err) !== 'ENOENT') {
        return {
          ok: false,
          error: `Cannot inspect destination path: ${err instanceof Error ? err.message : String(err)}`
        }
      }
    }
  }

  return {
    ok: true,
    absPath: destAbsPath,
    collision: false,
    collidingPath: null
  }
}

export async function planMove(options: {
  workspacePath: string
  sourceRelPath: string
  destinationRelPath: string
  fs?: MoveFileSystem
  caseInsensitive?: boolean
}): Promise<MovePlanResult> {
  const fsApi = options.fs ?? nodeMoveFileSystem
  const caseInsensitive = options.caseInsensitive ?? process.platform === 'win32'

  const srcValidation = validateRelativeWorkspacePath(options.sourceRelPath)
  if (!srcValidation.ok) {
    return {
      ok: false,
      needsMove: false,
      sourceRelPath: options.sourceRelPath,
      destinationRelPath: options.destinationRelPath,
      sourceAbsPath: null,
      destinationAbsPath: null,
      collision: false,
      collidingPath: null,
      error: srcValidation.error
    }
  }

  const destValidation = validateRelativeWorkspacePath(options.destinationRelPath)
  if (!destValidation.ok) {
    return {
      ok: false,
      needsMove: false,
      sourceRelPath: srcValidation.normalizedRelPath,
      destinationRelPath: options.destinationRelPath,
      sourceAbsPath: null,
      destinationAbsPath: null,
      collision: false,
      collidingPath: null,
      error: destValidation.error
    }
  }

  const workspaceCheck = await resolveWorkspaceRealPath(options.workspacePath, fsApi)
  if (!workspaceCheck.ok) {
    return {
      ok: false,
      needsMove: false,
      sourceRelPath: srcValidation.normalizedRelPath,
      destinationRelPath: destValidation.normalizedRelPath,
      sourceAbsPath: null,
      destinationAbsPath: null,
      collision: false,
      collidingPath: null,
      error: workspaceCheck.error
    }
  }

  const sourceCheck = await verifyExistingSourceInsideWorkspace(
    workspaceCheck.workspaceRealPath,
    srcValidation.segments,
    fsApi,
    caseInsensitive
  )
  if (!sourceCheck.ok) {
    return {
      ok: false,
      needsMove: false,
      sourceRelPath: srcValidation.normalizedRelPath,
      destinationRelPath: destValidation.normalizedRelPath,
      sourceAbsPath: null,
      destinationAbsPath: null,
      collision: false,
      collidingPath: null,
      error: sourceCheck.error
    }
  }

  const sameTarget =
    (caseInsensitive
      ? srcValidation.normalizedRelPath.toLowerCase() ===
        destValidation.normalizedRelPath.toLowerCase()
      : srcValidation.normalizedRelPath === destValidation.normalizedRelPath) ||
    normalizeComparisonPath(sourceCheck.absPath, caseInsensitive) ===
      normalizeComparisonPath(
        join(workspaceCheck.workspaceRealPath, ...destValidation.segments),
        caseInsensitive
      )

  if (sameTarget) {
    return {
      ok: true,
      needsMove: false,
      sourceRelPath: srcValidation.normalizedRelPath,
      destinationRelPath: destValidation.normalizedRelPath,
      sourceAbsPath: sourceCheck.absPath,
      destinationAbsPath: sourceCheck.absPath,
      collision: false,
      collidingPath: null,
      error: null
    }
  }

  const destCheck = await verifyDestinationInsideWorkspaceAndCheckCollision(
    workspaceCheck.workspaceRealPath,
    destValidation.segments,
    fsApi,
    caseInsensitive
  )
  if (!destCheck.ok) {
    return {
      ok: false,
      needsMove: false,
      sourceRelPath: srcValidation.normalizedRelPath,
      destinationRelPath: destValidation.normalizedRelPath,
      sourceAbsPath: sourceCheck.absPath,
      destinationAbsPath: null,
      collision: false,
      collidingPath: null,
      error: destCheck.error
    }
  }

  if (destCheck.collision) {
    return {
      ok: false,
      needsMove: true,
      sourceRelPath: srcValidation.normalizedRelPath,
      destinationRelPath: destValidation.normalizedRelPath,
      sourceAbsPath: sourceCheck.absPath,
      destinationAbsPath: destCheck.absPath,
      collision: true,
      collidingPath: destCheck.collidingPath,
      error: 'Destination file already exists. Never overwriting.'
    }
  }

  return {
    ok: true,
    needsMove: true,
    sourceRelPath: srcValidation.normalizedRelPath,
    destinationRelPath: destValidation.normalizedRelPath,
    sourceAbsPath: sourceCheck.absPath,
    destinationAbsPath: destCheck.absPath,
    collision: false,
    collidingPath: null,
    error: null
  }
}

function sha256Hex(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex')
}

export async function executeMove(options: ExecuteMoveOptions): Promise<ExecuteMoveResult> {
  const fsApi = options.fs ?? nodeMoveFileSystem
  const backoffMs = options.backoffMs ?? DEFAULT_BACKOFF_MS

  const plan = await planMove({
    workspacePath: options.workspacePath,
    sourceRelPath: options.sourceRelPath,
    destinationRelPath: options.destinationRelPath,
    fs: fsApi,
    caseInsensitive: options.caseInsensitive
  })

  if (!plan.ok || !plan.sourceAbsPath || !plan.destinationAbsPath) {
    return {
      ok: false,
      moved: false,
      method: 'none',
      sourceRelPath: plan.sourceRelPath,
      destinationRelPath: plan.destinationRelPath,
      sourceAbsPath: plan.sourceAbsPath,
      destinationAbsPath: plan.destinationAbsPath,
      collision: plan.collision,
      collidingPath: plan.collidingPath,
      lockedFileError: false,
      error: plan.error ?? 'Move validation failed.'
    }
  }

  if (!plan.needsMove) {
    return {
      ok: true,
      moved: false,
      method: 'none',
      sourceRelPath: plan.sourceRelPath,
      destinationRelPath: plan.destinationRelPath,
      sourceAbsPath: plan.sourceAbsPath,
      destinationAbsPath: plan.destinationAbsPath,
      collision: false,
      collidingPath: null,
      lockedFileError: false,
      error: null
    }
  }

  if (options.onBeforeFsTouch) {
    await options.onBeforeFsTouch({
      sourceRelPath: plan.sourceRelPath,
      destinationRelPath: plan.destinationRelPath
    })
  }

  const destParent = join(plan.destinationAbsPath, '..')

  try {
    await withLockedFileRetry(async () => {
      await fsApi.mkdir(destParent, { recursive: true })
    }, backoffMs)

    try {
      await withLockedFileRetry(
        () => fsApi.rename(plan.sourceAbsPath!, plan.destinationAbsPath!),
        backoffMs
      )
      return {
        ok: true,
        moved: true,
        method: 'rename',
        sourceRelPath: plan.sourceRelPath,
        destinationRelPath: plan.destinationRelPath,
        sourceAbsPath: plan.sourceAbsPath,
        destinationAbsPath: plan.destinationAbsPath,
        collision: false,
        collidingPath: null,
        lockedFileError: false,
        error: null
      }
    } catch (renameErr) {
      if (getErrorCode(renameErr) !== 'EXDEV') {
        throw renameErr
      }

      // Cross-volume fallback: exclusive-create copy, verify size & SHA-256 hash, then unlink source.
      const sourceBytes = await withLockedFileRetry(
        () => fsApi.readFile(plan.sourceAbsPath!),
        backoffMs
      )
      const sourceHash = sha256Hex(sourceBytes)

      const destHandle = await withLockedFileRetry(
        () => fsApi.open(plan.destinationAbsPath!, 'wx'),
        backoffMs
      )
      try {
        await destHandle.writeFile(sourceBytes)
      } finally {
        await destHandle.close()
      }

      const copiedBytes = await withLockedFileRetry(
        () => fsApi.readFile(plan.destinationAbsPath!),
        backoffMs
      )
      if (copiedBytes.length !== sourceBytes.length || sha256Hex(copiedBytes) !== sourceHash) {
        throw new Error('Cross-volume copy verification failed (size or hash mismatch).', {
          cause: renameErr
        })
      }

      await withLockedFileRetry(() => fsApi.unlink(plan.sourceAbsPath!), backoffMs)

      return {
        ok: true,
        moved: true,
        method: 'copy_verify_unlink',
        sourceRelPath: plan.sourceRelPath,
        destinationRelPath: plan.destinationRelPath,
        sourceAbsPath: plan.sourceAbsPath,
        destinationAbsPath: plan.destinationAbsPath,
        collision: false,
        collidingPath: null,
        lockedFileError: false,
        error: null
      }
    }
  } catch (err) {
    const code = getErrorCode(err)
    if (code === 'EEXIST') {
      return {
        ok: false,
        moved: false,
        method: 'none',
        sourceRelPath: plan.sourceRelPath,
        destinationRelPath: plan.destinationRelPath,
        sourceAbsPath: plan.sourceAbsPath,
        destinationAbsPath: plan.destinationAbsPath,
        collision: true,
        collidingPath: plan.destinationAbsPath,
        lockedFileError: false,
        error: 'Destination file already exists. Never overwriting.'
      }
    }
    if (code && RETRYABLE_LOCK_CODES.has(code)) {
      return {
        ok: false,
        moved: false,
        method: 'none',
        sourceRelPath: plan.sourceRelPath,
        destinationRelPath: plan.destinationRelPath,
        sourceAbsPath: plan.sourceAbsPath,
        destinationAbsPath: plan.destinationAbsPath,
        collision: false,
        collidingPath: null,
        lockedFileError: true,
        error: LOCKED_FILE_MESSAGE
      }
    }
    return {
      ok: false,
      moved: false,
      method: 'none',
      sourceRelPath: plan.sourceRelPath,
      destinationRelPath: plan.destinationRelPath,
      sourceAbsPath: plan.sourceAbsPath,
      destinationAbsPath: plan.destinationAbsPath,
      collision: false,
      collidingPath: null,
      lockedFileError: false,
      error: err instanceof Error ? err.message : String(err)
    }
  }
}

export { fsConstants }
