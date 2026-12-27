import { useState, type ReactNode } from 'react'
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
  showProfile?: boolean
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
  showProfile = true,
}: SharedDashboardShellProps) => {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)

  const handleNavigate = (itemId: string) => {
    onNavigate(itemId)
    setMobileMenuOpen(false)
  }

  return (
  <main className="ktg-dashboard-page">
    <div className="ktg-dashboard-shell">
      <header className="ktg-dashboard-topbar">
        <button
          className="ktg-dashboard-brand"
          type="button"
          onClick={() => handleNavigate(navItems[0]?.id ?? 'overview')}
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
              onClick={() => handleNavigate(item.id)}
              aria-label={item.label}
              aria-current={activeItem === item.id ? 'page' : undefined}
              title={item.label}
            >
              <span className="ktg-dashboard-dock-icon" aria-hidden="true">{item.icon}</span>
              <span className="ktg-dashboard-dock-label">{item.label}</span>
            </button>
          ))}
        </nav>

        <div className="ktg-dashboard-actions">
          {showProfile && (          <button
            className="ktg-dashboard-avatar"
            type="button"
            onClick={() => handleNavigate('profile')}
            aria-label="Open profile"
          >
            {initials}
          </button>
          )}
          <button className="ktg-dashboard-signout" type="button" onClick={onSignOut}>
            Sign out
          </button>
        </div>
      </header>

      <button
        className="ktg-dashboard-mobile-menu-toggle"
        type="button"
        aria-label={mobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
        aria-expanded={mobileMenuOpen}
        aria-controls="ktg-dashboard-mobile-navigation"
        onClick={() => setMobileMenuOpen((open) => !open)}
      >
        <span aria-hidden="true" className="ktg-dashboard-hamburger">
          <span />
          <span />
          <span />
        </span>
        <span>{mobileMenuOpen ? 'Close menu' : 'Menu'}</span>
      </button>

      <nav
        id="ktg-dashboard-mobile-navigation"
        className={`ktg-dashboard-mobile-nav${mobileMenuOpen ? ' is-open' : ''}`}
        aria-label={`Mobile ${roleLabel} navigation`}
        hidden={!mobileMenuOpen}
      >
        {navItems.map((item) => (
          <button
            key={item.id}
            type="button"
            className={activeItem === item.id ? 'is-active' : ''}
            onClick={() => handleNavigate(item.id)}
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
}

export default SharedDashboardShell
