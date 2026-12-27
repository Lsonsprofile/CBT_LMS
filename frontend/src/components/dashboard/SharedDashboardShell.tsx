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
  theme?: 'student' | 'workspace'
}

const SharedDashboardShell = ({
  roleLabel, navItems, activeItem, onNavigate, initials, userName, children, onSignOut, showProfile = true, theme = 'workspace',
}: SharedDashboardShellProps) => {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)
  const activeLabel = navItems.find((item) => item.id === activeItem)?.label ?? roleLabel
  const groupedItems = navItems.reduce<{ group: string; items: DashboardNavItem[] }[]>((groups, item) => {
    const group = item.group ?? 'WORKSPACE'
    const existing = groups.find((entry) => entry.group === group)
    if (existing) existing.items.push(item)
    else groups.push({ group, items: [item] })
    return groups
  }, [])
  const handleNavigate = (itemId: string) => {
    onNavigate(itemId)
    setMobileMenuOpen(false)
  }

  return (
    <main className={`ktg-dashboard-page ktg-dashboard-page--${theme}`}>
      <div className="ktg-dashboard-shell">
        <aside className={`ktg-dashboard-sidebar${mobileMenuOpen ? ' is-open' : ''}`} aria-label="Dashboard sidebar">
          <button className="ktg-dashboard-brand" type="button" onClick={() => handleNavigate(navItems[0]?.id ?? 'overview')} aria-label="Kids Tech Global dashboard home">
            <img src="/images/kidstech-logo.png" alt="Kids Tech Global" />
            <span className="ktg-dashboard-brand-copy"><strong>Kids Tech Global</strong><small>{roleLabel}</small></span>
          </button>
          <div className="ktg-dashboard-sidebar-caption">MAIN MENU</div>
          <nav className="ktg-dashboard-nav" aria-label={`${roleLabel} navigation`}>
            {groupedItems.map((group) => (
              <div className="ktg-dashboard-nav-group" key={group.group}>
                {groupedItems.length > 1 && <h2>{group.group}</h2>}
                {group.items.map((item) => (
                  <button key={item.id} type="button" className={activeItem === item.id ? 'is-active' : ''} onClick={() => handleNavigate(item.id)} aria-current={activeItem === item.id ? 'page' : undefined} title={item.label}>
                    <span className="ktg-dashboard-nav-icon" aria-hidden="true">{item.icon}</span>
                    <span>{item.label}</span>
                    {activeItem === item.id && <span className="ktg-dashboard-nav-indicator" aria-hidden="true" />}
                  </button>
                ))}
              </div>
            ))}
          </nav>
          <div className="ktg-dashboard-sidebar-footer">
            <div className="ktg-dashboard-sidebar-user">
              <span className="ktg-dashboard-avatar" aria-hidden="true">{initials}</span>
              <span><strong>{userName}</strong><small>{roleLabel}</small></span>
            </div>
            <button className="ktg-dashboard-signout" type="button" onClick={onSignOut}><span aria-hidden="true">↪</span> Sign out</button>
          </div>
        </aside>

        {mobileMenuOpen && <button className="ktg-dashboard-backdrop" type="button" aria-label="Close navigation menu" onClick={() => setMobileMenuOpen(false)} />}

        <section className="ktg-dashboard-workspace">
          <header className="ktg-dashboard-topbar">
            <div className="ktg-dashboard-heading">
              <button className="ktg-dashboard-mobile-menu-toggle" type="button" aria-label={mobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'} aria-expanded={mobileMenuOpen} onClick={() => setMobileMenuOpen((open) => !open)}>
                <span aria-hidden="true">☰</span>
              </button>
              <div><span className="ktg-dashboard-breadcrumb">{roleLabel}</span><h1>{activeLabel}</h1></div>
            </div>
            <div className="ktg-dashboard-topbar-actions">
              <span className="ktg-dashboard-user-name">{userName}</span>
              {showProfile && <button className="ktg-dashboard-topbar-avatar" type="button" onClick={() => handleNavigate('profile')} aria-label="Open profile">{initials}</button>}
            </div>
          </header>
          <div className="ktg-dashboard-content">{children}</div>
          <footer className="ktg-dashboard-footer"><span>© {new Date().getFullYear()} Kids Tech Global</span><span>{roleLabel}</span></footer>
        </section>
      </div>
    </main>
  )
}

export default SharedDashboardShell
