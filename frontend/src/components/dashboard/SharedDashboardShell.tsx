import { useContext, useState, type ReactNode } from 'react'
import { DashboardWorkspaceContext } from './DashboardWorkspaceContext'
import './SharedDashboardShell.css'
import { formatDisplayName } from '../../utils/formatDisplayName'

export type DashboardNavIcon =
  | 'home'
  | 'grid'
  | 'book-open'
  | 'file-text'
  | 'clipboard-check'
  | 'monitor-check'
  | 'chart-column'
  | 'calendar-days'
  | 'bell'
  | 'message-circle'
  | 'user-round'
  | 'users-round'
  | 'graduation-cap'
  | 'settings'
  | 'building'
  | 'layers'
  | 'credit-card'
  | 'user-check'
  | 'list-checks'
  | 'life-buoy'
  | 'shield-check'
export type DashboardNavItem = { id: string; label: string; icon: DashboardNavIcon; group?: string }


type SharedDashboardShellProps = {
  roleLabel: string
  navItems: DashboardNavItem[]
  activeItem: string
  onNavigate: (itemId: string) => void
  initials: string
  userName: string
  children: ReactNode
  onSignOut: () => void
  showProfile?: boolean
  showRoleLabel?: boolean
}

const navigationIconPaths: Record<DashboardNavIcon, string> = {
  home: 'm3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z',
  grid: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  'book-open': 'M12 7v14 M3 5.5A2.5 2.5 0 0 1 5.5 3H12v18H5.5A2.5 2.5 0 0 0 3 23z M21 5.5A2.5 2.5 0 0 0 18.5 3H12',
  'file-text': 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z M14 2v6h6 M8 13h8 M8 17h8',
  'clipboard-check': 'M9 4h6a2 2 0 0 1 2 2v1h3v14H4V7h3V6a2 2 0 0 1 2-2z M9 4v3h6V4 M8 14l2.5 2.5L16 11',
  'monitor-check': 'M3 4h18v13H3z M8 21h8 M12 17v4 M8 10.5l2.5 2.5 5-5',
  'chart-column': 'M3 3v18h18 M8 17v-6 M13 17V5 M18 17v-9',
  'calendar-days': 'M8 2v4 M16 2v4 M3 9h18 M5 4h14a2 2 0 0 1 2 2v14H3V6a2 2 0 0 1 2-2z M8 13h.01 M12 13h.01 M16 13h.01 M8 17h.01 M12 17h.01',
  bell: 'M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9 M10 21h4',
  'message-circle': 'M21 11.5a8.4 8.4 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.4 8.4 0 0 1-3.8-.9L3 21l1.9-5.7a8.4 8.4 0 0 1-.9-3.8A8.5 8.5 0 0 1 8.7 3.9a8.4 8.4 0 0 1 3.8-.9h.5a8.5 8.5 0 0 1 8 8z',
  'user-round': 'M20 21a8 8 0 0 0-16 0 M12 13a5 5 0 1 0 0-10 5 5 0 0 0 0 10z',
  'users-round': 'M16 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2 M10 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z M20 21v-2a4 4 0 0 0-3-3.87 M16 3.13a4 4 0 0 1 0 7.75',
  'graduation-cap': 'm2 10 10-5 10 5-10 5z M6 12v5c3.5 3 8.5 3 12 0v-5 M22 10v6',
  settings: 'M4 21v-7 M4 10V3 M12 21v-9 M12 8V3 M20 21v-5 M20 12V3 M2 14h4 M10 8h4 M18 16h4',
  building: 'M3 21h18 M5 21V5l7-3 7 3v16 M9 8h.01 M15 8h.01 M9 12h.01 M15 12h.01 M9 16h.01 M15 16h.01',
  layers: 'm12 2 9 5-9 5-9-5z M3 12l9 5 9-5 M3 17l9 5 9-5',
  'credit-card': 'M2 5h20v14H2z M2 10h20 M6 15h4',
  'user-check': 'M16 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2 M10 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z M16 11l2 2 4-4',
  'list-checks': 'M10 6h11 M10 12h11 M10 18h11 M3 6l1 1 2-2 M3 12l1 1 2-2 M3 18l1 1 2-2',
  'life-buoy': 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8z M4.93 4.93l4.24 4.24 M14.83 14.83l4.24 4.24 M19.07 4.93l-4.24 4.24 M9.17 14.83l-4.24 4.24',
  'shield-check': 'M12 22s8-4 8-11V5l-8-3-8 3v6c0 7 8 11 8 11z M9 12l2 2 4-4',
}

const DashboardNavigationIcon = ({ icon }: { icon: DashboardNavIcon }) => (
  <svg
    className="ktg-dashboard-nav-icon"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    focusable="false"
  >
    <path d={navigationIconPaths[icon]} />
  </svg>
)

const SharedDashboardShell = ({
  roleLabel, navItems, activeItem, onNavigate, initials, userName, children, onSignOut, showProfile = true, showRoleLabel = true,
}: SharedDashboardShellProps) => {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)
  const workspaceSwitcher = useContext(DashboardWorkspaceContext)
  const displayUserName = formatDisplayName(userName)
  const handleNavigate = (itemId: string) => {
    onNavigate(itemId)
    setMobileMenuOpen(false)
  }

  return (
    <main className="ktg-dashboard-page">
      <div className="ktg-dashboard-shell">
        <header className="ktg-dashboard-topbar">
          <button className="ktg-dashboard-brand" type="button" onClick={() => handleNavigate(navItems[0]?.id ?? 'overview')} aria-label="Kids Tech Global dashboard home">
            <span className="ktg-dashboard-brand-logo" aria-hidden="true">
              <svg viewBox="0 0 170 56" fill="none" xmlns="http://www.w3.org/2000/svg">
                <text x="0" y="27" fontFamily="'Plus Jakarta Sans', sans-serif" fontWeight="800" fontSize="22" letterSpacing="0.5">
                  <tspan fill="#EF4444">K</tspan><tspan fill="#FACC15">I</tspan><tspan fill="#22C55E">D</tspan><tspan fill="#38BDF8">S</tspan><tspan fill="#334155" dx="4">TECH</tspan>
                </text>
                <text x="16" y="48" fontFamily="'Plus Jakarta Sans', sans-serif" fontWeight="800" fontSize="21" letterSpacing="1.2" fill="#17324F">GLOBAL</text>
              </svg>
            </span>
            {showRoleLabel && <span className="ktg-dashboard-brand-copy"><small>{roleLabel}</small></span>}
          </button>

          <div className="ktg-dashboard-nav-dock-wrap">
            <nav className="ktg-dashboard-nav-dock" aria-label={`${roleLabel} navigation`}>
              {navItems.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={`ktg-dashboard-dock-button${activeItem === item.id ? ' is-active' : ''}`}
                  data-tooltip={item.label}
                  aria-label={item.label}
                  aria-current={activeItem === item.id ? 'page' : undefined}
                  title={item.label}
                  onClick={() => handleNavigate(item.id)}
                >
                  <span aria-hidden="true"><DashboardNavigationIcon icon={item.icon} /></span>
                </button>
              ))}
            </nav>
          </div>

          <div className="ktg-dashboard-topbar-actions">
            {workspaceSwitcher && <div className="ktg-dashboard-workspace-switcher">{workspaceSwitcher}</div>}
            <span className="ktg-dashboard-user-name">{displayUserName}</span>
            {showProfile && (
              <button className="ktg-dashboard-topbar-avatar" type="button" onClick={() => handleNavigate('profile')} aria-label="Open profile">
                {initials}
              </button>
            )}
            <button className="ktg-dashboard-signout" type="button" onClick={onSignOut} title="Sign out">
              <span aria-hidden="true">↪</span><span>Sign out</span>
            </button>
            <button
              className="ktg-dashboard-mobile-menu-toggle"
              type="button"
              aria-label={mobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
              aria-expanded={mobileMenuOpen}
              aria-controls="ktg-dashboard-mobile-nav"
              onClick={() => setMobileMenuOpen((open) => !open)}
            >
              {mobileMenuOpen ? (
                <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
                  <path d="M6 6l12 12M18 6L6 18" />
                </svg>
              ) : (
                <span aria-hidden="true">☰</span>
              )}
            </button>
          </div>
        </header>

        <nav id="ktg-dashboard-mobile-nav" className={`ktg-dashboard-mobile-nav${mobileMenuOpen ? ' is-open' : ''}`} aria-label={`${roleLabel} mobile navigation`} hidden={!mobileMenuOpen}>
          {navItems.map((item) => (
            <button
              key={item.id}
              type="button"
              className={activeItem === item.id ? 'is-active' : ''}
              aria-current={activeItem === item.id ? 'page' : undefined}
              onClick={() => handleNavigate(item.id)}
            >
              <span aria-hidden="true"><DashboardNavigationIcon icon={item.icon} /></span><span>{item.label}</span>
            </button>
          ))}
        </nav>

        <section className="ktg-dashboard-content">{children}</section>
        <footer className="ktg-dashboard-footer">
          <span>© {new Date().getFullYear()} Kids Tech Global</span>
          {showRoleLabel && <span>{roleLabel}</span>}
        </footer>
      </div>
    </main>
  )
}

export default SharedDashboardShell
