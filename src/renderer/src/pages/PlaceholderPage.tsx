import type { RouteId } from '../components/Sidebar'

interface EmptyStateCopy {
  title: string
  subtitle: string
  heading: string
  body: string
  note: string
}

const PLACEHOLDER_COPY: Record<Exclude<RouteId, 'settings'>, EmptyStateCopy> = {
  dashboard: {
    title: 'Dashboard',
    subtitle: 'Daily overview and session resume',
    heading: 'No workspace connected yet',
    body: 'Connect your Codeforces folder during onboarding to see today’s stats, unfinished sessions, and problems to pick up.',
    note: 'Workspace scanning and session resume arrive in later slices.'
  },
  practice: {
    title: 'Practice',
    subtitle: 'Focused problem queue and timer',
    heading: 'No active practice session',
    body: 'Build a queue from your todo or attempted problems once your workspace is connected and the library is loaded.',
    note: 'Session queue, timer, and overlay arrive in milestone M4.'
  },
  problems: {
    title: 'Problems',
    subtitle: 'Tracked problems across rating folders',
    heading: 'No problems imported yet',
    body: 'Your scanned Codeforces problems, status filters, and rating tags will appear here after your first workspace import.',
    note: 'Problem library and filters arrive in milestone M2.'
  },
  review: {
    title: 'Review',
    subtitle: 'Folder reconciliation and API suggestions',
    heading: 'Nothing to review',
    body: 'Problems moved outside the app, items marked Later, and accepted submissions from Codeforces will show up here for confirmation.',
    note: 'Reconciliation and sync suggestions arrive in milestones M2 and M3.'
  },
  analytics: {
    title: 'Analytics',
    subtitle: 'Solved counts and time by rating',
    heading: 'No practice history yet',
    body: 'Minimal rating breakdowns and weekly solve counts will appear here once you complete practice sessions.',
    note: 'Analytics arrive in milestone M5.'
  },
  reports: {
    title: 'Reports',
    subtitle: 'Daily Markdown summaries and reflections',
    heading: 'No daily reports generated',
    body: 'Each day you practice will produce a local Markdown report with your solved problems, active time, and personal notes.',
    note: 'Daily report generation arrives in milestone M5.'
  }
}

interface PlaceholderPageProps {
  route: Exclude<RouteId, 'settings'>
}

export function PlaceholderPage({ route }: PlaceholderPageProps): React.JSX.Element {
  const copy = PLACEHOLDER_COPY[route]

  return (
    <section className="page-container" aria-labelledby="page-title">
      <header className="page-header">
        <h1 id="page-title" className="page-title">
          {copy.title}
        </h1>
        <p className="page-subtitle">{copy.subtitle}</p>
      </header>

      <div className="empty-panel">
        <h2 className="empty-panel-title">{copy.heading}</h2>
        <p className="empty-panel-body">{copy.body}</p>
        <p className="empty-panel-note">{copy.note}</p>
      </div>
    </section>
  )
}
