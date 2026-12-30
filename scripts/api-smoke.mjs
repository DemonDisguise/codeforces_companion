/* eslint-disable @typescript-eslint/explicit-function-return-type */
// Standalone one-shot Codeforces API smoke check for manual verification:
//   node scripts/api-smoke.mjs [handle]
const BASE_URL = 'https://codeforces.com/api'
const USER_AGENT = 'CodeforcesCompanion/0.1.0 (manual-smoke; +https://codeforces.com/apiHelp)'
const SPACING_MS = 2500

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function fetchCf(method, params = {}) {
  const url = new URL(`${BASE_URL}/${method}`)
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) url.searchParams.set(key, String(value))
  }
  const response = await fetch(url.toString(), {
    method: 'GET',
    headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
    signal: AbortSignal.timeout(20_000)
  })
  if (!response.ok) {
    throw new Error(`${method}: HTTP ${response.status} ${response.statusText}`)
  }
  const payload = await response.json()
  if (payload?.status !== 'OK' || !('result' in payload)) {
    throw new Error(
      `${method}: unexpected response status=${payload?.status} comment=${payload?.comment ?? ''}`
    )
  }
  return payload.result
}

const handle = process.argv[2]?.trim() || null

try {
  const problemset = await fetchCf('problemset.problems')
  if (!Array.isArray(problemset?.problems)) {
    throw new Error('problemset.problems: result.problems must be an array')
  }
  const output = {
    problemsetProblems: {
      count: problemset.problems.length,
      sample: problemset.problems[0]
        ? {
            contestId: problemset.problems[0].contestId,
            index: problemset.problems[0].index,
            name: problemset.problems[0].name,
            rating: problemset.problems[0].rating ?? null,
            tags: problemset.problems[0].tags
          }
        : null
    }
  }

  if (handle) {
    await sleep(SPACING_MS)
    const users = await fetchCf('user.info', { handles: handle })
    const user = Array.isArray(users) ? users[0] : null
    output.userInfo = user
      ? {
          handle: user.handle,
          rating: user.rating ?? null,
          maxRating: user.maxRating ?? null,
          rank: user.rank ?? null,
          maxRank: user.maxRank ?? null
        }
      : null

    await sleep(SPACING_MS)
    const status = await fetchCf('user.status', { handle, from: 1, count: 5 })
    output.userStatus = {
      fetched: Array.isArray(status) ? status.length : 0,
      sample: Array.isArray(status)
        ? status.slice(0, 2).map((s) => ({
            id: s.id,
            contestId: s.problem?.contestId ?? null,
            index: s.problem?.index ?? null,
            verdict: s.verdict ?? null,
            creationTimeSeconds: s.creationTimeSeconds,
            programmingLanguage: s.programmingLanguage ?? null,
            passedTestCount: s.passedTestCount ?? null,
            timeConsumedMillis: s.timeConsumedMillis ?? null,
            memoryConsumedBytes: s.memoryConsumedBytes ?? null
          }))
        : []
    }

    await sleep(SPACING_MS)
    const rating = await fetchCf('user.rating', { handle })
    output.userRating = {
      count: Array.isArray(rating) ? rating.length : 0,
      last: Array.isArray(rating) && rating.length > 0 ? rating[rating.length - 1] : null
    }
  } else {
    output.note =
      'Pass a handle (node scripts/api-smoke.mjs <handle>) to also verify user.info, user.status, and user.rating.'
  }

  console.log(JSON.stringify(output, null, 2))
} catch (err) {
  console.error('Codeforces API smoke check failed:', err instanceof Error ? err.message : err)
  process.exit(1)
}
