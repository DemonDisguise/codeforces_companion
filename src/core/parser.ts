export type ParseConfidence = 'high' | 'medium' | 'none'

export interface ParsedProblemResult {
  kind: 'parsed'
  contestId: number
  problemIndex: string
  canonicalKey: string
  confidence: 'high' | 'medium'
}

export interface UnrecognisedProblemResult {
  kind: 'unrecognised'
  localKey: string
  confidence: 'none'
}

export type FilenameParseResult = ParsedProblemResult | UnrecognisedProblemResult

const PROBLEM_STEM_REGEX = /^([1-9]\d{0,4})([a-z]\d?)(?:$|[-_. ].*)$/i
const CODEFORCES_ID_REGEX = /^([1-9]\d{0,4})(?:[:/])?([a-z]\d?)$/i

export interface ParsedCodeforcesId {
  contestId: number
  problemIndex: string
  canonicalKey: string
  displayId: string
}

/**
 * Parses a user-entered Codeforces problem ID (such as `1367B`, `4a`, `1900C1`,
 * or `1367:B`) into a canonical key and normalized display ID.
 */
export function parseCodeforcesId(input: string): ParsedCodeforcesId | null {
  const trimmed = input.trim()
  const match = CODEFORCES_ID_REGEX.exec(trimmed)
  if (!match) {
    return null
  }
  const contestId = Number.parseInt(match[1], 10)
  const problemIndex = match[2].toUpperCase()
  return {
    contestId,
    problemIndex,
    canonicalKey: `${contestId}:${problemIndex}`,
    displayId: `${contestId}${problemIndex}`
  }
}

export interface ProblemSortKey {
  contestId: number | null
  idx: string | null
  key: string
}

/**
 * Sorts problems numerically by contest ID ascending, then problem index
 * (with numeric suffix collation like C1, C2, C10), placing unrecognised
 * `local:` items (null contestId) after parsed problems.
 */
export function compareProblemOrder(a: ProblemSortKey, b: ProblemSortKey): number {
  if (a.contestId !== null && b.contestId !== null) {
    if (a.contestId !== b.contestId) {
      return a.contestId - b.contestId
    }
    const idxCmp = (a.idx ?? '').localeCompare(b.idx ?? '', undefined, {
      numeric: true,
      sensitivity: 'base'
    })
    if (idxCmp !== 0) {
      return idxCmp
    }
    return a.key.localeCompare(b.key)
  }
  if (a.contestId !== null) {
    return -1
  }
  if (b.contestId !== null) {
    return 1
  }
  return a.key.localeCompare(b.key)
}

function stripExtension(filename: string): string {
  const lastDot = filename.lastIndexOf('.')
  if (lastDot <= 0) {
    return filename
  }
  return filename.slice(0, lastDot)
}

function normalizeRelativePath(value: string): string {
  return value.replace(/\\/g, '/')
}

/**
 * Parses a Codeforces solution filename into a canonical problem identifier.
 * Case-insensitive; returns an `unrecognised` result with a `local:` key if
 * the filename does not clearly match `<contestId><index>[separator + slug]`.
 */
export function parseProblemFilename(
  filename: string,
  relativePath: string = filename
): FilenameParseResult {
  const stem = stripExtension(filename.trim())
  const match = PROBLEM_STEM_REGEX.exec(stem)

  if (!match) {
    return {
      kind: 'unrecognised',
      localKey: `local:${normalizeRelativePath(relativePath)}`,
      confidence: 'none'
    }
  }

  const contestId = Number.parseInt(match[1], 10)
  const problemIndex = match[2].toUpperCase()
  const hasSlug = stem.length > match[1].length + match[2].length

  return {
    kind: 'parsed',
    contestId,
    problemIndex,
    canonicalKey: `${contestId}:${problemIndex}`,
    confidence: hasSlug ? 'medium' : 'high'
  }
}
