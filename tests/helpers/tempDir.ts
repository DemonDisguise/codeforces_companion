import fs from 'node:fs'

/**
 * Removes a temporary directory with retries so transient Windows file locks
 * (antivirus, SQLite handle release) do not cause flaky test teardowns.
 */
export function removeTempDir(dir: string): void {
  fs.rmSync(dir, {
    recursive: true,
    force: true,
    maxRetries: 10,
    retryDelay: 50
  })
}
