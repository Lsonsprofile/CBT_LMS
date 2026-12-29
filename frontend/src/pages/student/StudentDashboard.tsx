import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { getPrototypeStudentSession, getStudentDashboardData, getStudentTimetable, logoutStudent } from '../../services/authService'
import type { PrototypeStudentSession, StudentDashboardData, StudentTimetableEntry } from '../../services/authService'
import SharedDashboardShell from '../../components/dashboard/SharedDashboardShell'
import type { DashboardNavIcon } from '../../components/dashboard/SharedDashboardShell'
import DashboardWelcome from '../../components/dashboard/DashboardWelcome'
import SharedProfilePage from '../../components/dashboard/SharedProfilePage'
import SharedMessagesPage from '../../components/dashboard/SharedMessagesPage'
import StudentCBTWorkspace from '../../components/dashboard/StudentCBTWorkspace'
import StudentResultsWorkspace from '../../components/dashboard/StudentResultsWorkspace'
import { formatDisplayName } from '../../utils/formatDisplayName'
import './StudentDashboard.css'

type ViewId = 'overview' | 'courses' | 'materials' | 'assignments' | 'cbt' | 'results' | 'timetable' | 'notifications' | 'messages' | 'profile' | 'settings'

const navigation: { id: ViewId; label: string; icon: DashboardNavIcon }[] = [
  { id: 'overview', label: 'Overview', icon: 'grid' },
  { id: 'courses', label: 'My Courses', icon: 'book-open' },
  { id: 'materials', label: 'Learning Materials', icon: 'file-text' },
  { id: 'assignments', label: 'Assignments', icon: 'clipboard-check' },
  { id: 'cbt', label: 'CBT & Examinations', icon: 'monitor-check' },
  { id: 'results', label: 'Results & Performance', icon: 'chart-column' },
  { id: 'timetable', label: 'Timetable', icon: 'calendar-days' },
  { id: 'notifications', label: 'Notifications', icon: 'bell' },
  { id: 'messages', label: 'Messages', icon: 'message-circle' },
  { id: 'profile', label: 'My Profile', icon: 'user-round' },
  { id: 'settings', label: 'Account Settings', icon: 'settings' },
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
  const [timetableEntries, setTimetableEntries] = useState<StudentTimetableEntry[]>([])
  const [timetableLoading, setTimetableLoading] = useState(false)
  const [timetableError, setTimetableError] = useState('')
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
    const loadDashboard = async () => {
      try {
        const data = await getStudentDashboardData(session.token)
        if (!active) return
        setDashboard(data)
        if (data.permissions['student.timetable.view'] === true) {
          setTimetableLoading(true)
          try {
            const entries = await getStudentTimetable(session.token)
            if (active) setTimetableEntries(entries)
          } catch (error) {
            if (active) setTimetableError(error instanceof Error ? error.message : 'Your timetable could not be loaded.')
          } finally {
            if (active) setTimetableLoading(false)
          }
        }
      } catch (error) {
        if (active) setDashboardError(error instanceof Error ? error.message : 'Your student dashboard could not be loaded.')
      } finally {
        if (active) setDashboardLoading(false)
      }
    }
    void loadDashboard()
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
  const fullName = formatDisplayName([student.firstName, student.middleName, student.lastName].filter(Boolean).join(' '))
  const courses = dashboard?.courses ?? []
  const completedView = navigation.find((item) => item.id === view)?.label ?? 'Overview'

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
          <section className="student-overview-grid" aria-label="Student learning overview">
            <div className="student-dashboard-column">
              <DashboardWelcome
                className="student-greeting"
                title={<>Welcome back!<br />{formatDisplayName(student.firstName)}</>}
                eyebrow="STUDENT LEARNING PORTAL"
                description={`Your learning space at ${dashboard?.user.schoolName || 'your school'} is ready. Continue with your assigned courses and activities.`}
              />

              {permissions['student.courses.view'] === true && (
                <>
                  <div className="student-mini-heading">
                    <div><span className="student-section-eyebrow">YOUR LEARNING</span><h2>Assigned Courses</h2></div>
                    <button type="button" onClick={() => selectView('courses')}>View All <span aria-hidden="true">↗</span></button>
                  </div>
                  {dashboardLoading ? (
                    <CourseLoadingCard />
                  ) : dashboardError ? (
                    <StudentNoticeCard title="Courses could not be loaded" description={dashboardError} tone="pink" />
                  ) : courses.length ? (
                    courses.slice(0, 3).map((course, index) => (
                      <CourseCard
                        key={course.id}
                        title={course.name}
                        description={course.description || 'This course has been assigned to your student account.'}
                        code={course.courseCode}
                        assignedAt={course.assignedAt}
                        tone={(['mint', 'pink', 'lavender'] as const)[index % 3]}
                      />
                    ))
                  ) : (
                    <StudentNoticeCard
                      title="No courses assigned yet"
                      description="Your Platform Admin will assign courses to your class. They will appear here when available."
                      tone="mint"
                    />
                  )}
                </>
              )}
            </div>

            <div className="student-dashboard-column">
              {permissions['student.exams.view'] === true && (
                <article className="student-exam-panel">
                  <div className="student-exam-copy">
                    <span className="student-brand-chip"><img src="/images/kidstech-logo.png" alt="" /> Kids Tech Global · CBT &amp; Learning</span>
                    <h2>CBT &amp; Examinations</h2>
                    <p>Examinations authorised by your School Admin will appear here when they are scheduled.</p>
                    <button type="button" onClick={() => selectView('cbt')}>View examinations <span aria-hidden="true">→</span></button>
                  </div>
                  <div className="student-exam-art" aria-hidden="true">▤</div>
                </article>
              )}

              {permissions['student.assignments.view'] === true && (
                <section className="student-dashboard-section" aria-labelledby="student-assignments-heading">
                  <div className="student-mini-heading">
                    <div><span className="student-section-eyebrow">STAY ON TRACK</span><h2 id="student-assignments-heading">Assignments</h2></div>
                    <button type="button" onClick={() => selectView('assignments')}>View All <span aria-hidden="true">↗</span></button>
                  </div>
                  <StudentNoticeCard
                    compact
                    title="No assignments available"
                    description="New tasks from your teachers will appear here when they are published."
                    tone="blue"
                    icon="☷"
                  />
                </section>
              )}

              {permissions['student.materials.view'] === true && (
                <StudentNoticeCard
                  title="Learning materials"
                  description="Study guides, lesson notes and resources published for your assigned courses will appear here."
                  tone="lavender"
                  icon="▤"
                  actionLabel="Open materials"
                  onAction={() => selectView('materials')}
                />
              )}
            </div>

            <div className="student-dashboard-column student-dashboard-column--third">
              <section className="student-activity-card">
                <div className="student-card-heading">
                  <div><span className="student-section-eyebrow">YOUR LEARNING</span><h2>Learning Activity</h2><p>Activity summaries will appear as your learning activity is recorded.</p></div>
                  <span aria-hidden="true">◷</span>
                </div>
                <div className="student-empty-chart">
                  <div className="student-chart-line" />
                  <span>There is no activity data to display yet.</span>
                </div>
              </section>

              <div className="student-kpi-grid">
                <article className="student-kpi-card student-kpi-card--mint">
                  <span className="student-kpi-icon" aria-hidden="true">▤</span>
                  <strong>{dashboardLoading ? '—' : dashboardError ? '—' : courses.length}</strong>
                  <span>Assigned courses</span>
                </article>
                <article className="student-kpi-card student-kpi-card--blue">
                  <span className="student-kpi-icon" aria-hidden="true">⌂</span>
                  <strong>{dashboard?.user.schoolName ? '1' : '—'}</strong>
                  <span>Active school</span>
                </article>
              </div>

              <section className="student-activity-card student-progress-card">
                <div className="student-card-heading">
                  <div><span className="student-section-eyebrow">COURSE SUMMARY</span><h2>Your Course Progress</h2></div>
                  <span aria-hidden="true">↗</span>
                </div>
                {dashboardLoading ? (
                  <p>Loading your assigned courses…</p>
                ) : dashboardError ? (
                  <p>Course progress is unavailable because your course data could not be loaded.</p>
                ) : courses.length ? (
                  <div className="student-course-summary">
                    {courses.slice(0, 3).map((course) => (
                      <div className="student-course-summary-row" key={course.id}>
                        <span>{course.name}</span>
                        <small>{course.courseCode || 'Assigned'}</small>
                      </div>
                    ))}
                    <p>Completion percentages will appear when course progress tracking is available.</p>
                  </div>
                ) : (
                  <p>Your assigned courses will appear here after your class course allocation is completed.</p>
                )}
              </section>

              {permissions['student.timetable.view'] === true && (
                <section className="student-activity-card">
                  <div className="student-card-heading">
                    <div><span className="student-section-eyebrow">YOUR SCHEDULE</span><h2>Upcoming Activities</h2></div>
                    <button type="button" onClick={() => selectView('timetable')} aria-label="Open timetable">↗</button>
                  </div>
                  {timetableLoading ? (
                    <div className="student-empty-calendar">Loading your published timetable…</div>
                  ) : timetableError ? (
                    <div className="student-empty-calendar" role="alert">{timetableError}</div>
                  ) : timetableEntries.length ? (
                    <div className="student-upcoming-list">
                      {timetableEntries.slice(0, 3).map((entry) => (
                        <div className="student-timetable-row" key={entry.id}>
                          <strong>{dayName(entry.dayOfWeek)}</strong>
                          <span>{entry.subjectName}</span>
                          <small>{entry.startTime}–{entry.endTime}</small>
                        </div>
                      ))}
                      <button type="button" className="student-inline-action" onClick={() => selectView('timetable')}>Open full timetable →</button>
                    </div>
                  ) : (
                    <div className="student-empty-calendar">Your school has not published a timetable for your class yet.</div>
                  )}
                </section>
              )}
            </div>
          </section>
        )}

        {view !== 'overview' && (
          <section className="student-secondary-view">
            <div className="student-view-heading">
              <div><span className="student-section-eyebrow">STUDENT WORKSPACE</span><h1>{completedView}</h1><p>{viewDescription(view)}</p></div>
              {view === 'settings' && permissions['student.settings.edit'] === true && <button type="button" className="student-dark-button" onClick={() => setNotice('There are no editable account preferences available yet.')}>Save changes</button>}
            </div>

            {view === 'courses' ? (
              <div className="student-profile-grid">
                {dashboardLoading ? <div className="student-activity-card"><h2>Loading assigned courses…</h2></div> : dashboardError ? <div className="student-activity-card"><h2>Courses unavailable</h2><p>{dashboardError}</p></div> : courses.length ? courses.map((course, index) => (
                  <CourseCard
                    key={course.id}
                    title={course.name}
                    description={course.description || 'No course description has been added yet.'}
                    code={course.courseCode}
                    assignedAt={course.assignedAt}
                    tone={(['mint', 'pink', 'lavender'] as const)[index % 3]}
                  />
                )) : <div className="student-activity-card student-empty-state"><h2>No courses assigned yet</h2><p>Your Platform Admin assigns courses through your class. They will appear here when available.</p></div>}
              </div>
            ) : view === 'timetable' ? (
              <section className="student-activity-card">
                {timetableLoading ? (
                  <p>Loading your timetable…</p>
                ) : timetableError ? (
                  <p role="alert">{timetableError}</p>
                ) : timetableEntries.length ? (
                  <div className="student-timetable-list">
                    {timetableEntries.map((entry) => (
                      <article className="student-timetable-card" key={entry.id}>
                        <div className="student-timetable-card__day">{dayName(entry.dayOfWeek)}</div>
                        <div className="student-timetable-card__main">
                          <h2>{entry.subjectName}</h2>
                          <p>{entry.className}{entry.room ? ` · ${entry.room}` : ''}</p>
                          <small>{entry.teacherName}</small>
                        </div>
                        <time>{entry.startTime}–{entry.endTime}</time>
                      </article>
                    ))}
                  </div>
                ) : (
                  <div className="student-empty-state">
                    <span className="student-empty-state-icon">◷</span>
                    <h2>No published timetable yet</h2>
                    <p>Your School Admin will publish your class timetable here when it is ready.</p>
                  </div>
                )}
              </section>
            ) : view === 'results' ? (
              <StudentResultsWorkspace token={session.token} />
            ) : view === 'cbt' ? (
              <StudentCBTWorkspace token={session.token} />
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

const dayName = (dayOfWeek: number) =>
  ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'][dayOfWeek - 1] ?? 'Scheduled day'

const CourseCard = ({ title, description, code, assignedAt, tone }: {
  title: string
  description: string
  code: string
  assignedAt: string
  tone: 'mint' | 'pink' | 'lavender'
}) => (
  <article className={`student-pastel-card student-pastel-card--${tone}`}>
    <div className="student-pastel-top">
      <span className="student-pastel-icon" aria-hidden="true">✧</span>
      <span className="student-pastel-rule" />
      <span className="student-pastel-code">{code || 'COURSE'}</span>
    </div>
    <div className="student-pastel-copy">
      <h3>{title}</h3>
      <p>{description}</p>
      <span className="student-pastel-meta">{formatAssignedDate(assignedAt)}</span>
    </div>
  </article>
)

const CourseLoadingCard = () => (
  <article className="student-pastel-card student-pastel-card--mint student-course-loading" aria-label="Loading courses">
    <span className="student-skeleton student-skeleton--short" />
    <span className="student-skeleton" />
    <span className="student-skeleton student-skeleton--medium" />
  </article>
)

const StudentNoticeCard = ({ title, description, tone, icon = '✧', compact = false, actionLabel, onAction }: {
  title: string
  description: string
  tone: 'mint' | 'pink' | 'lavender' | 'blue'
  icon?: string
  compact?: boolean
  actionLabel?: string
  onAction?: () => void
}) => (
  <article className={`student-notice-card student-notice-card--${tone}${compact ? ' is-compact' : ''}`}>
    <span className="student-notice-icon" aria-hidden="true">{icon}</span>
    <div><h3>{title}</h3><p>{description}</p>{actionLabel && onAction && <button type="button" onClick={onAction}>{actionLabel} <span aria-hidden="true">→</span></button>}</div>
  </article>
)

const formatAssignedDate = (value: string) => {
  if (!value) return 'Assigned to your account'
  const date = new Date(value)
  return Number.isNaN(date.getTime())
    ? 'Assigned to your account'
    : `Assigned ${date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}`
}

const viewDescription = (view: ViewId) => ({
  courses: 'Courses assigned to your student account through your class.',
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
  courses: 'Your Platform Admin assigns courses through your class. Course registration and self-enrolment are not performed from this dashboard.',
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
