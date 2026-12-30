export type CfApiErrorCode =
  'network' | 'timeout' | 'rate-limited' | 'api-failed' | 'invalid-json' | 'schema-mismatch'

export class CfApiError extends Error {
  readonly code: CfApiErrorCode
  readonly comment?: string
  readonly statusCode?: number

  constructor(
    code: CfApiErrorCode,
    message: string,
    options: { comment?: string; statusCode?: number; cause?: unknown } = {}
  ) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined)
    this.name = 'CfApiError'
    this.code = code
    this.comment = options.comment
    this.statusCode = options.statusCode
  }
}

export interface CfProblem {
  contestId: number
  index: string
  name: string
  type?: string
  points?: number
  rating: number | null
  tags: string[]
}

export interface CfProblemStatistic {
  contestId?: number
  index: string
  solvedCount: number
}

export interface CfProblemsetProblemsResult {
  problems: CfProblem[]
  problemStatistics: CfProblemStatistic[]
}

export interface CfUserInfo {
  handle: string
  rating: number | null
  maxRating: number | null
  rank: string | null
  maxRank: string | null
}

export interface CfSubmission {
  submissionId: number
  contestId: number | null
  problemIndex: string | null
  verdict: string | null
  creationTime: number
  language: string | null
  passedTestCount: number | null
  timeMs: number | null
  memoryBytes: number | null
}

export interface CfRatingChange {
  contestId: number
  contestName: string
  rank: number
  oldRating: number
  newRating: number
  ratingUpdateTime: number
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>
export type SleepFn = (ms: number) => Promise<void>

export interface CfClientOptions {
  baseUrl?: string
  minIntervalMs?: number
  timeoutMs?: number
  rateLimitRetryDelayMs?: number
  userAgent?: string
  fetchFn?: FetchLike
  sleepFn?: SleepFn
  nowFn?: () => number
}

const DEFAULT_BASE_URL = 'https://codeforces.com/api'
const DEFAULT_MIN_INTERVAL_MS = 2500
const DEFAULT_TIMEOUT_MS = 20_000
const DEFAULT_RATE_LIMIT_RETRY_DELAY_MS = 2500
const DEFAULT_USER_AGENT = 'CodeforcesCompanion/0.1.0 (desktop; +https://codeforces.com/apiHelp)'

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isRateLimitComment(comment: string | undefined): boolean {
  if (!comment) return false
  return comment.toLowerCase().includes('call limit exceeded')
}

export function validateCfEnvelope(raw: unknown): {
  status: 'OK' | 'FAILED'
  comment?: string
  result?: unknown
} {
  if (!isPlainObject(raw)) {
    throw new CfApiError('schema-mismatch', 'Codeforces API response must be a JSON object.')
  }
  const { status, comment, result } = raw
  if (status !== 'OK' && status !== 'FAILED') {
    throw new CfApiError(
      'schema-mismatch',
      'Codeforces API response has an invalid or missing status field.'
    )
  }
  if (comment !== undefined && typeof comment !== 'string') {
    throw new CfApiError('schema-mismatch', 'Codeforces API response comment must be a string.')
  }
  if (status === 'OK' && !('result' in raw)) {
    throw new CfApiError('schema-mismatch', 'Codeforces API OK response is missing result.')
  }
  return { status, comment, result }
}

function validateCfProblem(raw: unknown, indexInArray: number): CfProblem | null {
  if (!isPlainObject(raw)) {
    throw new CfApiError(
      'schema-mismatch',
      `Invalid problem entry at index ${indexInArray}: expected object.`
    )
  }

  const { contestId, index, name, type, points, rating, tags } = raw

  // Some custom/gym problemsets omit contestId; skip those rather than failing the whole catalogue,
  // but validate contestId type whenever it is present.
  if (contestId !== undefined) {
    if (typeof contestId !== 'number' || !Number.isInteger(contestId) || contestId <= 0) {
      throw new CfApiError(
        'schema-mismatch',
        `Invalid problem.contestId at index ${indexInArray}: expected positive integer.`
      )
    }
  }

  if (typeof index !== 'string' || index.trim().length === 0) {
    throw new CfApiError(
      'schema-mismatch',
      `Invalid problem.index at index ${indexInArray}: expected non-empty string.`
    )
  }

  if (typeof name !== 'string') {
    throw new CfApiError(
      'schema-mismatch',
      `Invalid problem.name at index ${indexInArray}: expected string.`
    )
  }

  if (type !== undefined && typeof type !== 'string') {
    throw new CfApiError(
      'schema-mismatch',
      `Invalid problem.type at index ${indexInArray}: expected string.`
    )
  }

  if (points !== undefined && (typeof points !== 'number' || !Number.isFinite(points))) {
    throw new CfApiError(
      'schema-mismatch',
      `Invalid problem.points at index ${indexInArray}: expected finite number.`
    )
  }

  if (rating !== undefined && (typeof rating !== 'number' || !Number.isInteger(rating))) {
    throw new CfApiError(
      'schema-mismatch',
      `Invalid problem.rating at index ${indexInArray}: expected integer.`
    )
  }

  if (!Array.isArray(tags) || !tags.every((tag) => typeof tag === 'string')) {
    throw new CfApiError(
      'schema-mismatch',
      `Invalid problem.tags at index ${indexInArray}: expected string array.`
    )
  }

  if (contestId === undefined) {
    return null
  }

  return {
    contestId,
    index: index.trim().toUpperCase(),
    name,
    ...(type !== undefined ? { type } : {}),
    ...(points !== undefined ? { points } : {}),
    rating: rating ?? null,
    tags: [...tags]
  }
}

function validateCfProblemStatistic(raw: unknown, indexInArray: number): CfProblemStatistic {
  if (!isPlainObject(raw)) {
    throw new CfApiError(
      'schema-mismatch',
      `Invalid problemStatistics entry at index ${indexInArray}: expected object.`
    )
  }
  const { contestId, index, solvedCount } = raw
  if (contestId !== undefined && (typeof contestId !== 'number' || !Number.isInteger(contestId))) {
    throw new CfApiError(
      'schema-mismatch',
      `Invalid problemStatistics.contestId at index ${indexInArray}: expected integer.`
    )
  }
  if (typeof index !== 'string' || index.trim().length === 0) {
    throw new CfApiError(
      'schema-mismatch',
      `Invalid problemStatistics.index at index ${indexInArray}: expected non-empty string.`
    )
  }
  if (typeof solvedCount !== 'number' || !Number.isInteger(solvedCount) || solvedCount < 0) {
    throw new CfApiError(
      'schema-mismatch',
      `Invalid problemStatistics.solvedCount at index ${indexInArray}: expected non-negative integer.`
    )
  }
  return {
    ...(contestId !== undefined ? { contestId } : {}),
    index: index.trim().toUpperCase(),
    solvedCount
  }
}

export function validateProblemsetProblemsResult(raw: unknown): CfProblemsetProblemsResult {
  if (!isPlainObject(raw)) {
    throw new CfApiError(
      'schema-mismatch',
      'problemset.problems result must be an object with problems and problemStatistics.'
    )
  }
  if (!Array.isArray(raw.problems)) {
    throw new CfApiError('schema-mismatch', 'problemset.problems result.problems must be an array.')
  }
  if (raw.problemStatistics !== undefined && !Array.isArray(raw.problemStatistics)) {
    throw new CfApiError(
      'schema-mismatch',
      'problemset.problems result.problemStatistics must be an array.'
    )
  }

  const problems: CfProblem[] = []
  for (let i = 0; i < raw.problems.length; i += 1) {
    const validated = validateCfProblem(raw.problems[i], i)
    if (validated) {
      problems.push(validated)
    }
  }

  const problemStatistics: CfProblemStatistic[] = []
  if (Array.isArray(raw.problemStatistics)) {
    for (let i = 0; i < raw.problemStatistics.length; i += 1) {
      problemStatistics.push(validateCfProblemStatistic(raw.problemStatistics[i], i))
    }
  }

  return { problems, problemStatistics }
}

export function validateUserInfoResult(raw: unknown): CfUserInfo[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new CfApiError('schema-mismatch', 'user.info result must be a non-empty array.')
  }

  const users: CfUserInfo[] = []
  for (let i = 0; i < raw.length; i += 1) {
    const entry = raw[i]
    if (!isPlainObject(entry)) {
      throw new CfApiError('schema-mismatch', `Invalid user.info entry at index ${i}.`)
    }
    const { handle, rating, maxRating, rank, maxRank } = entry
    if (typeof handle !== 'string' || handle.trim().length === 0) {
      throw new CfApiError(
        'schema-mismatch',
        `Invalid user.info.handle at index ${i}: expected non-empty string.`
      )
    }
    if (rating !== undefined && (typeof rating !== 'number' || !Number.isInteger(rating))) {
      throw new CfApiError(
        'schema-mismatch',
        `Invalid user.info.rating at index ${i}: expected integer.`
      )
    }
    if (
      maxRating !== undefined &&
      (typeof maxRating !== 'number' || !Number.isInteger(maxRating))
    ) {
      throw new CfApiError(
        'schema-mismatch',
        `Invalid user.info.maxRating at index ${i}: expected integer.`
      )
    }
    if (rank !== undefined && typeof rank !== 'string') {
      throw new CfApiError(
        'schema-mismatch',
        `Invalid user.info.rank at index ${i}: expected string.`
      )
    }
    if (maxRank !== undefined && typeof maxRank !== 'string') {
      throw new CfApiError(
        'schema-mismatch',
        `Invalid user.info.maxRank at index ${i}: expected string.`
      )
    }
    users.push({
      handle: handle.trim(),
      rating: rating ?? null,
      maxRating: maxRating ?? null,
      rank: rank ?? null,
      maxRank: maxRank ?? null
    })
  }
  return users
}

export function validateUserStatusResult(raw: unknown): CfSubmission[] {
  if (!Array.isArray(raw)) {
    throw new CfApiError('schema-mismatch', 'user.status result must be an array.')
  }

  const submissions: CfSubmission[] = []
  for (let i = 0; i < raw.length; i += 1) {
    const entry = raw[i]
    if (!isPlainObject(entry)) {
      throw new CfApiError('schema-mismatch', `Invalid user.status entry at index ${i}.`)
    }
    const {
      id,
      creationTimeSeconds,
      problem,
      verdict,
      programmingLanguage,
      passedTestCount,
      timeConsumedMillis,
      memoryConsumedBytes
    } = entry

    if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0) {
      throw new CfApiError(
        'schema-mismatch',
        `Invalid submission.id at index ${i}: expected positive integer.`
      )
    }
    if (
      typeof creationTimeSeconds !== 'number' ||
      !Number.isInteger(creationTimeSeconds) ||
      creationTimeSeconds < 0
    ) {
      throw new CfApiError(
        'schema-mismatch',
        `Invalid submission.creationTimeSeconds at index ${i}: expected non-negative integer.`
      )
    }

    let contestId: number | null = null
    let problemIndex: string | null = null
    if (problem !== undefined) {
      if (!isPlainObject(problem)) {
        throw new CfApiError('schema-mismatch', `Invalid submission.problem at index ${i}.`)
      }
      if (problem.contestId !== undefined) {
        if (
          typeof problem.contestId !== 'number' ||
          !Number.isInteger(problem.contestId) ||
          problem.contestId <= 0
        ) {
          throw new CfApiError(
            'schema-mismatch',
            `Invalid submission.problem.contestId at index ${i}: expected positive integer.`
          )
        }
        contestId = problem.contestId
      }
      if (problem.index !== undefined) {
        if (typeof problem.index !== 'string') {
          throw new CfApiError(
            'schema-mismatch',
            `Invalid submission.problem.index at index ${i}: expected string.`
          )
        }
        const trimmedIdx = problem.index.trim().toUpperCase()
        problemIndex = trimmedIdx.length > 0 ? trimmedIdx : null
      }
    }

    if (verdict !== undefined && typeof verdict !== 'string') {
      throw new CfApiError(
        'schema-mismatch',
        `Invalid submission.verdict at index ${i}: expected string.`
      )
    }
    if (programmingLanguage !== undefined && typeof programmingLanguage !== 'string') {
      throw new CfApiError(
        'schema-mismatch',
        `Invalid submission.programmingLanguage at index ${i}: expected string.`
      )
    }
    if (
      passedTestCount !== undefined &&
      (typeof passedTestCount !== 'number' ||
        !Number.isInteger(passedTestCount) ||
        passedTestCount < 0)
    ) {
      throw new CfApiError(
        'schema-mismatch',
        `Invalid submission.passedTestCount at index ${i}: expected non-negative integer.`
      )
    }
    if (
      timeConsumedMillis !== undefined &&
      (typeof timeConsumedMillis !== 'number' ||
        !Number.isInteger(timeConsumedMillis) ||
        timeConsumedMillis < 0)
    ) {
      throw new CfApiError(
        'schema-mismatch',
        `Invalid submission.timeConsumedMillis at index ${i}: expected non-negative integer.`
      )
    }
    if (
      memoryConsumedBytes !== undefined &&
      (typeof memoryConsumedBytes !== 'number' ||
        !Number.isInteger(memoryConsumedBytes) ||
        memoryConsumedBytes < 0)
    ) {
      throw new CfApiError(
        'schema-mismatch',
        `Invalid submission.memoryConsumedBytes at index ${i}: expected non-negative integer.`
      )
    }

    // Never store source code; only keep compact submission metadata.
    submissions.push({
      submissionId: id,
      contestId,
      problemIndex,
      verdict: verdict ?? null,
      creationTime: creationTimeSeconds,
      language: programmingLanguage ?? null,
      passedTestCount: passedTestCount ?? null,
      timeMs: timeConsumedMillis ?? null,
      memoryBytes: memoryConsumedBytes ?? null
    })
  }
  return submissions
}

export function validateUserRatingResult(raw: unknown): CfRatingChange[] {
  if (!Array.isArray(raw)) {
    throw new CfApiError('schema-mismatch', 'user.rating result must be an array.')
  }

  const changes: CfRatingChange[] = []
  for (let i = 0; i < raw.length; i += 1) {
    const entry = raw[i]
    if (!isPlainObject(entry)) {
      throw new CfApiError('schema-mismatch', `Invalid user.rating entry at index ${i}.`)
    }
    const { contestId, contestName, rank, oldRating, newRating, ratingUpdateTimeSeconds } = entry
    if (typeof contestId !== 'number' || !Number.isInteger(contestId) || contestId <= 0) {
      throw new CfApiError(
        'schema-mismatch',
        `Invalid user.rating.contestId at index ${i}: expected positive integer.`
      )
    }
    if (typeof contestName !== 'string') {
      throw new CfApiError(
        'schema-mismatch',
        `Invalid user.rating.contestName at index ${i}: expected string.`
      )
    }
    if (typeof rank !== 'number' || !Number.isInteger(rank) || rank < 0) {
      throw new CfApiError(
        'schema-mismatch',
        `Invalid user.rating.rank at index ${i}: expected non-negative integer.`
      )
    }
    if (typeof oldRating !== 'number' || !Number.isInteger(oldRating)) {
      throw new CfApiError(
        'schema-mismatch',
        `Invalid user.rating.oldRating at index ${i}: expected integer.`
      )
    }
    if (typeof newRating !== 'number' || !Number.isInteger(newRating)) {
      throw new CfApiError(
        'schema-mismatch',
        `Invalid user.rating.newRating at index ${i}: expected integer.`
      )
    }
    if (
      typeof ratingUpdateTimeSeconds !== 'number' ||
      !Number.isInteger(ratingUpdateTimeSeconds) ||
      ratingUpdateTimeSeconds < 0
    ) {
      throw new CfApiError(
        'schema-mismatch',
        `Invalid user.rating.ratingUpdateTimeSeconds at index ${i}: expected non-negative integer.`
      )
    }

    changes.push({
      contestId,
      contestName,
      rank,
      oldRating,
      newRating,
      ratingUpdateTime: ratingUpdateTimeSeconds
    })
  }
  return changes
}

export function formatCfApiError(err: unknown, context?: { handle?: string }): string {
  if (err instanceof CfApiError) {
    if (err.code === 'network' || err.code === 'timeout') {
      return 'Offline or could not reach Codeforces. Check your internet connection and try again.'
    }
    if (err.code === 'rate-limited') {
      return 'Codeforces rate limit exceeded. Wait a few seconds and try again.'
    }
    if (
      err.code === 'api-failed' &&
      err.comment &&
      err.comment.toLowerCase().includes('not found')
    ) {
      return context?.handle
        ? `Handle "${context.handle}" was not found on Codeforces.`
        : 'Handle was not found on Codeforces.'
    }
    return err.message
  }
  if (err instanceof Error) {
    return err.message
  }
  return 'Codeforces API request failed.'
}

export class CfApiClient {
  private readonly baseUrl: string
  private readonly minIntervalMs: number
  private readonly timeoutMs: number
  private readonly rateLimitRetryDelayMs: number
  private readonly userAgent: string
  private readonly fetchFn: FetchLike
  private readonly sleepFn: SleepFn
  private readonly nowFn: () => number

  private queueTail: Promise<void> = Promise.resolve()
  private lastRequestCompletedAt: number | null = null

  constructor(options: CfClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '')
    this.minIntervalMs = Math.max(0, options.minIntervalMs ?? DEFAULT_MIN_INTERVAL_MS)
    this.timeoutMs = Math.max(1, options.timeoutMs ?? DEFAULT_TIMEOUT_MS)
    this.rateLimitRetryDelayMs = Math.max(
      this.minIntervalMs,
      options.rateLimitRetryDelayMs ?? DEFAULT_RATE_LIMIT_RETRY_DELAY_MS
    )
    this.userAgent = options.userAgent ?? DEFAULT_USER_AGENT
    this.fetchFn = options.fetchFn ?? ((input, init) => fetch(input, init))
    this.sleepFn = options.sleepFn ?? defaultSleep
    this.nowFn = options.nowFn ?? (() => Date.now())
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queueTail.then(task, task)
    this.queueTail = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  private async waitForSlot(extraWaitMs = 0): Promise<void> {
    if (this.lastRequestCompletedAt !== null) {
      const elapsed = this.nowFn() - this.lastRequestCompletedAt
      const requiredWait = Math.max(this.minIntervalMs - elapsed, extraWaitMs)
      if (requiredWait > 0) {
        await this.sleepFn(requiredWait)
      }
    } else if (extraWaitMs > 0) {
      await this.sleepFn(extraWaitMs)
    }
  }

  private async executeOnce<T>(
    method: string,
    params: Record<string, string | number | undefined>,
    validateResult: (raw: unknown) => T
  ): Promise<T> {
    const url = new URL(`${this.baseUrl}/${method}`)
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined) {
        url.searchParams.set(key, String(value))
      }
    }

    const controller = new AbortController()
    const timer = setTimeout(() => {
      controller.abort()
    }, this.timeoutMs)

    let response: Response
    try {
      response = await this.fetchFn(url.toString(), {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'User-Agent': this.userAgent
        },
        signal: controller.signal
      })
    } catch (err) {
      if (controller.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
        throw new CfApiError(
          'timeout',
          `Codeforces API request timed out after ${Math.round(this.timeoutMs / 1000)}s.`,
          { cause: err }
        )
      }
      throw new CfApiError(
        'network',
        'Could not reach Codeforces API. Check your internet connection and try again.',
        { cause: err }
      )
    } finally {
      clearTimeout(timer)
      this.lastRequestCompletedAt = this.nowFn()
    }

    let rawText: string
    try {
      rawText = await response.text()
    } catch (err) {
      throw new CfApiError('network', 'Failed while reading Codeforces API response body.', {
        statusCode: response.status,
        cause: err
      })
    }

    let parsed: unknown
    try {
      parsed = JSON.parse(rawText)
    } catch (err) {
      if (!response.ok) {
        throw new CfApiError('api-failed', `Codeforces API returned HTTP ${response.status}.`, {
          statusCode: response.status,
          cause: err
        })
      }
      throw new CfApiError('invalid-json', 'Codeforces API returned invalid JSON.', {
        statusCode: response.status,
        cause: err
      })
    }

    const envelope = validateCfEnvelope(parsed)
    if (envelope.status === 'FAILED') {
      const comment = envelope.comment ?? 'Unknown Codeforces API error.'
      if (isRateLimitComment(envelope.comment)) {
        throw new CfApiError('rate-limited', `Codeforces API rate limit exceeded: ${comment}`, {
          comment,
          statusCode: response.status
        })
      }
      throw new CfApiError('api-failed', `Codeforces API error: ${comment}`, {
        comment,
        statusCode: response.status
      })
    }

    return validateResult(envelope.result)
  }

  async callMethod<T>(
    method: string,
    params: Record<string, string | number | undefined>,
    validateResult: (raw: unknown) => T
  ): Promise<T> {
    return this.enqueue(async () => {
      await this.waitForSlot()
      try {
        return await this.executeOnce(method, params, validateResult)
      } catch (err) {
        if (err instanceof CfApiError && err.code === 'rate-limited') {
          await this.waitForSlot(this.rateLimitRetryDelayMs)
          return await this.executeOnce(method, params, validateResult)
        }
        throw err
      }
    })
  }

  async getProblemsetProblems(
    options: { tags?: string[]; problemsetName?: string } = {}
  ): Promise<CfProblemsetProblemsResult> {
    const tagsParam = options.tags && options.tags.length > 0 ? options.tags.join(';') : undefined
    return this.callMethod(
      'problemset.problems',
      {
        tags: tagsParam,
        problemsetName: options.problemsetName
      },
      validateProblemsetProblemsResult
    )
  }

  async getUserInfo(handle: string): Promise<CfUserInfo> {
    const trimmed = handle.trim()
    if (trimmed.length === 0) {
      throw new CfApiError('api-failed', 'Enter a Codeforces handle.')
    }
    const users = await this.callMethod('user.info', { handles: trimmed }, validateUserInfoResult)
    return users[0]
  }

  async getUserStatus(
    handle: string,
    options: { from?: number; count?: number } = {}
  ): Promise<CfSubmission[]> {
    const trimmed = handle.trim()
    if (trimmed.length === 0) {
      throw new CfApiError('api-failed', 'Enter a Codeforces handle.')
    }
    return this.callMethod(
      'user.status',
      {
        handle: trimmed,
        from: options.from,
        count: options.count
      },
      validateUserStatusResult
    )
  }

  async getUserRating(handle: string): Promise<CfRatingChange[]> {
    const trimmed = handle.trim()
    if (trimmed.length === 0) {
      throw new CfApiError('api-failed', 'Enter a Codeforces handle.')
    }
    return this.callMethod('user.rating', { handle: trimmed }, validateUserRatingResult)
  }
}
