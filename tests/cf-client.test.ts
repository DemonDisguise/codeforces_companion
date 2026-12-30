import { describe, expect, it, vi } from 'vitest'
import { CfApiClient, CfApiError } from '../src/api'
import { initializeDatabase } from '../src/database'
import { CATALOGUE_CACHE_MAX_AGE_MS } from '../src/database/repositories/catalogueRepo'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  })
}

describe('CfApiClient (mocked fetch)', () => {
  it('enforces >= 2500 ms spacing, single in-flight request, and descriptive User-Agent', async () => {
    let fakeNow = 10_000
    let inFlight = 0
    let maxInFlight = 0
    const callTimes: number[] = []
    const sleepCalls: number[] = []
    const userAgents: string[] = []

    const fetchFn = vi.fn(async (_url: string, init?: RequestInit) => {
      inFlight += 1
      maxInFlight = Math.max(maxInFlight, inFlight)
      callTimes.push(fakeNow)
      const headers = new Headers(init?.headers)
      userAgents.push(headers.get('User-Agent') ?? '')
      fakeNow += 100
      inFlight -= 1
      return jsonResponse({
        status: 'OK',
        result: { problems: [], problemStatistics: [] }
      })
    })

    const sleepFn = vi.fn(async (ms: number) => {
      sleepCalls.push(ms)
      fakeNow += ms
    })

    const client = new CfApiClient({
      fetchFn,
      sleepFn,
      nowFn: () => fakeNow
    })

    await Promise.all([client.getProblemsetProblems(), client.getProblemsetProblems()])

    expect(fetchFn).toHaveBeenCalledTimes(2)
    expect(maxInFlight).toBe(1)
    expect(sleepCalls).toEqual([2500])
    expect(callTimes[1] - callTimes[0]).toBeGreaterThanOrEqual(2500)
    expect(userAgents[0]).toContain('CodeforcesCompanion/')
  })

  it('aborts and maps timeouts to CfApiError("timeout")', async () => {
    const fetchFn = vi.fn((_url: string, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const abortErr = new Error('The operation was aborted')
          abortErr.name = 'AbortError'
          reject(abortErr)
        })
      })
    })

    const client = new CfApiClient({
      timeoutMs: 25,
      fetchFn
    })

    await expect(client.getProblemsetProblems()).rejects.toMatchObject({
      name: 'CfApiError',
      code: 'timeout'
    })
  })

  it('maps non-rate-limit FAILED responses to api-failed without retrying', async () => {
    const fetchFn = vi.fn(async () =>
      jsonResponse({ status: 'FAILED', comment: 'handle: User with handle xyz not found' })
    )
    const sleepFn = vi.fn(async () => undefined)

    const client = new CfApiClient({ fetchFn, sleepFn })

    await expect(client.getProblemsetProblems()).rejects.toMatchObject({
      name: 'CfApiError',
      code: 'api-failed',
      comment: 'handle: User with handle xyz not found'
    })
    expect(fetchFn).toHaveBeenCalledTimes(1)
    expect(sleepFn).not.toHaveBeenCalled()
  })

  it('retries once after waiting on rate-limit ("Call limit exceeded") and succeeds', async () => {
    let fakeNow = 0
    const sleepCalls: number[] = []
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ status: 'FAILED', comment: 'Call limit exceeded' }))
      .mockResolvedValueOnce(
        jsonResponse({
          status: 'OK',
          result: {
            problems: [
              { contestId: 4, index: 'A', name: 'Watermelon', rating: 800, tags: ['math'] }
            ],
            problemStatistics: []
          }
        })
      )

    const sleepFn = vi.fn(async (ms: number) => {
      sleepCalls.push(ms)
      fakeNow += ms
    })

    const client = new CfApiClient({
      fetchFn,
      sleepFn,
      nowFn: () => fakeNow
    })

    const result = await client.getProblemsetProblems()
    expect(fetchFn).toHaveBeenCalledTimes(2)
    expect(sleepCalls).toEqual([2500])
    expect(result.problems).toHaveLength(1)
    expect(result.problems[0].name).toBe('Watermelon')
  })

  it('stops after one retry if rate-limit persists', async () => {
    const fetchFn = vi.fn(async () =>
      jsonResponse({ status: 'FAILED', comment: 'Call limit exceeded' })
    )
    const sleepFn = vi.fn(async () => undefined)

    const client = new CfApiClient({ fetchFn, sleepFn })

    await expect(client.getProblemsetProblems()).rejects.toMatchObject({
      name: 'CfApiError',
      code: 'rate-limited'
    })
    expect(fetchFn).toHaveBeenCalledTimes(2)
  })

  it('rejects invalid JSON and schema mismatches cleanly', async () => {
    const badJsonFetch = vi.fn(async () => new Response('{not valid json', { status: 200 }))
    const clientBadJson = new CfApiClient({ fetchFn: badJsonFetch })
    await expect(clientBadJson.getProblemsetProblems()).rejects.toMatchObject({
      code: 'invalid-json'
    })

    const badSchemaFetch = vi.fn(async () =>
      jsonResponse({
        status: 'OK',
        result: {
          problems: [{ contestId: 'not-a-number', index: 'A', name: 'Bad', tags: [] }]
        }
      })
    )
    const clientBadSchema = new CfApiClient({
      fetchFn: badSchemaFetch,
      sleepFn: async () => undefined
    })
    await expect(clientBadSchema.getProblemsetProblems()).rejects.toBeInstanceOf(CfApiError)
    await expect(clientBadSchema.getProblemsetProblems()).rejects.toMatchObject({
      code: 'schema-mismatch'
    })
  })
})

describe('CatalogueRepository & local problem enrichment', () => {
  it('rolls back catalogue replacement on error and preserves the old catalogue', async () => {
    const ctx = await initializeDatabase(':memory:')
    try {
      ctx.catalogue.replaceCatalogue(
        [{ contestId: 4, index: 'A', name: 'Watermelon', rating: 800, tags: ['math'] }],
        '2026-12-13T10:00:00.000Z'
      )
      expect(ctx.catalogue.count()).toBe(1)
      expect(ctx.catalogue.getMeta()).toEqual({
        fetchedAt: '2026-12-13T10:00:00.000Z',
        count: 1
      })

      expect(() =>
        ctx.catalogue.replaceCatalogue(
          [
            { contestId: 1, index: 'A', name: 'Theatre Square', rating: 1000, tags: ['math'] },
            // Force a SQLite NOT NULL constraint failure mid-transaction
            { contestId: 2, index: 'A', name: null as unknown as string, rating: 800, tags: [] }
          ],
          '2026-12-13T12:00:00.000Z'
        )
      ).toThrow()

      expect(ctx.catalogue.count()).toBe(1)
      expect(ctx.catalogue.findByContestAndIndex(4, 'A')?.name).toBe('Watermelon')
      expect(ctx.catalogue.getMeta()).toEqual({
        fetchedAt: '2026-12-13T10:00:00.000Z',
        count: 1
      })
    } finally {
      ctx.close()
    }
  })

  it('skips refetch when cache is under 24h old unless force=true', async () => {
    const ctx = await initializeDatabase(':memory:')
    try {
      let nowMs = Date.parse('2026-12-13T10:00:00.000Z')
      const fetchFn = vi.fn(async () =>
        jsonResponse({
          status: 'OK',
          result: {
            problems: [
              { contestId: 4, index: 'A', name: 'Watermelon', rating: 800, tags: ['brute force'] }
            ],
            problemStatistics: []
          }
        })
      )
      const client = new CfApiClient({ fetchFn, nowFn: () => nowMs })

      const first = await ctx.catalogue.syncFromClient(client, { nowFn: () => nowMs })
      expect(first.synced).toBe(true)
      expect(first.skippedFresh).toBe(false)
      expect(fetchFn).toHaveBeenCalledTimes(1)

      // 12 hours later: skipped without force
      nowMs += 12 * 60 * 60 * 1000
      const second = await ctx.catalogue.syncFromClient(client, { nowFn: () => nowMs })
      expect(second.synced).toBe(false)
      expect(second.skippedFresh).toBe(true)
      expect(fetchFn).toHaveBeenCalledTimes(1)

      // Forced sync bypasses 24h cache
      const forced = await ctx.catalogue.syncFromClient(client, {
        force: true,
        nowFn: () => nowMs
      })
      expect(forced.synced).toBe(true)
      expect(forced.skippedFresh).toBe(false)
      expect(fetchFn).toHaveBeenCalledTimes(2)

      // 24h later: automatic sync runs again
      nowMs += CATALOGUE_CACHE_MAX_AGE_MS
      const expired = await ctx.catalogue.syncFromClient(client, { nowFn: () => nowMs })
      expect(expired.synced).toBe(true)
      expect(fetchFn).toHaveBeenCalledTimes(3)
    } finally {
      ctx.close()
    }
  })

  it('enriches local problems by contest+index without overwriting user data', async () => {
    const ctx = await initializeDatabase(':memory:')
    try {
      const inserted = ctx.problems.upsertByKey({
        key: '4:A',
        contestId: 4,
        idx: 'A',
        groupRating: 900,
        status: 'solved',
        relPath: 'r_900/4A.py',
        notes: 'keep my note'
      })
      ctx.statusHistory.append({
        problemId: inserted.id,
        fromStatus: null,
        toStatus: 'solved',
        reason: 'import'
      })

      ctx.catalogue.replaceCatalogue(
        [
          {
            contestId: 4,
            index: 'A',
            name: 'Watermelon',
            rating: 800,
            tags: ['brute force', 'math']
          }
        ],
        '2026-12-13T10:00:00.000Z'
      )

      const library = ctx.problems.getLibrary()
      expect(library.problems).toHaveLength(1)
      expect(library.problems[0].name).toBe('Watermelon')
      expect(library.problems[0].catalogueRating).toBe(800)
      expect(library.problems[0].groupRating).toBe(900)
      expect(library.problems[0].status).toBe('solved')
      expect(library.problems[0].relPath).toBe('r_900/4A.py')
      expect(library.problems[0].tags).toEqual(['brute force', 'math'])

      // Verify raw problems row & history were never touched
      const rawRow = ctx.db
        .prepare('SELECT name, catalogue_rating, notes, status FROM problems WHERE id = ?;')
        .get(inserted.id) as {
        name: string | null
        catalogue_rating: number | null
        notes: string | null
        status: string
      }
      expect(rawRow).toEqual({
        name: null,
        catalogue_rating: null,
        notes: 'keep my note',
        status: 'solved'
      })
      expect(ctx.statusHistory.listByProblem(inserted.id)).toHaveLength(1)
    } finally {
      ctx.close()
    }
  })
})
