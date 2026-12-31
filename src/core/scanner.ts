import type { Dirent } from 'node:fs'
import { lstat, readdir, realpath } from 'node:fs/promises'
import path from 'node:path'
import { type FilenameParseResult, parseProblemFilename } from './parser'
import {
  isIgnoredRatingLikeFolder,
  parseRatingFolder,
  STANDARD_IGNORED_FOLDERS
} from './ratingFolder'

export type WorkflowSubfolder = 'todo' | 'attempted' | 'later'
export type FolderLocation = 'root' | WorkflowSubfolder
export type SuggestedStatus = 'todo' | 'attempted' | 'later' | 'unreviewed'

export interface ScanOptions {
  ignoredFolders?: readonly string[]
  supportedExtensions?: readonly string[]
}

export interface ScannedRatingFolder {
  name: string
  rating: number
  relativePath: string
  subfoldersFound: WorkflowSubfolder[]
}

export interface ScannedFile {
  filename: string
  relativePath: string
  absolutePath: string
  rating: number
  ratingFolderName: string
  folderLocation: FolderLocation
  suggestedStatus: SuggestedStatus
  parseResult: FilenameParseResult
}

export interface UnsupportedFile {
  filename: string
  extension: string
  relativePath: string
  absolutePath: string
  rating: number
  ratingFolderName: string
  folderLocation: FolderLocation
}

export interface ScanConflict {
  key: string
  files: ScannedFile[]
}

export interface WorkspaceScanResult {
  workspacePath: string
  ratingFolders: ScannedRatingFolder[]
  files: ScannedFile[]
  unsupportedFiles: UnsupportedFile[]
  conflicts: ScanConflict[]
  ignoredEntries: string[]
  /** Top-level folders starting with `r_` (case-insensitive) that are not valid r_800..r_3500 step 100. */
  ignoredRatingFolders: string[]
}

export const DEFAULT_IGNORED_FOLDERS: readonly string[] = STANDARD_IGNORED_FOLDERS
export const DEFAULT_SUPPORTED_EXTENSIONS: readonly string[] = ['.py']

const WORKFLOW_SUBFOLDERS: readonly WorkflowSubfolder[] = ['todo', 'attempted', 'later']

function normalizeExtension(ext: string): string {
  const lower = ext.trim().toLowerCase()
  return lower.startsWith('.') ? lower : `.${lower}`
}

function toPosixRelative(rootPath: string, targetPath: string): string {
  return path.relative(rootPath, targetPath).replace(/\\/g, '/')
}

function isWithinWorkspace(workspaceRealPath: string, targetRealPath: string): boolean {
  const rel = path.relative(workspaceRealPath, targetRealPath)
  if (rel === '') {
    return true
  }
  return !rel.startsWith('..') && !path.isAbsolute(rel)
}

async function isSafeDirectoryEntry(
  entry: Dirent,
  fullPath: string,
  workspaceRealPath: string
): Promise<boolean> {
  if (entry.isSymbolicLink()) {
    return false
  }
  const stats = await lstat(fullPath)
  if (stats.isSymbolicLink()) {
    return false
  }
  const resolved = await realpath(fullPath)
  return isWithinWorkspace(workspaceRealPath, resolved)
}

function getSuggestedStatus(location: FolderLocation): SuggestedStatus {
  if (location === 'root') {
    return 'unreviewed'
  }
  return location
}

function findWorkflowSubfolder(name: string): WorkflowSubfolder | null {
  const lower = name.toLowerCase()
  for (const wf of WORKFLOW_SUBFOLDERS) {
    if (wf === lower) {
      return wf
    }
  }
  return null
}

/**
 * Performs a strictly read-only scan of a Codeforces solutions workspace.
 * Only enters folders matching the rating-folder pattern and their
 * `todo`, `attempted`, and `later` subfolders. Never follows symlinks/junctions.
 */
export async function scanWorkspace(
  workspacePath: string,
  options: ScanOptions = {}
): Promise<WorkspaceScanResult> {
  const resolvedWorkspace = path.resolve(workspacePath)
  const rootStats = await lstat(resolvedWorkspace)
  if (!rootStats.isDirectory()) {
    throw new Error(`Workspace path is not a directory: ${workspacePath}`)
  }
  const workspaceRealPath = await realpath(resolvedWorkspace)

  const ignoredSet = new Set(
    (options.ignoredFolders ?? DEFAULT_IGNORED_FOLDERS).map((name) => name.toLowerCase())
  )
  const supportedExtSet = new Set(
    (options.supportedExtensions ?? DEFAULT_SUPPORTED_EXTENSIONS).map(normalizeExtension)
  )

  const ratingFolders: ScannedRatingFolder[] = []
  const files: ScannedFile[] = []
  const unsupportedFiles: UnsupportedFile[] = []
  const ignoredEntries: string[] = []
  const ignoredRatingFolders: string[] = []

  async function scanFolderFiles(
    dirPath: string,
    rating: number,
    ratingFolderName: string,
    location: FolderLocation
  ): Promise<void> {
    const entries = await readdir(dirPath, { withFileTypes: true })
    for (const entry of entries) {
      const fullPath = path.join(dirPath, entry.name)
      const safe = await isSafeDirectoryEntry(entry, fullPath, workspaceRealPath)
      if (!safe) {
        ignoredEntries.push(toPosixRelative(resolvedWorkspace, fullPath))
        continue
      }

      const entryStats = await lstat(fullPath)
      if (!entryStats.isFile()) {
        continue
      }

      const relPath = toPosixRelative(resolvedWorkspace, fullPath)
      const ext = path.extname(entry.name).toLowerCase()
      if (!supportedExtSet.has(ext)) {
        unsupportedFiles.push({
          filename: entry.name,
          extension: ext,
          relativePath: relPath,
          absolutePath: fullPath,
          rating,
          ratingFolderName,
          folderLocation: location
        })
        continue
      }

      files.push({
        filename: entry.name,
        relativePath: relPath,
        absolutePath: fullPath,
        rating,
        ratingFolderName,
        folderLocation: location,
        suggestedStatus: getSuggestedStatus(location),
        parseResult: parseProblemFilename(entry.name, relPath)
      })
    }
  }

  const rootEntries = await readdir(resolvedWorkspace, { withFileTypes: true })
  for (const entry of rootEntries) {
    const fullPath = path.join(resolvedWorkspace, entry.name)
    const safe = await isSafeDirectoryEntry(entry, fullPath, workspaceRealPath)
    if (!safe) {
      ignoredEntries.push(toPosixRelative(resolvedWorkspace, fullPath))
      continue
    }

    const entryStats = await lstat(fullPath)
    if (!entryStats.isDirectory()) {
      continue
    }

    if (ignoredSet.has(entry.name.toLowerCase())) {
      ignoredEntries.push(entry.name)
      continue
    }

    const rating = parseRatingFolder(entry.name)
    if (rating === null) {
      ignoredEntries.push(entry.name)
      if (isIgnoredRatingLikeFolder(entry.name)) {
        ignoredRatingFolders.push(entry.name)
      }
      continue
    }

    const subfoldersFound: WorkflowSubfolder[] = []
    await scanFolderFiles(fullPath, rating, entry.name, 'root')

    const ratingSubEntries = await readdir(fullPath, { withFileTypes: true })
    for (const subEntry of ratingSubEntries) {
      const subFullPath = path.join(fullPath, subEntry.name)
      const safeSub = await isSafeDirectoryEntry(subEntry, subFullPath, workspaceRealPath)
      if (!safeSub) {
        ignoredEntries.push(toPosixRelative(resolvedWorkspace, subFullPath))
        continue
      }

      const subStats = await lstat(subFullPath)
      if (!subStats.isDirectory()) {
        continue
      }

      const wf = findWorkflowSubfolder(subEntry.name)
      if (!wf) {
        ignoredEntries.push(toPosixRelative(resolvedWorkspace, subFullPath))
        continue
      }

      subfoldersFound.push(wf)
      await scanFolderFiles(subFullPath, rating, entry.name, wf)
    }

    subfoldersFound.sort()
    ratingFolders.push({
      name: entry.name,
      rating,
      relativePath: toPosixRelative(resolvedWorkspace, fullPath),
      subfoldersFound
    })
  }

  ratingFolders.sort((a, b) => a.rating - b.rating || a.name.localeCompare(b.name))
  files.sort((a, b) => a.relativePath.localeCompare(b.relativePath))
  unsupportedFiles.sort((a, b) => a.relativePath.localeCompare(b.relativePath))
  ignoredEntries.sort()
  ignoredRatingFolders.sort((a, b) => a.localeCompare(b))

  const filesByKey = new Map<string, ScannedFile[]>()
  for (const file of files) {
    if (file.parseResult.kind !== 'parsed') {
      continue
    }
    const key = file.parseResult.canonicalKey
    const list = filesByKey.get(key)
    if (list) {
      list.push(file)
    } else {
      filesByKey.set(key, [file])
    }
  }

  const conflicts: ScanConflict[] = []
  for (const [key, groupedFiles] of filesByKey.entries()) {
    if (groupedFiles.length > 1) {
      conflicts.push({ key, files: groupedFiles })
    }
  }
  conflicts.sort((a, b) => a.key.localeCompare(b.key))

  return {
    workspacePath: resolvedWorkspace,
    ratingFolders,
    files,
    unsupportedFiles,
    conflicts,
    ignoredEntries,
    ignoredRatingFolders
  }
}
