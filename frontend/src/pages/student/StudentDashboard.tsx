import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { getPrototypeStudentSession, getStudentDashboardData, logoutStudent } from '../../services/authService'
import type { PrototypeStudentSession, StudentDashboardData } from '../../services/authService'
import SharedDashboardShell from '../../components/dashboard/SharedDashboardShell'
import DashboardWelcome from '../../components/dashboard/DashboardWelcome'
import SharedProfilePage from '../../components/dashboard/SharedProfilePage'
import SharedMessagesPage from '../../components/dashboard/SharedMessagesPage'
import './StudentDashboard.css'

type ViewId = 'overview' | 'courses' | 'materials' | 'assignments' | 'cbt' | 'results' | 'timetable' | 'notifications' | 'messages' | 'profile' | 'settings'

const navigation: { id: ViewId; label: string; icon: string }[] = [
  { id: 'overview', label: 'Overview', icon: '▦' },
  { id: 'courses', label: 'My Courses', icon: '▱' },
  { id: 'materials', label: 'Learning Materials', icon: '▤' },
  { id: 'assignments', label: 'Assignments', icon: '☷' },
  { id: 'cbt', label: 'CBT & Examinations', icon: '▣' },
  { id: 'results', label: 'Results & Performance', icon: '▥' },
  { id: 'timetable', label: 'Timetable', icon: '▦' },
  { id: 'notifications', label: 'Notifications', icon: '♧' },
  { id: 'messages', label: 'Messages', icon: '✉' },
  { id: 'profile', label: 'My Profile', icon: '♙' },
  { id: 'settings', label: 'Account Settings', icon: '⚙' },
]

const STUDENT_NAV_PERMISSIONS: Record<ViewId, string> = {
  overview: 'dashboard.view',
  courses: 'student.courses.view',
  materials: 'student.materials.view',
  assignments: 'student.assignments.view',
  cbt: 'student.exams.view',
  results: 'student.results.view',
  timetable: 'student.timetable.view',
  notifications: 'student.notifications.view',
  messages: 'messages.view',
  profile: 'profile.view',
  settings: 'student.settings.view',
}

const StudentDashboard = () => {
  const navigate = useNavigate()
  const [session] = useState<PrototypeStudentSession | null>(() => getPrototypeStudentSession())
  const [dashboard, setDashboard] = useState<StudentDashboardData | null>(null)
  const [dashboardLoading, setDashboardLoading] = useState(true)
  const [dashboardError, setDashboardError] = useState('')
  const [view, setView] = useState<ViewId>('overview')
  const [notice, setNotice] = useState('')
  const permissions = dashboard?.permissions ?? {}
  const visibleNavigation = navigation.filter((item) => permissions[STUDENT_NAV_PERMISSIONS[item.id]] === true)

  useEffect(() => {
    if (!session) navigate('/login', { replace: true })
  }, [navigate, session])

  useEffect(() => {
    if (!session) return
    let active = true
    getStudentDashboardData(session.token)
      .then((data) => { if (active) setDashboard(data) })
      .catch((error: unknown) => {
        if (active) setDashboardError(error instanceof Error ? error.message : 'Your student dashboard could not be loaded.')
      })
      .finally(() => { if (active) setDashboardLoading(false) })
    return () => { active = false }
  }, [session])

  const initials = useMemo(() => {
    if (!session) return 'ST'
    return (session.user.firstName.slice(0, 1) + session.user.lastName.slice(0, 1)).toUpperCase()
  }, [session])

  const signOut = async () => {
    await logoutStudent()
    navigate('/login', { replace: true })
  }

  const selectView = (next: ViewId) => {
    if (!visibleNavigation.some((item) => item.id === next)) return
    setView(next)
    setNotice('')
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  if (!session) return <main className="student-dashboard-loading">Loading student dashboard…</main>

  const student = dashboard?.user ?? session.user
  const fullName = [student.firstName, student.middleName, student.lastName].filter(Boolean).join(' ')

  return (
    <SharedDashboardShell
      roleLabel="Student Learning Portal"
      navItems={visibleNavigation}
      showProfile={permissions['profile.view'] === true}
      activeItem={view}
      onNavigate={(itemId) => selectView(itemId as ViewId)}
      initials={initials}
      userName={fullName}
      onSignOut={signOut}
    >
        <div className="student-dashboard-content">
          {view === 'overview' && (
            <section className="student-overview-grid">
              <div className="student-dashboard-column">
                <DashboardWelcome
                  className="student-greeting"
                  title={<>Welcome back!<br />{student.firstName}</>}
                  eyebrow="STUDENT LEARNING PORTAL"
                  description={`Your learning space at ${dashboard?.user.schoolName || 'your school'} is ready. Continue with your assigned courses and activities.`}
                />
                {permissions['student.courses.view'] === true && <><div className="student-mini-heading"><h2>New Courses</h2><button type="button" onClick={() => selectView('courses')}>View All</button></div>
                {dashboardLoading ? (
                  <EmptyCard title="Loading your courses" description="Retrieving the courses assigned to your student account." tone="mint" />
                ) : dashboardError ? (
                  <EmptyCard title="Courses could not be loaded" description={dashboardError} tone="pink" />
                ) : dashboard?.courses.length ? (
                  dashboard.courses.slice(0, 3).map((course, index) => (
                    <EmptyCard key={course.id} title={course.name} description={course.description || 'This course has been assigned to your student account.'} meta={course.courseCode || 'Assigned course'} tone={(['mint', 'pink', 'lavender'] as const)[index % 3]} />
                  ))
                ) : (
                  <EmptyCard title="No courses assigned yet" description="Your Platform Admin will assign your courses. They will appear here when available." tone="mint" />
                )}</>}
              </div>

              <div className="student-dashboard-column">
                {permissions['student.exams.view'] === true && <div className="student-exam-panel">
                  <div className="student-exam-copy">
                    <span className="student-brand-chip"><img src="/images/kidstech-logo.png" alt="" /> Kids Tech Global · CBT &amp; Learning</span>
                    <h2>CBT &amp; Examinations</h2>
                    <p>Examinations authorised by your School Admin will appear here when they are scheduled.</p>
                    <button type="button" onClick={() => selectView('cbt')}>View examinations <span>→</span></button>
                  </div>
                  <div className="student-exam-art" aria-hidden="true">▤</div>
                </div>}
                {permissions['student.assignments.view'] === true && <><div className="student-mini-heading"><h2>Assignments</h2><button type="button" onClick={() => selectView('assignments')}>View All</button></div>
                <div className="student-empty-list">
                  <span className="student-empty-icon">☷</span>
                  <div><strong>No assignments available</strong><p>New assignments from your teachers will appear here.</p></div>
                </div>
                <div className="student-empty-list">
                  <span className="student-empty-icon">✓</span>
                  <div><strong>Your learning checklist</strong><p>Your tasks will appear here when they are assigned.</p></div>
                </div></>}
              </div>

              <div className="student-dashboard-column student-dashboard-column--third">
                {permissions['student.results.view'] === true && <>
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
                </>}
                {permissions['student.timetable.view'] === true && <div className="student-activity-card">
                  <div className="student-card-heading"><div><span className="student-eyebrow">Your schedule</span><h2>Upcoming Activities</h2></div><button type="button" onClick={() => selectView('timetable')}>↗</button></div>
                  <div className="student-empty-calendar">No timetable has been published yet.</div>
                </div>}
              </div>
            </section>
          )}

          {view !== 'overview' && (
            <section className="student-secondary-view">
              <div className="student-view-heading">
                <div><h1>{navigation.find((item) => item.id === view)?.label}</h1><p>{viewDescription(view)}</p></div>
                {view === 'settings' && permissions['student.settings.edit'] === true && <button type="button" className="student-dark-button" onClick={() => setNotice('There are no editable account preferences available yet.')}>Save changes</button>}
              </div>

              {view === 'courses' ? (
                <div className="student-profile-grid">
                  {dashboardLoading ? <div className="student-activity-card"><h2>Loading assigned courses…</h2></div> : dashboardError ? <div className="student-activity-card"><h2>Courses unavailable</h2><p>{dashboardError}</p></div> : dashboard?.courses.length ? dashboard.courses.map((course) => <article className="student-activity-card" key={course.id}><h2>{course.name}</h2><p>{course.description || 'No course description has been added yet.'}</p><span className="student-course-assignment-note">Assigned to your student account</span></article>) : <div className="student-activity-card student-empty-state"><h2>No courses assigned yet</h2><p>Your Platform Admin will assign your courses. They will appear here when available.</p></div>}
                </div>
              ) : view === 'messages' ? (
                <SharedMessagesPage role="Student" token={session.token} schoolId={session.user.schoolId} currentUserId={session.user.id} canSend={permissions['messages.send'] === true} canManage={permissions['messages.manage'] === true} />
              ) : view === 'profile' ? (
                <SharedProfilePage
                  role="Student"
                  name={fullName}
                  initials={initials}
                  description="Your student identity and school registration details."
                  fields={[
                    { label: 'Student ID', value: student.id },
                    { label: 'Username', value: student.username },
                    { label: 'School', value: dashboard?.user.schoolName },
                    { label: 'Account role', value: 'Student' },
                  ]}
                />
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

    </SharedDashboardShell>
  )
}

const EmptyCard = ({ title, description, meta, tone }: { title: string; description: string; meta?: string; tone: 'mint' | 'pink' | 'lavender' }) => (
  <article className={`student-pastel-card student-pastel-card--${tone}`}>
    <div className="student-pastel-top"><span className="student-pastel-icon" aria-hidden="true">✧</span><span className="student-pastel-rule" /><span className="student-pastel-arrow" aria-hidden="true">↗</span></div>
    <div className="student-pastel-copy">
      {meta && <span className="student-pastel-meta">{meta}</span>}
      <h3>{title}</h3>
      <p>{description}</p>
    </div>
  </article>
)

const viewDescription = (view: ViewId) => ({
  courses: 'Courses assigned to your student account by the Kids Tech Platform Admin.',
  materials: 'Study guides, lesson notes and resources published for your assigned courses.',
  assignments: 'Homework and practical tasks assigned by your teachers.',
  cbt: 'Scheduled examinations and assessments you have been authorised to take.',
  results: 'Your published examination results and learning performance.',
  timetable: 'Your school timetable and upcoming learning activities.',
  notifications: 'Updates from your school, teachers and learning activities.',
  messages: 'Read and manage conversations associated with your student account.',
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
  messages: 'Your inbox is not connected yet',
  overview: 'Your learning overview',
  profile: 'Your student profile',
  settings: 'Your account settings',
}[view] ?? 'Nothing to display yet')

const emptyDescription = (view: ViewId) => ({
  courses: 'Your Kids Tech Platform Admin assigns courses to your account. Course registration and self-enrolment are not performed from this dashboard.',
  materials: 'Your teachers will publish course materials here. Materials will be shown when they are available for your assigned courses.',
  assignments: 'Your teachers have not published any assignments for your account yet.',
  cbt: 'Examinations will appear here only when your School Admin has authorised you and an examination has been scheduled.',
  results: 'Results will appear here after your examinations have been marked and published by your school.',
  timetable: 'Your school has not published a timetable for your student account yet.',
  notifications: 'School announcements and account updates will appear here when available.',
  messages: 'Your messages will appear here after the secure messaging service is connected.',
  overview: 'Your learning overview is displayed on the dashboard home.',
  profile: 'Your student account information is displayed in the profile section.',
  settings: 'Account preferences will appear here when they become available.',
}[view] ?? 'There is currently no information to display.')

export default StudentDashboard
