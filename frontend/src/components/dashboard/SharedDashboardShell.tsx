import { useState, type ReactNode } from 'react'
import './SharedDashboardShell.css'

export type DashboardNavItem = { id: string; label: string; icon: string; group?: string }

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
  roleLabel, navItems, activeItem, onNavigate, initials, userName, children, onSignOut, showProfile = true,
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
          <button className="ktg-dashboard-brand" type="button" onClick={() => handleNavigate(navItems[0]?.id ?? 'overview')} aria-label="Kids Tech Global dashboard home">
            <span className="ktg-dashboard-brand-logo" aria-hidden="true">
              <svg viewBox="0 0 170 56" fill="none" xmlns="http://www.w3.org/2000/svg">
                <text x="0" y="27" fontFamily="'Plus Jakarta Sans', sans-serif" fontWeight="800" fontSize="22" letterSpacing="0.5">
                  <tspan fill="#EF4444">K</tspan><tspan fill="#FACC15">I</tspan><tspan fill="#22C55E">D</tspan><tspan fill="#38BDF8">S</tspan><tspan fill="#64748B" dx="4">TECH</tspan>
                </text>
                <text x="16" y="48" fontFamily="'Plus Jakarta Sans', sans-serif" fontWeight="800" fontSize="21" letterSpacing="1.2" fill="#1E3A5F">GLOBAL</text>
              </svg>
            </span>
            <span className="ktg-dashboard-brand-copy"><small>{roleLabel}</small></span>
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
                  <span aria-hidden="true">{item.icon}</span>
                </button>
              ))}
            </nav>
          </div>

          <div className="ktg-dashboard-topbar-actions">
            <span className="ktg-dashboard-user-name">{userName}</span>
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
              <span aria-hidden="true">{mobileMenuOpen ? '×' : '☰'}</span>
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
              <span aria-hidden="true">{item.icon}</span><span>{item.label}</span>
            </button>
          ))}
        </nav>

        <section className="ktg-dashboard-content">{children}</section>
        <footer className="ktg-dashboard-footer">
          <span>© {new Date().getFullYear()} Kids Tech Global</span>
          <span>{roleLabel}</span>
        </footer>
      </div>
    </main>
  )
}

export default SharedDashboardShell
