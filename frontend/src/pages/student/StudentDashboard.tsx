import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { getPrototypeStudentSession, logoutStudent } from '../../services/authService'
import type { PrototypeStudentSession } from '../../services/authService'
import './StudentDashboard.css'

type ViewId = 'overview' | 'courses' | 'materials' | 'assignments' | 'cbt' | 'results' | 'timetable' | 'notifications' | 'profile' | 'settings'

const navigation: { id: ViewId; label: string; icon: string }[] = [
  { id: 'overview', label: 'Overview', icon: '▦' },
  { id: 'courses', label: 'My Courses', icon: '▱' },
  { id: 'materials', label: 'Learning Materials', icon: '▤' },
  { id: 'assignments', label: 'Assignments', icon: '☷' },
  { id: 'cbt', label: 'CBT & Examinations', icon: '▣' },
  { id: 'results', label: 'Results & Performance', icon: '▥' },
  { id: 'timetable', label: 'Timetable', icon: '▦' },
  { id: 'notifications', label: 'Notifications', icon: '♧' },
  { id: 'profile', label: 'My Profile', icon: '♙' },
  { id: 'settings', label: 'Account Settings', icon: '⚙' },
]

const StudentDashboard = () => {
  const navigate = useNavigate()
  const [session] = useState<PrototypeStudentSession | null>(() => getPrototypeStudentSession())
  const [view, setView] = useState<ViewId>('overview')
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)
  const [notice, setNotice] = useState('')

  useEffect(() => {
    if (!session) navigate('/login', { replace: true })
  }, [navigate, session])

  const initials = useMemo(() => {
    if (!session) return 'ST'
    return (session.user.firstName.slice(0, 1) + session.user.lastName.slice(0, 1)).toUpperCase()
  }, [session])

  const signOut = async () => {
    await logoutStudent()
    navigate('/login', { replace: true })
  }

  const selectView = (next: ViewId) => {
    setView(next)
    setMobileMenuOpen(false)
    setNotice('')
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  if (!session) return <main className="student-dashboard-loading">Loading student dashboard…</main>

  const fullName = [session.user.firstName, session.user.middleName, session.user.lastName].filter(Boolean).join(' ')

  return (
    <main className="student-dashboard-page">
      <div className="student-dashboard-shell">
        <header className="student-dashboard-topbar">
          <button className="student-dashboard-brand" type="button" onClick={() => selectView('overview')} aria-label="Kids Tech Global student dashboard home">
            <img className="student-dashboard-brand-logo" src="/images/kidstech-logo.png" alt="Kids Tech Global" />
            <span className="student-dashboard-brand-copy"><strong>Kids Tech Global</strong><small>Student Learning Portal</small></span>
          </button>

          <nav className="student-dashboard-dock" aria-label="Student dashboard navigation">
            {navigation.map((item) => (
              <button key={item.id} type="button" className={view === item.id ? 'is-active' : ''} onClick={() => selectView(item.id)} aria-label={item.label} title={item.label}>
                <span aria-hidden="true">{item.icon}</span>
              </button>
            ))}
          </nav>

          <div className="student-dashboard-actions">
            <button className="student-dashboard-icon-btn student-dashboard-mobile-toggle" type="button" onClick={() => setMobileMenuOpen((open) => !open)} aria-expanded={mobileMenuOpen} aria-label="Toggle dashboard menu">☰</button>
            <button className="student-dashboard-avatar" type="button" onClick={() => selectView('profile')} aria-label="Open profile">{initials}</button>
          </div>
        </header>

        {mobileMenuOpen && (
          <nav className="student-dashboard-mobile-nav" aria-label="Mobile dashboard navigation">
            {navigation.map((item) => <button key={item.id} type="button" className={view === item.id ? 'is-active' : ''} onClick={() => selectView(item.id)}>{item.icon} <span>{item.label}</span></button>)}
          </nav>
        )}

        <div className="student-dashboard-content">
          {view === 'overview' && (
            <section className="student-overview-grid">
              <div className="student-dashboard-column">
                <div className="student-greeting">
                  <h1>Welcome back!<br />{session.user.firstName}</h1>
                  <p>Your learning space is ready. Continue with your assigned courses and activities.</p>
                </div>
                <div className="student-mini-heading"><h2>My Courses</h2><button type="button" onClick={() => selectView('courses')}>View All</button></div>
                <EmptyCard title="Your courses will appear here" description="Courses assigned through your registration or by your School Admin will be listed here." tone="mint" />
                <EmptyCard title="No course activity yet" description="Once your courses are available, your learning progress will appear in this space." tone="pink" />
                <EmptyCard title="Keep learning" description="Learning materials and lessons will be available when your school publishes them." tone="lavender" />
              </div>

              <div className="student-dashboard-column">
                <div className="student-exam-panel">
                  <div className="student-exam-copy">
                    <span className="student-brand-chip"><img src="/images/kidstech-logo.png" alt="" /> Kids Tech Global · CBT &amp; Learning</span>
                    <h2>CBT &amp; Examinations</h2>
                    <p>Examinations authorised by your School Admin will appear here when they are scheduled.</p>
                    <button type="button" onClick={() => selectView('cbt')}>View examinations <span>→</span></button>
                  </div>
                  <div className="student-exam-art" aria-hidden="true">▤</div>
                </div>
                <div className="student-mini-heading"><h2>Assignments</h2><button type="button" onClick={() => selectView('assignments')}>View All</button></div>
                <div className="student-empty-list">
                  <span className="student-empty-icon">☷</span>
                  <div><strong>No assignments available</strong><p>New assignments from your teachers will appear here.</p></div>
                </div>
                <div className="student-empty-list">
                  <span className="student-empty-icon">✓</span>
                  <div><strong>Your learning checklist</strong><p>Your tasks will appear here when they are assigned.</p></div>
                </div>
              </div>

              <div className="student-dashboard-column student-dashboard-column--third">
                <div className="student-activity-card">
                  <div className="student-card-heading"><div><h2>Learning Activity</h2><p>Activity data will appear as you learn.</p></div><span>◷</span></div>
                  <div className="student-empty-chart"><div className="student-chart-line" /><span>No activity recorded yet</span></div>
                </div>
                <div className="student-kpi-grid">
                  <div className="student-kpi-card"><strong>—</strong><span>Courses completed</span></div>
                  <div className="student-kpi-card"><strong>—</strong><span>Courses in progress</span></div>
                </div>
                <div className="student-activity-card student-progress-card">
                  <h2>Course Progress</h2>
                  <p>Progress summaries will appear when course activity is recorded.</p>
                  <div className="student-progress-placeholder"><span /></div>
                  <div className="student-progress-placeholder"><span /></div>
                  <div className="student-progress-placeholder"><span /></div>
                </div>
                <div className="student-activity-card">
                  <div className="student-card-heading"><div><span className="student-eyebrow">Your schedule</span><h2>Upcoming Activities</h2></div><button type="button" onClick={() => selectView('timetable')}>↗</button></div>
                  <div className="student-empty-calendar">No timetable has been published yet.</div>
                </div>
              </div>
            </section>
          )}

          {view !== 'overview' && (
            <section className="student-secondary-view">
              <div className="student-view-heading">
                <div><h1>{navigation.find((item) => item.id === view)?.label}</h1><p>{viewDescription(view)}</p></div>
                {view === 'settings' && <button type="button" className="student-dark-button" onClick={() => setNotice('There are no editable account preferences available yet.')}>Save changes</button>}
              </div>

              {view === 'profile' ? (
                <div className="student-profile-grid">
                  <div className="student-activity-card student-profile-card">
                    <div className="student-profile-avatar">{initials}</div>
                    <h2>{fullName}</h2><p>Student account</p>
                    <dl><div><dt>Student ID</dt><dd>{session.user.id}</dd></div><div><dt>Username</dt><dd>{session.user.username}</dd></div><div><dt>Account role</dt><dd>Student</dd></div></dl>
                  </div>
                  <div className="student-activity-card"><h2>Account information</h2><p>Your student identity is linked to your school account. Contact your School Admin if any details need to be corrected.</p></div>
                </div>
              ) : view === 'settings' ? (
                <div className="student-activity-card student-settings-card"><h2>Account settings</h2><p>Account security and notification preferences will be available here when those services are connected.</p><button type="button" className="student-outline-button" onClick={signOut}>Sign out of account</button></div>
              ) : (
                <div className="student-activity-card student-empty-state">
                  <span className="student-empty-state-icon">{navigation.find((item) => item.id === view)?.icon}</span>
                  <h2>{emptyTitle(view)}</h2>
                  <p>{emptyDescription(view)}</p>
                  {view === 'cbt' && <p className="student-access-note">Exam access is controlled by your School Admin. This dashboard does not allow students to enable their own examination access.</p>}
                </div>
              )}
              {notice && <p className="student-dashboard-notice" role="status">{notice}</p>}
            </section>
          )}
        </div>

        <footer className="student-dashboard-footer">
          <span>© {new Date().getFullYear()} Kids Tech Global</span>
          <span>{fullName}</span>
          <button type="button" onClick={signOut}>Sign out</button>
        </footer>
      </div>
    </main>
  )
}

const EmptyCard = ({ title, description, tone }: { title: string; description: string; tone: 'mint' | 'pink' | 'lavender' }) => (
  <article className={`student-pastel-card student-pastel-card--${tone}`}>
    <div className="student-pastel-top"><span className="student-pastel-icon">✧</span><span className="student-pastel-rule" /><span className="student-pastel-arrow">↗</span></div>
    <div><h3>{title}</h3><p>{description}</p></div>
  </article>
)

const viewDescription = (view: ViewId) => ({
  courses: 'Courses assigned to your student account by registration or your School Admin.',
  materials: 'Study guides, lesson notes and resources published for your assigned courses.',
  assignments: 'Homework and practical tasks assigned by your teachers.',
  cbt: 'Scheduled examinations and assessments you have been authorised to take.',
  results: 'Your published examination results and learning performance.',
  timetable: 'Your school timetable and upcoming learning activities.',
  notifications: 'Updates from your school, teachers and learning activities.',
  profile: 'Your student account information.',
  settings: 'Manage your account access and preferences.',
  overview: 'Your learning overview.',
}[view])

const emptyTitle = (view: ViewId) => ({
  courses: 'No courses assigned yet',
  materials: 'No learning materials available',
  assignments: 'No assignments available',
  cbt: 'No examinations available',
  results: 'No results published yet',
  timetable: 'No timetable available',
  notifications: 'You have no notifications',
  overview: 'Your learning overview',
  profile: 'Your student profile',
  settings: 'Your account settings',
}[view] ?? 'Nothing to display yet')

const emptyDescription = (view: ViewId) => ({
  courses: 'When a course is linked to your registration or assigned by your School Admin, it will appear here. Course registration is not performed from this dashboard.',
  materials: 'Your teachers will publish course materials here. Materials will be shown when they are available for your assigned courses.',
  assignments: 'Your teachers have not published any assignments for your account yet.',
  cbt: 'Examinations will appear here only when your School Admin has authorised you and an examination has been scheduled.',
  results: 'Results will appear here after your examinations have been marked and published by your school.',
  timetable: 'Your school has not published a timetable for your student account yet.',
  notifications: 'School announcements and account updates will appear here when available.',
  overview: 'Your learning overview is displayed on the dashboard home.',
  profile: 'Your student account information is displayed in the profile section.',
  settings: 'Account preferences will appear here when they become available.',
}[view] ?? 'There is currently no information to display.')

export default StudentDashboard
