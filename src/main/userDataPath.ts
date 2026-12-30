import { join, resolve } from 'path'

export const APP_USER_DATA_DIR_NAME = 'codeforces-companion'

export interface ResolveUserDataPathOptions {
  appDataDir: string
  override?: string | null
}

/**
 * Resolves the userData directory consistently across dev and packaged builds.
 * - If COMPANION_USER_DATA is set (non-empty), resolves and uses that override.
 * - Otherwise pins explicitly to `<appData>/codeforces-companion` so Electron's
 *   packaged productName ("Codeforces Companion") never forks the data folder.
 */
export function resolveUserDataPath(options: ResolveUserDataPathOptions): string {
  const trimmed = options.override?.trim()
  if (trimmed) {
    return resolve(trimmed)
  }
  return join(options.appDataDir, APP_USER_DATA_DIR_NAME)
}
