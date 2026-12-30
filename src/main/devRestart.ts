export interface PostDeleteDecisionInput {
  isPackaged: boolean
  backupPath: string | null
}

export interface PostDeleteDecision {
  action: 'relaunch' | 'quit-with-message'
  title: string
  message: string
}

/**
 * Pure decision for what to do after "Delete all app data" finishes cleanly.
 * - Packaged builds relaunch directly into onboarding.
 * - Dev builds (npm run dev) must NOT relaunch because the dev server exits with the app,
 *   which would leave a blank window; instead show a native message box and quit cleanly.
 */
export function decidePostDeleteAction(input: PostDeleteDecisionInput): PostDeleteDecision {
  const backupLine = input.backupPath
    ? `\n\nA backup was saved to:\n${input.backupPath}\n\nAfter setup, use Settings > Storage and data > Restore from file to bring it back.`
    : ''

  if (input.isPackaged) {
    return {
      action: 'relaunch',
      title: 'App data deleted',
      message: `App data deleted. Restarting into onboarding.${backupLine}`
    }
  }

  return {
    action: 'quit-with-message',
    title: 'App data deleted',
    message: `App data deleted. Start the app again to set it up.${backupLine}`
  }
}
