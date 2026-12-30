import type { MoveTargetStatus } from '../core'
import type { ProblemStatus, SyncSuggestionItem } from '../shared/ipc'
import type { ProblemRecord, ProblemsRepository } from './repositories/problemsRepo'
import type { SubmissionStats, SubmissionsRepository } from './repositories/submissionsRepo'

function getDisplayId(problem: ProblemRecord): string {
  return problem.contestId !== null && problem.idx !== null
    ? `${problem.contestId}${problem.idx}`
    : problem.key
}

function getProblemSubmissionKey(problem: ProblemRecord): string | null {
  if (problem.contestId === null || problem.idx === null) {
    return null
  }
  return `${problem.contestId}:${problem.idx.trim().toUpperCase()}`
}

export function computeSyncSuggestions(
  problems: readonly ProblemRecord[],
  statsByKey: ReadonlyMap<string, SubmissionStats>,
  ignoredByKey: ReadonlyMap<string, number>
): SyncSuggestionItem[] {
  const suggestions: SyncSuggestionItem[] = []

  for (const problem of problems) {
    const key = getProblemSubmissionKey(problem)
    if (!key) continue

    const stats = statsByKey.get(key)
    const displayId = getDisplayId(problem)
    const currentStatus: ProblemStatus = problem.status

    // Rule (c): local Solved with no OK submission -> informational note only.
    if (currentStatus === 'solved' && (!stats || !stats.solvedOnCf)) {
      const latestSubId = stats?.lastSubmissionId ?? 0
      const ignoredAt = ignoredByKey.get(key)
      if (ignoredAt !== undefined && latestSubId <= ignoredAt) {
        continue
      }
      suggestions.push({
        suggestionId: `sync:note:${problem.id}`,
        problemId: problem.id,
        problemKey: key,
        displayId,
        problemName: problem.name,
        kind: 'solved_no_ok_note',
        currentStatus,
        suggestedStatus: null,
        relPath: problem.relPath,
        attempts: stats?.attempts ?? 0,
        lastVerdict: stats?.lastVerdict ?? null,
        firstAcceptedAt: null,
        latestSubmissionId: latestSubId,
        message: 'Marked Solved locally, but no Accepted (OK) submission was found on Codeforces.'
      })
      continue
    }

    if (!stats || stats.attempts === 0) {
      continue
    }

    const ignoredAt = ignoredByKey.get(key)
    if (ignoredAt !== undefined && stats.lastSubmissionId <= ignoredAt) {
      continue
    }

    // Rule (a): local Unreviewed/Todo/Later/Attempted with an OK submission -> suggest Solved.
    if (
      (currentStatus === 'unreviewed' ||
        currentStatus === 'todo' ||
        currentStatus === 'later' ||
        currentStatus === 'attempted') &&
      stats.solvedOnCf
    ) {
      const targetStatus: MoveTargetStatus = 'solved'
      suggestions.push({
        suggestionId: `sync:solved:${problem.id}`,
        problemId: problem.id,
        problemKey: key,
        displayId,
        problemName: problem.name,
        kind: 'suggest_solved',
        currentStatus,
        suggestedStatus: targetStatus,
        relPath: problem.relPath,
        attempts: stats.attempts,
        lastVerdict: stats.lastVerdict,
        firstAcceptedAt: stats.firstAcceptedAt,
        latestSubmissionId: stats.lastSubmissionId,
        message: `Accepted on Codeforces (${stats.attempts} ${stats.attempts === 1 ? 'submission' : 'submissions'}). Mark Solved?`
      })
      continue
    }

    // Rule (b): local Unreviewed/Todo with only non-OK submissions -> suggest Attempted.
    if ((currentStatus === 'unreviewed' || currentStatus === 'todo') && !stats.solvedOnCf) {
      const targetStatus: MoveTargetStatus = 'attempted'
      suggestions.push({
        suggestionId: `sync:attempted:${problem.id}`,
        problemId: problem.id,
        problemKey: key,
        displayId,
        problemName: problem.name,
        kind: 'suggest_attempted',
        currentStatus,
        suggestedStatus: targetStatus,
        relPath: problem.relPath,
        attempts: stats.attempts,
        lastVerdict: stats.lastVerdict,
        firstAcceptedAt: null,
        latestSubmissionId: stats.lastSubmissionId,
        message: `${stats.attempts} non-OK ${stats.attempts === 1 ? 'submission' : 'submissions'} on Codeforces (last: ${stats.lastVerdict ?? 'unknown'}). Mark Attempted?`
      })
    }
  }

  return suggestions
}

export function getWorkspaceSyncSuggestions(
  problemsRepo: ProblemsRepository,
  submissionsRepo: SubmissionsRepository
): SyncSuggestionItem[] {
  const problems = problemsRepo.list()
  const statsByKey = submissionsRepo.getStatsByProblemKey()
  const ignoredByKey = submissionsRepo.getIgnoredSubmissionMap()
  return computeSyncSuggestions(problems, statsByKey, ignoredByKey)
}
