import type { ReactNode } from 'react'
import './SharedDashboardShell.css'

export type DashboardNavItem = {
  id: string
  label: string
  icon: string
}

type SharedDashboardShellProps = {
  roleLabel: string
  navItems: DashboardNavItem[]
  activeItem: string
  onNavigate: (itemId: string) => void
  initials: string
  userName: string
  children: ReactNode
  onSignOut: () => void
}

const SharedDashboardShell = ({
  roleLabel,
  navItems,
  activeItem,
  onNavigate,
  initials,
  userName,
  children,
  onSignOut,
}: SharedDashboardShellProps) => (
  <main className="ktg-dashboard-page">
    <div className="ktg-dashboard-shell">
      <header className="ktg-dashboard-topbar">
        <button
          className="ktg-dashboard-brand"
          type="button"
          onClick={() => onNavigate(navItems[0]?.id ?? 'overview')}
          aria-label="Kids Tech Global dashboard home"
        >
          <img src="/images/kidstech-logo.png" alt="Kids Tech Global" />
          <span className="ktg-dashboard-brand-copy">
            <strong>Kids Tech Global</strong>
            <small>{roleLabel}</small>
          </span>
        </button>

        <nav className="ktg-dashboard-dock" aria-label={`${roleLabel} navigation`}>
          {navItems.map((item) => (
            <button
              key={item.id}
              type="button"
              className={activeItem === item.id ? 'is-active' : ''}
              onClick={() => onNavigate(item.id)}
              aria-label={item.label}
              aria-current={activeItem === item.id ? 'page' : undefined}
              title={item.label}
            >
              <span aria-hidden="true">{item.icon}</span>
            </button>
          ))}
        </nav>

        <div className="ktg-dashboard-actions">
          <button
            className="ktg-dashboard-avatar"
            type="button"
            onClick={() => onNavigate('profile')}
            aria-label="Open profile"
          >
            {initials}
          </button>
          <button className="ktg-dashboard-signout" type="button" onClick={onSignOut}>
            Sign out
          </button>
        </div>
      </header>

      <nav className="ktg-dashboard-mobile-nav" aria-label={`Mobile ${roleLabel} navigation`}>
        {navItems.map((item) => (
          <button
            key={item.id}
            type="button"
            className={activeItem === item.id ? 'is-active' : ''}
            onClick={() => onNavigate(item.id)}
            aria-current={activeItem === item.id ? 'page' : undefined}
          >
            <span aria-hidden="true">{item.icon}</span>
            <span>{item.label}</span>
          </button>
        ))}
      </nav>

      <div className="ktg-dashboard-content">{children}</div>

      <footer className="ktg-dashboard-footer">
        <span>© {new Date().getFullYear()} Kids Tech Global</span>
        <span>{userName}</span>
        <button type="button" onClick={onSignOut}>Sign out</button>
      </footer>
    </div>
  </main>
)

export default SharedDashboardShell
