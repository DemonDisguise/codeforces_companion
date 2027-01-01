import type { WorkspaceStatus } from '../../../shared/ipc'
import logoUrl from '../assets/logo.svg'

export type RouteId =
  'dashboard' | 'practice' | 'problems' | 'review' | 'analytics' | 'reports' | 'help' | 'settings'

interface NavItem {
  id: RouteId
  label: string
}

const PRIMARY_NAV_ITEMS: readonly NavItem[] = [
  { id: 'dashboard', label: 'Dashboard' },
  { id: 'practice', label: 'Practice' },
  { id: 'problems', label: 'Problems' },
  { id: 'review', label: 'Review' },
  { id: 'analytics', label: 'Analytics' },
  { id: 'reports', label: 'Reports' }
]

interface SidebarProps {
  activeRoute: RouteId
  onSelectRoute: (route: RouteId) => void
  workspaceStatus: WorkspaceStatus
  cfHandle?: string | null
  reviewCount?: number
  practicePaused?: boolean
}

function getWorkspaceLabel(status: WorkspaceStatus): string {
  if (status.state === 'ready') {
    const parts = status.path.split(/[\\/]/).filter(Boolean)
    const folderName = parts[parts.length - 1] ?? status.path
    return `Workspace: ${folderName}`
  }
  if (status.state === 'missing') {
    return 'Workspace disconnected'
  }
  return 'Workspace not linked'
}

export function Sidebar({
  activeRoute,
  onSelectRoute,
  workspaceStatus,
  cfHandle = null,
  reviewCount = 0,
  practicePaused = false
}: SidebarProps): React.JSX.Element {
  return (
    <aside className="sidebar" aria-label="Primary navigation">
      <div className="sidebar-brand">
        <img
          src={logoUrl}
          alt="Codeforces Companion"
          width={32}
          height={32}
          className="sidebar-brand-logo"
          draggable={false}
        />
        <div className="sidebar-brand-text">
          <span className="sidebar-brand-label">Codeforces</span>
          <span className="sidebar-brand-title">Companion</span>
        </div>
      </div>

      {PRIMARY_NAV_ITEMS.map((item) => {
        const isActive = activeRoute === item.id
        const showBadge = item.id === 'review' && reviewCount > 0
        const showPaused = item.id === 'practice' && practicePaused
        return (
          <button
            key={item.id}
            type="button"
            className={`nav-item${isActive ? ' nav-item--active' : ''}`}
            aria-current={isActive ? 'page' : undefined}
            onClick={() => onSelectRoute(item.id)}
          >
            <span>{item.label}</span>
            {showPaused ? (
              <span
                className="nav-paused-indicator"
                title="Practice session paused"
                aria-label="Practice session paused"
              >
                Paused
              </span>
            ) : null}
            {showBadge ? (
              <span className="nav-badge" aria-label={`${reviewCount} items to review`}>
                {reviewCount}
              </span>
            ) : null}
          </button>
        )
      })}

      <div className="sidebar-spacer" />

      <button
        type="button"
        className={`nav-item${activeRoute === 'help' ? ' nav-item--active' : ''}`}
        aria-current={activeRoute === 'help' ? 'page' : undefined}
        onClick={() => onSelectRoute('help')}
      >
        Help
      </button>

      <button
        type="button"
        className={`nav-item${activeRoute === 'settings' ? ' nav-item--active' : ''}`}
        aria-current={activeRoute === 'settings' ? 'page' : undefined}
        onClick={() => onSelectRoute('settings')}
      >
        Settings
      </button>

      <div className="sidebar-status" aria-label="Connection status">
        <div>{getWorkspaceLabel(workspaceStatus)}</div>
        <div>{cfHandle ? `API: ${cfHandle}` : 'API not linked'}</div>
      </div>
    </aside>
  )
}
