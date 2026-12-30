export const DEFAULT_RATING_FOLDER_PATTERN = '^r_(\\d{3,4})$'

/**
 * Extracts the integer rating from a folder name matching the rating-folder regex.
 * Returns `null` when the folder name does not match.
 */
export function parseRatingFolderName(
  folderName: string,
  pattern: string | RegExp = DEFAULT_RATING_FOLDER_PATTERN
): number | null {
  const regex =
    typeof pattern === 'string'
      ? new RegExp(pattern, 'i')
      : new RegExp(
          pattern.source,
          pattern.flags.includes('i') ? pattern.flags : `${pattern.flags}i`
        )

  const match = regex.exec(folderName)
  if (!match || !match[1]) {
    return null
  }

  const rating = Number.parseInt(match[1], 10)
  return Number.isFinite(rating) ? rating : null
}
