import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { initializeDatabase } from '../src/database'
import {
  emptySettings,
  getActiveWorkspaceEntry,
  getSettingsBackupFilePath,
  getSettingsFilePath,
  importWorkspacePathFromSettingsJson,
  readSettingsSafe,
  WORKSPACE_PATH_SETTING_KEY,
  writeSettings
} from '../src/main/settings'

const tempDirs: string[] = []

async function createTempUserDataDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cf-companion-settings-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('main settings storage', () => {
  it('returns missing status and empty v2 settings when settings.json does not exist', async () => {
    const userDataDir = await createTempUserDataDir()
    const result = await readSettingsSafe(userDataDir)
    expect(result.status).toBe('missing')
    expect(result.settings).toEqual(emptySettings())
  })

  it('writes v2 registry settings atomically and keeps settings.json.bak', async () => {
    const userDataDir = await createTempUserDataDir()
    const workspaceDir = path.join(userDataDir, 'mock-workspace')
    const now = new Date().toISOString()

    await writeSettings(userDataDir, {
      version: 2,
      activeId: 'ws-1',
      cfHandle: null,
      workspaces: [
        {
          id: 'ws-1',
          path: workspaceDir,
          canonicalKey: workspaceDir.toLowerCase(),
          dbFile: 'ws-1.db',
          createdAt: now,
          lastOpenedAt: now
        }
      ]
    })

    // Second write creates settings.json.bak from the first valid file.
    await writeSettings(userDataDir, {
      version: 2,
      activeId: 'ws-1',
      cfHandle: 'tourist',
      workspaces: [
        {
          id: 'ws-1',
          path: workspaceDir,
          canonicalKey: workspaceDir.toLowerCase(),
          dbFile: 'ws-1.db',
          createdAt: now,
          lastOpenedAt: now
        }
      ]
    })

    const loaded = await readSettingsSafe(userDataDir)
    expect(loaded.status).toBe('ok')
    expect(loaded.settings.cfHandle).toBe('tourist')
    expect(getActiveWorkspaceEntry(loaded.settings)?.path).toBe(workspaceDir)

    const bakRaw = JSON.parse(await readFile(getSettingsBackupFilePath(userDataDir), 'utf8')) as {
      cfHandle: string | null
    }
    expect(bakRaw.cfHandle).toBeNull()
  })

  it('recovers from settings.json.bak when primary is corrupt, and returns error when both fail', async () => {
    const userDataDir = await createTempUserDataDir()
    const settingsPath = getSettingsFilePath(userDataDir)
    const bakPath = getSettingsBackupFilePath(userDataDir)
    const workspaceDir = path.join(userDataDir, 'recovered-ws')
    const now = new Date().toISOString()

    await writeFile(
      bakPath,
      JSON.stringify({
        version: 2,
        activeId: 'ws-bak',
        cfHandle: 'benq',
        workspaces: [
          {
            id: 'ws-bak',
            path: workspaceDir,
            canonicalKey: workspaceDir.toLowerCase(),
            dbFile: 'ws-bak.db',
            createdAt: now,
            lastOpenedAt: now
          }
        ]
      }),
      'utf8'
    )
    await writeFile(settingsPath, '{not valid json', 'utf8')

    const recovered = await readSettingsSafe(userDataDir)
    expect(recovered.status).toBe('recovered-bak')
    expect(recovered.settings.activeId).toBe('ws-bak')
    expect(recovered.settings.cfHandle).toBe('benq')

    // Corrupt backup too -> must return status 'error' (never silently 'missing').
    await writeFile(bakPath, '{also bad', 'utf8')
    const failed = await readSettingsSafe(userDataDir)
    expect(failed.status).toBe('error')
    expect(failed.error).toBeTruthy()
  })

  it('imports workspacePath once from legacy settings.json into SQLite while leaving settings.json untouched', async () => {
    const userDataDir = await createTempUserDataDir()
    const legacyPath = path.join(userDataDir, 'legacy-ws')
    await writeFile(
      getSettingsFilePath(userDataDir),
      JSON.stringify({ workspacePath: legacyPath }),
      'utf8'
    )
    const beforeRaw = await readFile(getSettingsFilePath(userDataDir), 'utf8')

    const ctx = await initializeDatabase(':memory:')
    try {
      const imported = await importWorkspacePathFromSettingsJson(userDataDir, ctx.settings)
      expect(imported).toBe(legacyPath)
      expect(ctx.settings.get<string>(WORKSPACE_PATH_SETTING_KEY)).toBe(legacyPath)

      // settings.json must remain untouched.
      const afterRaw = await readFile(getSettingsFilePath(userDataDir), 'utf8')
      expect(afterRaw).toBe(beforeRaw)

      // Subsequent import does not overwrite an updated SQLite value.
      const newerPath = path.join(userDataDir, 'newer-ws')
      ctx.settings.set(WORKSPACE_PATH_SETTING_KEY, newerPath)
      const second = await importWorkspacePathFromSettingsJson(userDataDir, ctx.settings)
      expect(second).toBe(newerPath)
      expect(ctx.settings.get<string>(WORKSPACE_PATH_SETTING_KEY)).toBe(newerPath)
    } finally {
      ctx.close()
    }
  })
})
