import { useEffect, useState } from 'react'
import { Navigate } from 'react-router-dom'
import SharedDashboardShell from '../../components/dashboard/SharedDashboardShell'
import DashboardWelcome from '../../components/dashboard/DashboardWelcome'
import SharedProfilePage from '../../components/dashboard/SharedProfilePage'
import SharedMessagesPage from '../../components/dashboard/SharedMessagesPage'
import ExaminationWorkspace from '../../components/dashboard/ExaminationWorkspace'
import { formatDisplayName } from '../../utils/formatDisplayName'
import type { DashboardNavItem } from '../../components/dashboard/SharedDashboardShell'
import { getTeacherDashboardData } from '../../services/authService'
import type { TeacherDashboardData } from '../../services/authService'
import './TeacherDashboard.css'

const teacherNavItems: DashboardNavItem[] = [
  { id: 'overview', label: 'Overview', icon: 'grid' },
  { id: 'profile', label: 'My profile', icon: 'user-round' },
  { id: 'subjects', label: 'My subjects', icon: 'book-open' },
  { id: 'class', label: 'My class', icon: 'users-round' },
  { id: 'examinations', label: 'Examinations & CBT', icon: 'monitor-check' },
  { id: 'messages', label: 'Messages', icon: 'message-circle' },
]

const TEACHER_NAV_PERMISSIONS: Record<string, string> = {
  overview: 'dashboard.view',
  profile: 'profile.view',
  subjects: 'teacher.subjects.view',
  class: 'teacher.class.view',
  examinations: 'exams.view',
  messages: 'messages.view',
}

const TeacherDashboard = () => {
  const [dashboard, setDashboard] = useState<TeacherDashboardData | null>(null)
  const [loading, setLoading] = useState(true)
  const [authInvalid, setAuthInvalid] = useState(false)
  const [error, setError] = useState('')
  const [activeItem, setActiveItem] = useState('overview')
  const token = sessionStorage.getItem('kidstech.teacher.session')
  const permissions = dashboard?.permissions ?? {}
  const visibleNavItems = teacherNavItems.filter((item) => permissions[TEACHER_NAV_PERMISSIONS[item.id]] === true)

  useEffect(() => {
    if (!token) return
    let active = true

    void getTeacherDashboardData(token)
      .then((data) => {
        if (active) setDashboard(data)
      })
      .catch((cause: unknown) => {
        if (!active) return
        const message = cause instanceof Error ? cause.message : 'Unable to load your teacher workspace.'
        if (/invalid or expired|authentication required|not active or is unavailable/i.test(message)) {
          sessionStorage.removeItem('kidstech.teacher.session')
          sessionStorage.removeItem('kidstech.teacher.session.expiresAt')
          setAuthInvalid(true)
          return
        }
        setError(message)
      })
      .finally(() => {
        if (active) setLoading(false)
      })

    return () => { active = false }
  }, [token])

  const signOut = async () => {
    try {
      if (token) {
        await fetch('/api/platform/teachers/logout', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        })
      }
    } finally {
      sessionStorage.removeItem('kidstech.teacher.session')
      sessionStorage.removeItem('kidstech.teacher.session.expiresAt')
      window.location.replace('/login')
    }
  }

  const navigateToSection = (itemId: string) => {
    if (!visibleNavItems.some((item) => item.id === itemId)) return
    setActiveItem(itemId)
    const sectionId: Record<string, string> = {
      overview: 'teacher-overview',
      profile: 'teacher-profile',
      subjects: 'teacher-subjects',
      class: 'teacher-class',
    }
    if (itemId !== 'messages') {
      document.getElementById(sectionId[itemId] ?? 'teacher-overview')?.scrollIntoView({
        behavior: 'smooth',
        block: 'start',
      })
    }
  }

  if (!token || authInvalid) return <Navigate to="/login" replace />

  const fullName = dashboard
    ? formatDisplayName([dashboard.user.firstName, dashboard.user.lastName].filter(Boolean).join(' '))
    : ''
  const initials = fullName
    .split(/\\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part.charAt(0).toUpperCase())
    .join('') || 'T'

  return (
    <SharedDashboardShell
      roleLabel="Teacher Workspace"
      navItems={visibleNavItems}
      showProfile={permissions['profile.view'] === true}
      activeItem={activeItem}
      onNavigate={navigateToSection}
      initials={initials}
      userName={fullName || 'Teacher'}
      onSignOut={() => void signOut()}
    >
      <div className="teacher-dashboard__content">
        {loading && (
          <div className="teacher-dashboard__loading" role="status">
            Loading your teacher workspace…
          </div>
        )}

        {!loading && (error || !dashboard) && (
          <section className="teacher-dashboard__message">
            <p className="teacher-dashboard__eyebrow">TEACHER PORTAL</p>
            <h1>Workspace unavailable</h1>
            <p role="alert">{error || 'Your teacher profile could not be loaded.'}</p>
            <a href="/login">Return to sign in</a>
          </section>
        )}

        {!loading && dashboard && permissions['messages.view'] === true && activeItem === 'messages' && <SharedMessagesPage role="Teacher" token={token ?? ''} schoolId={dashboard.school?.id ?? ''} currentUserId={dashboard.user.id} canSend={permissions['messages.send'] === true} canManage={permissions['messages.manage'] === true} />}

        {!loading && dashboard && activeItem === 'examinations' && <ExaminationWorkspace token={token ?? ''} role="teacher" />}

        {!loading && dashboard && activeItem !== 'messages' && activeItem !== 'examinations' && (() => {
          const { user, school, assignedSubjects, class: assignedClass, students } = dashboard

          return (
            <>
              <DashboardWelcome
                className="teacher-dashboard__welcome"
                id="teacher-overview"
                eyebrow="TEACHER PORTAL"
                eyebrowClassName="teacher-dashboard__eyebrow"
                title={`Welcome, ${fullName || 'Teacher'}`}
                description="Manage your teaching responsibilities and view your school assignments."
                aside={<span className="teacher-dashboard__account-status"><span aria-hidden="true" /> Active account</span>}
              />

              <section className="teacher-dashboard__overview" aria-label="Teacher overview">
                {permissions['teacher.subjects.view'] === true && <article className="teacher-dashboard__overview-card">
                  <span className="teacher-dashboard__card-label">Assigned subjects</span>
                  <strong>{assignedSubjects.length}</strong>
                  <span>Subjects allocated to you</span>
                </article>}
                {permissions['teacher.class.view'] === true && <>
                  <article className="teacher-dashboard__overview-card">
                    <span className="teacher-dashboard__card-label">Class responsibility</span>
                    <strong>{assignedClass ? '1' : '—'}</strong>
                    <span>{assignedClass ? assignedClass.name : 'No class assigned'}</span>
                  </article>
                  <article className="teacher-dashboard__overview-card">
                    <span className="teacher-dashboard__card-label">Class students</span>
                    <strong>{students.length}</strong>
                    <span>{assignedClass ? 'Active students in your class' : 'Available when a class is assigned'}</span>
                  </article>
                </>}
              </section>

              {permissions['profile.view'] === true && <div id="teacher-profile">
                <SharedProfilePage
                  role="Teacher"
                  name={fullName}
                  initials={initials}
                  description="Your teacher identity and current school assignment."
                  fields={[
                    { label: 'Teacher ID', value: user.teacherId },
                    { label: 'Email address', value: user.email },
                    { label: 'School', value: school?.name ?? 'Not yet assigned' },
                    { label: 'Teaching responsibility', value: user.isClassTeacher ? 'Class Teacher' : 'Subject Teacher' },
                    { label: 'Assigned class', value: assignedClass?.name ?? 'Not assigned' },
                  ]}
                />
              </div>}

              {!school && (
                <section className="teacher-dashboard__notice" role="status">
                  <strong>School assignment pending</strong>
                  <p>Your teacher account is active, but a school has not yet been assigned. The Platform Admin manages school and class assignments. Your school workspace will appear here after assignment.</p>
                </section>
              )}

              {permissions['teacher.subjects.view'] === true && <section className="teacher-dashboard__panel" id="teacher-subjects">
                <div className="teacher-dashboard__section-heading">
                  <div><p className="teacher-dashboard__eyebrow">TEACHING LOAD</p><h2>My assigned subjects</h2></div>
                  <span className="teacher-dashboard__count">{assignedSubjects.length} {assignedSubjects.length === 1 ? 'subject' : 'subjects'}</span>
                </div>
                {assignedSubjects.length ? (
                  <div className="teacher-dashboard__subject-grid">
                    {assignedSubjects.map((subject) => (
                      <article className="teacher-dashboard__subject-card" key={subject.id}>
                        <span className="teacher-dashboard__subject-mark" aria-hidden="true">{subject.name.slice(0, 1).toUpperCase()}</span>
                        <div><h3>{subject.name}</h3><p>{subject.courseName}</p><small>Course code: {subject.courseCode}</small></div>
                      </article>
                    ))}
                  </div>
                ) : (
                  <div className="teacher-dashboard__empty">
                    <h3>No subjects assigned yet</h3>
                    <p>{school ? 'Your School Admin will assign subjects to your teacher account.' : 'Subjects will be listed here after your school and subject assignments are completed.'}</p>
                  </div>
                )}
              </section>}

              {permissions['teacher.class.view'] === true && <section className="teacher-dashboard__panel" id="teacher-class">
                <div className="teacher-dashboard__section-heading">
                  <div><p className="teacher-dashboard__eyebrow">CLASS MANAGEMENT</p><h2>My class and students</h2></div>
                  {assignedClass && <span className="teacher-dashboard__count">{assignedClass.name}</span>}
                </div>
                {assignedClass ? (
                  <>
                    <div className="teacher-dashboard__class-summary">
                      <div><span>Assigned class</span><strong>{assignedClass.name}</strong></div>
                      <div><span>Active students</span><strong>{students.length}</strong></div>
                    </div>
                    {students.length ? (
                      <div className="teacher-dashboard__student-list">
                        {students.map((student, index) => (
                          <article className="teacher-dashboard__student-row" key={student.id}>
                            <span className="teacher-dashboard__student-number">{String(index + 1).padStart(2, '0')}</span>
                            <div><strong>{formatDisplayName(`${student.firstName} ${student.lastName}`)}</strong><span>{student.username}</span></div>
                          </article>
                        ))}
                      </div>
                    ) : (
                      <div className="teacher-dashboard__empty"><h3>No active students in this class</h3><p>Students assigned to this class will appear here.</p></div>
                    )}
                  </>
                ) : (
                  <div className="teacher-dashboard__empty">
                    <h3>No class responsibility assigned</h3>
                    <p>{school ? 'A class can be assigned to you by the Platform Admin when your role is set as Class Teacher.' : 'Class details will appear after your school assignment is completed.'}</p>
                  </div>
                )}
              </section>}
            </>
          )
        })()}
      </div>
    </SharedDashboardShell>
  )
}

export default TeacherDashboard
