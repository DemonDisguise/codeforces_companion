export const MIN_RATING = 800
export const MAX_RATING = 3500
export const RATING_STEP = 100

export const STANDARD_IGNORED_FOLDERS: readonly string[] = [
  'edu',
  'reports',
  '.git',
  'node_modules'
]

const STANDARD_IGNORED_SET = new Set(STANDARD_IGNORED_FOLDERS.map((name) => name.toLowerCase()))

/**
 * Exact valid folder format: lowercase `r_` followed by a 3- or 4-digit integer
 * with no leading zeros, no suffix, and no whitespace.
 */
const RATING_FOLDER_EXACT_RE = /^r_([1-9]\d{2,3})$/

/**
 * Returns true iff `rating` is an integer multiple of 100 between 800 and 3500 inclusive.
 */
export function isValidRating(rating: number): boolean {
  return (
    typeof rating === 'number' &&
    Number.isInteger(rating) &&
    rating >= MIN_RATING &&
    rating <= MAX_RATING &&
    rating % RATING_STEP === 0
  )
}

/**
 * Parses a tracked rating folder name.
 * Valid names are strictly `r_800`, `r_900`, ..., `r_3500`:
 * lowercase `r_`, no leading zeros, multiple of 100, 800..3500 inclusive.
 * Returns the integer rating, or `null` for any other string.
 */
export function parseRatingFolder(name: string): number | null {
  if (typeof name !== 'string') {
    return null
  }
  const match = RATING_FOLDER_EXACT_RE.exec(name)
  if (!match || !match[1]) {
    return null
  }
  const rating = Number.parseInt(match[1], 10)
  return isValidRating(rating) ? rating : null
}

/**
 * Returns true for top-level folders that start with `r_` (case-insensitive)
 * but are NOT valid tracked rating folders and NOT standard ignored folders.
 */
export function isIgnoredRatingLikeFolder(name: string): boolean {
  if (typeof name !== 'string') {
    return false
  }
  const lower = name.toLowerCase()
  if (STANDARD_IGNORED_SET.has(lower)) {
    return false
  }
  if (!lower.startsWith('r_')) {
    return false
  }
  return parseRatingFolder(name) === null
}

/**
 * Extracts the first path segment of a relative POSIX/Windows path.
 */
export function getFirstPathSegment(relPath: string): string | null {
  const normalized = relPath.replace(/\\/g, '/').trim()
  if (normalized.length === 0) {
    return null
  }
  const slashIndex = normalized.indexOf('/')
  return slashIndex === -1 ? normalized : normalized.slice(0, slashIndex)
}

/**
 * Determines whether a stored database problem row belongs to a tracked valid rating folder.
 * Rows whose `group_rating` is invalid (e.g. 850, 1280, 700, 3600) or whose `rel_path`
 * sits under an invalid folder (e.g. `r_850/1367b.py`) are excluded from lists, counts,
 * reconciliation, reports, and analytics without being deleted or modified.
 */
export function isTrackedProblemRow(
  groupRating: number | null | undefined,
  relPath: string | null | undefined
): boolean {
  if (groupRating !== null && groupRating !== undefined && !isValidRating(groupRating)) {
    return false
  }
  if (relPath !== null && relPath !== undefined && relPath.trim().length > 0) {
    const firstSegment = getFirstPathSegment(relPath)
    if (firstSegment !== null && parseRatingFolder(firstSegment) === null) {
      return false
    }
  }
  return true
}

/**
 * Returns the canonical folder label for an ignored DB row (for helpful error messages).
 */
export function getIgnoredFolderLabel(
  groupRating: number | null | undefined,
  relPath: string | null | undefined
): string {
  if (relPath !== null && relPath !== undefined && relPath.trim().length > 0) {
    const firstSegment = getFirstPathSegment(relPath)
    if (firstSegment !== null && parseRatingFolder(firstSegment) === null) {
      return firstSegment
    }
  }
  if (groupRating !== null && groupRating !== undefined) {
    return `r_${groupRating}`
  }
  return 'ignored folder'
}

/**
 * Returns a deterministic sorted signature for an exact set of ignored folder names.
 * Used to persist notice dismissal per exact set.
 */
export function getIgnoredFoldersSignature(names: readonly string[]): string {
  const unique = Array.from(new Set(names)).sort((a, b) => a.localeCompare(b))
  return JSON.stringify(unique)
}

/**
 * Returns the one-line user-facing info notice for ignored `r_*` folders, or `null` if none.
 */
export function formatIgnoredFoldersNotice(names: readonly string[]): string | null {
  const unique = Array.from(new Set(names)).sort((a, b) => a.localeCompare(b))
  if (unique.length === 0) {
    return null
  }
  const noun = unique.length === 1 ? 'folder' : 'folders'
  return `Ignored ${unique.length} ${noun}: ${unique.join(', ')}. Tracked folders are r_800 to r_3500 in steps of 100.`
}

/**
 * Returns the full list of valid rating values: 800, 900, ..., 3500.
 */
export function getValidRatingsList(): number[] {
  const out: number[] = []
  for (let r = MIN_RATING; r <= MAX_RATING; r += RATING_STEP) {
    out.push(r)
  }
  return out
}
