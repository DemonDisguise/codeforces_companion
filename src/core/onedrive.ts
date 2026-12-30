/**
 * Returns true if the workspace path contains a folder segment whose name
 * starts with "OneDrive" (case-insensitive), e.g. `OneDrive`,
 * `OneDrive - Personal`, or `OneDrive - Contoso`.
 *
 * Pure function with no filesystem or Electron imports.
 */
export function isOneDrivePath(workspacePath: string | null | undefined): boolean {
  if (typeof workspacePath !== 'string') {
    return false
  }
  const trimmed = workspacePath.trim()
  if (trimmed.length === 0) {
    return false
  }
  const segments = trimmed.split(/[\\/]+/)
  for (const segment of segments) {
    if (segment.trim().toLowerCase().startsWith('onedrive')) {
      return true
    }
  }
  return false
}
