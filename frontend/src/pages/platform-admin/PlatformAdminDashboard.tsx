import { useEffect, useState } from 'react'
import { Navigate } from 'react-router-dom'
import './PlatformAdminDashboard.css'

type AdminProfile = { id: string; email: string }
type Section =
  | 'Dashboard' | 'Schools' | 'Subscriptions' | 'Payments' | 'Users'
  | 'Administrators' | 'Courses' | 'Question Bank' | 'CBT & Examinations'
  | 'Analytics' | 'Examination Analytics' | 'Audit Logs'
  | 'Notifications' | 'Support' | 'Platform Settings'

const navigation: { group: string; items: { label: Section; icon: string; available?: boolean }[] }[] = [
  { group: 'OVERVIEW', items: [{ label: 'Dashboard', icon: '⌂' }] },
  { group: 'PLATFORM MANAGEMENT', items: [{ label: 'Schools', icon: '▦' }, { label: 'Subscriptions', icon: '◇', available: false }, { label: 'Payments', icon: '＄', available: false }] },
  { group: 'USER MANAGEMENT', items: [{ label: 'Users', icon: '♙' }, { label: 'Administrators', icon: '♧' }] },
  { group: 'ACADEMIC MANAGEMENT', items: [{ label: 'Courses', icon: '▤' }, { label: 'Question Bank', icon: '▧' }, { label: 'CBT & Examinations', icon: '▣' }] },
  { group: 'MONITORING & REPORTS', items: [{ label: 'Analytics', icon: '▥' }, { label: 'Examination Analytics', icon: '◷' }, { label: 'Audit Logs', icon: '≡' }] },
  { group: 'COMMUNICATION & SUPPORT', items: [{ label: 'Notifications', icon: '♢' }, { label: 'Support', icon: '?' }] },
  { group: 'SYSTEM', items: [{ label: 'Platform Settings', icon: '⚙' }] },
]

const PlatformAdminDashboard = () => {
  const [admin, setAdmin] = useState<AdminProfile | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [redirect, setRedirect] = useState(false)
  const [activeSection, setActiveSection] = useState<Section>('Dashboard')
  const [menuOpen, setMenuOpen] = useState(false)
  const [signingOut, setSigningOut] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    const verifySession = async () => {
      const token = sessionStorage.getItem('kidstech.platform.session')
      if (!token) {
        setRedirect(true)
        setLoading(false)
        return
      }

      const expiresAt = sessionStorage.getItem('kidstech.platform.session.expiresAt')
      if (expiresAt && Date.parse(expiresAt) <= Date.now()) {
        sessionStorage.removeItem('kidstech.platform.session')
        sessionStorage.removeItem('kidstech.platform.session.expiresAt')
        setRedirect(true)
        setLoading(false)
        return
      }

      try {
        const response = await fetch('/api/platform/auth/me', {
          headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
          signal: controller.signal,
          cache: 'no-store',
        })
        if (response.status === 401 || response.status === 403) {
          sessionStorage.removeItem('kidstech.platform.session')
          sessionStorage.removeItem('kidstech.platform.session.expiresAt')
          setRedirect(true)
          return
        }
        if (!response.ok) throw new Error('Your platform administrator profile could not be verified.')

        const result: unknown = await response.json()
        if (
          typeof result !== 'object' || result === null || !('admin' in result) ||
          typeof result.admin !== 'object' || result.admin === null ||
          !('id' in result.admin) || typeof result.admin.id !== 'string' ||
          !('email' in result.admin) || typeof result.admin.email !== 'string'
        ) throw new Error('The platform administrator profile response is invalid.')

        setAdmin({ id: result.admin.id, email: result.admin.email })
      } catch (cause) {
        if (cause instanceof Error && cause.name === 'AbortError') return
        setError(cause instanceof Error ? cause.message : 'Unable to verify your account.')
      } finally {
        if (!controller.signal.aborted) setLoading(false)
      }
    }

    void verifySession()
    return () => controller.abort()
  }, [])

  const signOut = async () => {
    if (signingOut) return
    setSigningOut(true)
    const token = sessionStorage.getItem('kidstech.platform.session')
    try {
      if (token) {
        await fetch('/api/platform/auth/logout', {
          method: 'POST',
          headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
        })
      }
    } catch {
      // Clear the local session even when the network is unavailable.
    } finally {
      sessionStorage.removeItem('kidstech.platform.session')
      sessionStorage.removeItem('kidstech.platform.session.expiresAt')
      window.location.replace('/login')
    }
  }

  if (redirect) return <Navigate to="/login" replace />

  if (loading || error) {
    return (
      <main className="platform-admin__auth-state" aria-live="polite">
        <section className="platform-admin__auth-card" role={error ? 'alert' : undefined}>
          <svg className="platform-admin__home-logo" viewBox="0 0 170 56" fill="none" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Kids Tech Global">
            <text x="85" y="27" textAnchor="middle" fontFamily="'Plus Jakarta Sans', sans-serif" fontWeight="800" fontSize="22" letterSpacing="0.5">
              <tspan fill="#EF4444">K</tspan><tspan fill="#FACC15">I</tspan><tspan fill="#22C55E">D</tspan><tspan fill="#38BDF8">S</tspan><tspan fill="#64748B" dx="4">TECH</tspan>
            </text>
            <text x="85" y="48" textAnchor="middle" fontFamily="'Plus Jakarta Sans', sans-serif" fontWeight="800" fontSize="21" letterSpacing="1.2" fill="#1E3A5F">GLOBAL</text>
          </svg>
          <h1>{error ? 'Dashboard unavailable' : 'Verifying your access'}</h1>
          <p>{error || 'Securely checking your platform administrator session.'}</p>
          {error && <button type="button" onClick={() => window.location.reload()}>Try again</button>}
          {error && <a href="/login">Return to sign in</a>}
        </section>
      </main>
    )
  }

  const displayName = admin?.email.split('@')[0].replace(/[._-]+/g, ' ') || 'Platform Administrator'
  const title = activeSection === 'Dashboard' ? 'Platform overview' : activeSection

  return (
    <div className="platform-admin">
      <aside className={`platform-admin__sidebar ${menuOpen ? 'is-open' : ''}`} aria-label="Platform administration">
        <a className="platform-admin__brand" href="/" aria-label="Kids Tech Global home">
          <svg className="platform-admin__home-logo" viewBox="0 0 170 56" fill="none" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Kids Tech Global">
            <text x="85" y="27" textAnchor="middle" fontFamily="'Plus Jakarta Sans', sans-serif" fontWeight="800" fontSize="22" letterSpacing="0.5">
              <tspan fill="#EF4444">K</tspan><tspan fill="#FACC15">I</tspan><tspan fill="#22C55E">D</tspan><tspan fill="#38BDF8">S</tspan><tspan fill="#64748B" dx="4">TECH</tspan>
            </text>
            <text x="85" y="48" textAnchor="middle" fontFamily="'Plus Jakarta Sans', sans-serif" fontWeight="800" fontSize="21" letterSpacing="1.2" fill="#1E3A5F">GLOBAL</text>
          </svg>
        </a>
        <div className="platform-admin__role"><span>PLATFORM CONSOLE</span><strong>Platform Administrator</strong></div>
        <nav className="platform-admin__nav" aria-label="Main menu">
          {navigation.map((group) => (
            <section className="platform-admin__nav-group" key={group.group} aria-label={group.group}>
              <h2>{group.group}</h2>
              {group.items.map((item) => (
                <button
                  className={`platform-admin__nav-item ${activeSection === item.label ? 'is-active' : ''}`}
                  key={item.label}
                  type="button"
                  disabled={item.available === false}
                  title={item.available === false ? 'Available when the payment system is implemented' : undefined}
                  onClick={() => { setActiveSection(item.label); setMenuOpen(false) }}
                  aria-current={activeSection === item.label ? 'page' : undefined}
                >
                  <span aria-hidden="true">{item.icon}</span>{item.label}
                  {item.available === false && <small>Later</small>}
                </button>
              ))}
            </section>
          ))}
        </nav>
        <div className="platform-admin__sidebar-footer">
          <div className="platform-admin__help"><strong>Need assistance?</strong><p>Contact the platform support team.</p><a href="mailto:support@kidstechglobal.com">Get support →</a></div>
          <button className="platform-admin__signout" type="button" onClick={() => void signOut()} disabled={signingOut}>
            <span aria-hidden="true">↪</span>{signingOut ? 'Signing out…' : 'Sign out'}
          </button>
        </div>
      </aside>

      {menuOpen && <button className="platform-admin__backdrop" type="button" aria-label="Close navigation" onClick={() => setMenuOpen(false)} />}

      <div className="platform-admin__workspace">
        <header className="platform-admin__topbar">
          <button className="platform-admin__menu-toggle" type="button" aria-label="Toggle navigation" aria-expanded={menuOpen} onClick={() => setMenuOpen((open) => !open)}><span /><span /><span /></button>
          <div className="platform-admin__breadcrumb"><span>Platform console</span><span aria-hidden="true">/</span><strong>{title}</strong></div>
          <div className="platform-admin__topbar-profile">
            <span className="platform-admin__avatar" aria-hidden="true">{admin?.email.slice(0, 1).toUpperCase() || 'A'}</span>
            <span><strong>{displayName}</strong><small>Platform Administrator</small></span>
          </div>
        </header>

        <main className="platform-admin__main">
          {activeSection === 'Dashboard' ? (
            <>
              <section className="platform-admin__welcome" aria-labelledby="platform-dashboard-title">
                <div><p className="platform-admin__eyebrow">KIDS TECH GLOBAL</p><h1 id="platform-dashboard-title">Welcome, {displayName}</h1><p>Here is an overview of your education platform.</p></div>
                <time dateTime={new Date().toISOString().slice(0, 10)}>{new Date().toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}</time>
              </section>

              <section className="platform-admin__metrics" aria-label="Platform totals">
                {[
                  { label: 'Total Schools', icon: '▦' },
                  { label: 'Total Students', icon: '♙' },
                  { label: 'Total Teachers', icon: '♧' },
                ].map((metric) => <article className="platform-admin__metric" key={metric.label}><div><span>{metric.label}</span><span aria-hidden="true">{metric.icon}</span></div><strong>—</strong><small>Awaiting platform statistics API</small></article>)}
              </section>

              <section className="platform-admin__quick-actions" aria-labelledby="quick-actions-title">
                <div className="platform-admin__section-heading"><div><h2 id="quick-actions-title">Quick actions</h2><p>Common platform administration tasks.</p></div></div>
                <div className="platform-admin__action-grid">
                  {[
                    ['Add School', 'Create a school access code', 'Schools'],
                    ['Add Administrator', 'Manage platform administrators', 'Administrators'],
                    ['Create CBT', 'Open examination management', 'CBT & Examinations'],
                    ['View Reports', 'Review platform reporting', 'Analytics'],
                  ].map(([label, description, section]) => <button type="button" key={label} onClick={() => setActiveSection(section as Section)}><strong>{label}</strong><span>{description}</span><b aria-hidden="true">→</b></button>)}
                </div>
              </section>

              <section className="platform-admin__dashboard-grid">
                <article className="platform-admin__panel platform-admin__growth"><div className="platform-admin__section-heading"><div><h2>Platform growth</h2><p>Schools, students and teachers over time.</p></div><span className="platform-admin__coming-soon">Analytics pending</span></div><div className="platform-admin__empty"><span aria-hidden="true">▥</span><strong>Growth data will appear here</strong><p>Connect the platform analytics endpoint to display verified monthly, quarterly and yearly trends.</p></div></article>
                <article className="platform-admin__panel"><div className="platform-admin__section-heading"><div><h2>My duties & notifications</h2><p>Important platform items requiring attention.</p></div></div><div className="platform-admin__empty"><span aria-hidden="true">♢</span><strong>No notifications loaded</strong><p>Notifications will appear here when the platform notification service is connected.</p></div></article>
              </section>

              <section className="platform-admin__panel"><div className="platform-admin__section-heading"><div><h2>Recent platform activity</h2><p>Latest administrative events across the platform.</p></div><button type="button" onClick={() => setActiveSection('Audit Logs')}>View audit logs →</button></div><div className="platform-admin__table-wrap"><table><thead><tr><th>Activity</th><th>User or school</th><th>Date & time</th><th>Status</th><th>Action</th></tr></thead><tbody><tr><td colSpan={5}>Activity records will appear when the audit log endpoint is connected.</td></tr></tbody></table></div></section>

              <section className="platform-admin__overview-grid">
                {[
                  ['Schools overview', 'Recently registered schools and their account status.', 'Schools'],
                  ['User overview', 'Recent student, teacher and school administrator registrations.', 'Users'],
                  ['Academic overview', 'Courses, question bank and published examinations.', 'Courses'],
                  ['Support overview', 'New, open, in-progress and resolved support requests.', 'Support'],
                ].map(([heading, description, section]) => <article className="platform-admin__panel" key={heading}><div className="platform-admin__section-heading"><div><h2>{heading}</h2><p>{description}</p></div><button type="button" onClick={() => setActiveSection(section as Section)}>View →</button></div><p className="platform-admin__not-connected">Data will display when the relevant platform service is available.</p></article>)}
              </section>
            </>
          ) : (
            <section className="platform-admin__section-placeholder"><p className="platform-admin__eyebrow">PLATFORM MANAGEMENT</p><h1>{activeSection}</h1><p>This section is reserved for the {activeSection.toLowerCase()} workflow. Its data and actions will be connected to the relevant secured platform API before it is enabled.</p><button type="button" onClick={() => setActiveSection('Dashboard')}>Return to dashboard</button></section>
          )}
        </main>
      </div>
    </div>
  )
}

export default PlatformAdminDashboard
