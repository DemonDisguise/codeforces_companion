/**
 * Validates that an IPC event came from the expected BrowserWindow's webContents.
 */
export function isIpcSenderAuthorized(
  senderId: number,
  allowedWebContentsId: number | null
): boolean {
  if (allowedWebContentsId === null) {
    return false
  }
  return senderId === allowedWebContentsId
}
