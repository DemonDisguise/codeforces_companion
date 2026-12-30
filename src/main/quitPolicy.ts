/**
 * Pure policy deciding whether closing the main window should quit the entire app.
 * On Windows (the supported v1 platform), the overlay window alone must never keep the app alive.
 */
export function shouldQuitOnMainWindowClose(
  isQuitting: boolean,
  platform: NodeJS.Platform = process.platform
): boolean {
  if (isQuitting) {
    return false
  }
  return platform !== 'darwin'
}
