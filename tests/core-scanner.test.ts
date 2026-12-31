import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { scanWorkspace } from '../src/core'

interface TreeEntrySnapshot {
  relativePath: string
  kind: 'dir' | 'file' | 'symlink'
  size: number
  mtimeMs: number
}

function captureTreeSnapshot(rootDir: string, currentDir: string = rootDir): TreeEntrySnapshot[] {
  const entries = fs.readdirSync(currentDir, { withFileTypes: true })
  const results: TreeEntrySnapshot[] = []

  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const fullPath = path.join(currentDir, entry.name)
    const relPath = path.relative(rootDir, fullPath).replace(/\\/g, '/')
    const stats = fs.lstatSync(fullPath)
    const kind = stats.isSymbolicLink() ? 'symlink' : stats.isDirectory() ? 'dir' : 'file'

    results.push({
      relativePath: relPath,
      kind,
      size: stats.size,
      mtimeMs: stats.mtimeMs
    })

    if (kind === 'dir') {
      results.push(...captureTreeSnapshot(rootDir, fullPath))
    }
  }

  return results
}

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function writeFixtureFile(baseDir: string, relativePath: string, content = ''): string {
  const fullPath = path.join(baseDir, relativePath)
  fs.mkdirSync(path.dirname(fullPath), { recursive: true })
  fs.writeFileSync(fullPath, content, 'utf8')
  return fullPath
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
    }
  }
})

describe('scanWorkspace', () => {
  it('scans rating folders and workflow subfolders while ignoring edu, reports, .git, node_modules, and non-rating folders', async () => {
    const workspace = makeTempDir('cf-scan-')

    writeFixtureFile(workspace, 'r_800/4a.py', '# 4A')
    writeFixtureFile(workspace, 'r_800/71A.py', '# 71A')
    writeFixtureFile(workspace, 'r_800/todo/1367B-even-array.py', '# 1367B')
    writeFixtureFile(workspace, 'r_800/attempted/1900C1.py', '# 1900C1')
    writeFixtureFile(workspace, 'r_800/later/1722a.py', '# 1722A')
    writeFixtureFile(workspace, 'r_800/p1.py', '# unrecognised')
    writeFixtureFile(workspace, 'r_800/notes.txt', 'notes')
    writeFixtureFile(workspace, 'r_800/other_sub/999A.py', '# ignored subfolder')

    // Empty rating folder
    fs.mkdirSync(path.join(workspace, 'r_1200'), { recursive: true })

    // Ignored folders
    writeFixtureFile(workspace, 'edu/segment_tree.py', '# ignore')
    writeFixtureFile(workspace, 'reports/2026-12-13.md', '# report')
    writeFixtureFile(workspace, 'reports/extra.py', '# ignore')
    writeFixtureFile(workspace, '.git/hooks/pre-commit.py', '# ignore')
    writeFixtureFile(workspace, 'node_modules/pkg/index.py', '# ignore')
    writeFixtureFile(workspace, 'misc/4a.py', '# ignore')

    const result = await scanWorkspace(workspace)

    expect(result.ratingFolders.map((f) => ({ name: f.name, rating: f.rating }))).toEqual([
      { name: 'r_800', rating: 800 },
      { name: 'r_1200', rating: 1200 }
    ])
    expect(result.ratingFolders[0].subfoldersFound).toEqual(['attempted', 'later', 'todo'])
    expect(result.ratingFolders[1].subfoldersFound).toEqual([])

    expect(result.files.map((f) => f.relativePath)).toEqual([
      'r_800/4a.py',
      'r_800/71A.py',
      'r_800/attempted/1900C1.py',
      'r_800/later/1722a.py',
      'r_800/p1.py',
      'r_800/todo/1367B-even-array.py'
    ])

    const unrecognised = result.files.find((f) => f.relativePath === 'r_800/p1.py')
    expect(unrecognised?.parseResult).toEqual({
      kind: 'unrecognised',
      localKey: 'local:r_800/p1.py',
      confidence: 'none'
    })

    expect(result.unsupportedFiles).toEqual([
      {
        filename: 'notes.txt',
        extension: '.txt',
        relativePath: 'r_800/notes.txt',
        absolutePath: path.join(workspace, 'r_800', 'notes.txt'),
        rating: 800,
        ratingFolderName: 'r_800',
        folderLocation: 'root'
      }
    ])

    expect(result.conflicts).toEqual([])
    expect(result.ignoredEntries).toEqual([
      '.git',
      'edu',
      'misc',
      'node_modules',
      'r_800/other_sub',
      'reports'
    ])
  })

  it('detects duplicates across root and todo with case differences as conflicts', async () => {
    const workspace = makeTempDir('cf-dups-')

    writeFixtureFile(workspace, 'r_800/4a.py', '# root')
    writeFixtureFile(workspace, 'r_800/TODO/4A_Watermelon.PY', '# todo')
    writeFixtureFile(workspace, 'r_800/Attempted/71a.py', '# attempted')

    const result = await scanWorkspace(workspace)

    expect(result.conflicts).toHaveLength(1)
    expect(result.conflicts[0].key).toBe('4:A')
    expect(result.conflicts[0].files.map((f) => f.relativePath)).toEqual([
      'r_800/4a.py',
      'r_800/TODO/4A_Watermelon.PY'
    ])
  })

  it('does not follow symlinks or junctions', async () => {
    const workspace = makeTempDir('cf-symlink-ws-')
    const outsideDir = makeTempDir('cf-symlink-outside-')

    writeFixtureFile(outsideDir, '100A.py', '# outside')
    writeFixtureFile(workspace, 'r_800/4a.py', '# inside')

    const junctionInRoot = path.join(workspace, 'r_900')
    const junctionInTodo = path.join(workspace, 'r_800', 'todo', 'linked_dir')
    fs.mkdirSync(path.join(workspace, 'r_800', 'todo'), { recursive: true })

    fs.symlinkSync(outsideDir, junctionInRoot, 'junction')
    fs.symlinkSync(outsideDir, junctionInTodo, 'junction')

    const result = await scanWorkspace(workspace)

    expect(result.ratingFolders.map((f) => f.name)).toEqual(['r_800'])
    expect(result.files.map((f) => f.relativePath)).toEqual(['r_800/4a.py'])
    expect(result.ignoredEntries).toContain('r_900')
  })

  it('is strictly read-only and leaves all files, folders, and mtimes unchanged', async () => {
    const workspace = makeTempDir('cf-readonly-')

    writeFixtureFile(workspace, 'r_800/4a.py', 'print(1)\n')
    writeFixtureFile(workspace, 'r_800/todo/71a.py', '')
    writeFixtureFile(workspace, 'r_800/readme.md', '# notes')
    writeFixtureFile(workspace, 'edu/test.py', 'pass\n')

    const before = captureTreeSnapshot(workspace)
    await scanWorkspace(workspace)
    const after = captureTreeSnapshot(workspace)

    expect(after).toEqual(before)
  })
})
