import { useEffect, useState } from 'react'
import { Link, Navigate, useParams } from 'react-router-dom'
import './SchoolAdminDashboard.css'
import AcademicManagement from './AcademicManagement'

type DashboardSection =
  | 'Dashboard'
  | 'Teachers'
  | 'Students'
  | 'Academic Management'
  | 'CBT & Exams'
  | 'Reports'
  | 'School Settings'

const navigation: { label: DashboardSection; icon: string; description: string }[] = [
  { label: 'Dashboard', icon: '⌂', description: 'Your school at a glance.' },
  { label: 'Teachers', icon: '♙', description: 'Review teacher applications and manage teaching staff.' },
  { label: 'Students', icon: '♧', description: 'View and manage student accounts.' },
  { label: 'Academic Management', icon: '▤', description: 'Manage classes, courses, subjects and school learning assignments.' },
  { label: 'CBT & Exams', icon: '▣', description: 'Manage examinations, question banks and assessments.' },
  { label: 'Reports', icon: '▥', description: 'Review student progress and school performance.' },
  { label: 'School Settings', icon: '⚙', description: 'Manage your school profile and administrator details.' },
]

const metrics = [
  { label: 'Total teachers', value: '—', note: 'Registered teaching staff', icon: '♙' },
  { label: 'Total students', value: '—', note: 'Student accounts', icon: '♧' },
  { label: 'Active courses', value: '—', note: 'Published courses', icon: '▤' },
  { label: 'Pending applications', value: '—', note: 'Awaiting your review', icon: '◷', highlight: true },
]

type StudentRecord = { id: string; firstName: string; middleName: string | null; lastName: string; username: string; status: string; createdAt: string }

type SchoolAdminProfile = {
  firstName: string
  middleName: string | null
  lastName: string
  role: string
}

const SchoolAdminDashboard = () => {
  const { schoolId: routeSchoolId } = useParams<{ schoolId: string }>()
  const [activeSection, setActiveSection] = useState<DashboardSection>('Dashboard')
  const [menuOpen, setMenuOpen] = useState(false)
  const [administrator, setAdministrator] = useState<SchoolAdminProfile | null>(null)
  const [schoolName, setSchoolName] = useState('')
  const [isAssigned, setIsAssigned] = useState(true)
  const [profileLoading, setProfileLoading] = useState(true)
  const [redirectToLogin, setRedirectToLogin] = useState(false)
  const [profileError, setProfileError] = useState('')
  const [isSigningOut, setIsSigningOut] = useState(false)
  const [students, setStudents] = useState<StudentRecord[]>([])
  const [studentsLoading, setStudentsLoading] = useState(false)
  const [studentsError, setStudentsError] = useState('')
  const [resettingStudentId, setResettingStudentId] = useState('')
  const [issuedReset, setIssuedReset] = useState<{ studentName: string; code: string; expiresInMinutes: number } | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    const loadAdministratorProfile = async () => {
      const token = sessionStorage.getItem('kidstech.school.session')
      if (!token) {
        setRedirectToLogin(true)
        setProfileLoading(false)
        return
      }

      try {
        const headers = {
          Accept: 'application/json',
          Authorization: `Bearer ${token}`,
        }
        const profileResponse = await fetch('/api/auth/me', {
          headers,
          signal: controller.signal,
        })

        if (!profileResponse.ok) {
          if (profileResponse.status === 401 || profileResponse.status === 403) {
            sessionStorage.removeItem('kidstech.school.session')
            sessionStorage.removeItem('kidstech.school.session.expiresAt')
            setRedirectToLogin(true)
            return
          }
          throw new Error('Your administrator profile could not be loaded.')
        }

        const profileData: unknown = await profileResponse.json()
        if (
          typeof profileData !== 'object' || profileData === null || !('user' in profileData) ||
          typeof profileData.user !== 'object' || profileData.user === null ||
          !('firstName' in profileData.user) || typeof profileData.user.firstName !== 'string' ||
          !('lastName' in profileData.user) || typeof profileData.user.lastName !== 'string' ||
          !('role' in profileData.user) || typeof profileData.user.role !== 'string'
        ) {
          throw new Error('The administrator profile response is invalid.')
        }
        if (profileData.user.role !== 'school_admin') {
          sessionStorage.removeItem('kidstech.school.session')
          sessionStorage.removeItem('kidstech.school.session.expiresAt')
          setRedirectToLogin(true)
          return
        }

        setAdministrator({
          firstName: profileData.user.firstName,
          middleName: 'middleName' in profileData.user && typeof profileData.user.middleName === 'string'
            ? profileData.user.middleName
            : null,
          lastName: profileData.user.lastName,
          role: profileData.user.role,
        })

        const assignmentResponse = await fetch('/api/school-admin/assignment', {
          headers,
          signal: controller.signal,
          cache: 'no-store',
        })
        if (!assignmentResponse.ok) throw new Error('Your school assignment status could not be loaded.')
        const assignmentData: unknown = await assignmentResponse.json()
        if (typeof assignmentData !== 'object' || assignmentData === null || !('assigned' in assignmentData) || typeof assignmentData.assigned !== 'boolean') {
          throw new Error('The school assignment response is invalid.')
        }
        setIsAssigned(assignmentData.assigned)
        if (!assignmentData.assigned) return

        const schoolResponse = await fetch('/api/school-admin/school', {
          headers,
          signal: controller.signal,
        })
        if (!schoolResponse.ok) {
          if (schoolResponse.status === 401 || schoolResponse.status === 403) {
            sessionStorage.removeItem('kidstech.school.session')
            sessionStorage.removeItem('kidstech.school.session.expiresAt')
            setRedirectToLogin(true)
            return
          }
          throw new Error('Your school details could not be loaded.')
        }
        const schoolData: unknown = await schoolResponse.json()
        if (
          typeof schoolData !== 'object' || schoolData === null || !('school' in schoolData) ||
          typeof schoolData.school !== 'object' || schoolData.school === null ||
          !('name' in schoolData.school) || typeof schoolData.school.name !== 'string'
        ) {
          throw new Error('The school profile response is invalid.')
        }

        if (routeSchoolId && (!('id' in schoolData.school) || schoolData.school.id !== routeSchoolId)) {
          throw new Error('This URL does not match the school assigned to your administrator account.')
        }
        setSchoolName(schoolData.school.name)
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') return
        setProfileError(error instanceof Error ? error.message : 'Unable to load administrator details.')
      } finally {
        if (!controller.signal.aborted) setProfileLoading(false)
      }
    }

    void loadAdministratorProfile()
    return () => controller.abort()
  }, [routeSchoolId])

  useEffect(() => {
    if (activeSection !== 'Students') return
    const controller = new AbortController()
    const loadStudents = async () => {
      setStudentsLoading(true)
      setStudentsError('')
      const token = sessionStorage.getItem('kidstech.school.session')
      if (!token) { setRedirectToLogin(true); setStudentsLoading(false); return }
      try {
        const response = await fetch('/api/school-admin/students', {
          headers: { Accept: 'application/json', Authorization: 'Bearer ' + token },
          signal: controller.signal,
        })
        if (response.status === 401) { setRedirectToLogin(true); return }
        if (response.status === 403) {
          setStudentsError('The Super Admin has not granted permission to view student accounts.')
          return
        }
        if (!response.ok) throw new Error('Student accounts could not be loaded.')
        const data: unknown = await response.json()
        if (typeof data !== 'object' || data === null || !('students' in data) || !Array.isArray(data.students)) throw new Error('The student list response is invalid.')
        setStudents(data.students.filter((item): item is StudentRecord =>
          typeof item === 'object' && item !== null &&
          'id' in item && typeof item.id === 'string' &&
          'firstName' in item && typeof item.firstName === 'string' &&
          'lastName' in item && typeof item.lastName === 'string' &&
          'username' in item && typeof item.username === 'string' &&
          'status' in item && typeof item.status === 'string' &&
          'createdAt' in item && typeof item.createdAt === 'string' &&
          'middleName' in item && (typeof item.middleName === 'string' || item.middleName === null),
        ))
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') return
        setStudentsError(error instanceof Error ? error.message : 'Unable to load student accounts.')
      } finally {
        if (!controller.signal.aborted) setStudentsLoading(false)
      }
    }
    void loadStudents()
    return () => controller.abort()
  }, [activeSection])

  if (redirectToLogin) {
    return <Navigate to="/login" replace />
  }

  if (profileLoading) {
    return (
      <main className="school-admin__auth-state" aria-live="polite" aria-busy="true">
        <div className="school-admin__auth-card">
          <span className="school-admin__auth-brand" aria-hidden="true">K</span>
          <span className="school-admin__auth-spinner" aria-hidden="true" />
          <h1>Verifying your access</h1>
          <p>Securely loading your school administrator portal.</p>
        </div>
      </main>
    )
  }

  if (profileError) {
    return (
      <main className="school-admin__auth-state" aria-labelledby="school-admin-error-title">
        <section className="school-admin__auth-card" role="alert">
          <span className="school-admin__auth-brand" aria-hidden="true">K</span>
          <h1 id="school-admin-error-title">We could not load your dashboard</h1>
          <p>{profileError}</p>
          <button type="button" onClick={() => window.location.reload()}>
            Try again
          </button>
          <a href="/login">Return to sign in</a>
        </section>
      </main>
    )
  }

  const administratorName = administrator
    ? [administrator.firstName, administrator.middleName, administrator.lastName].filter(Boolean).join(' ')
    : 'School Administrator'
  const administratorInitials = administrator
    ? `${administrator.firstName.charAt(0)}${administrator.lastName.charAt(0)}`.toUpperCase()
    : 'SA'

  const isDashboard = activeSection === 'Dashboard'
  const activeDescription = navigation.find((item) => item.label === activeSection)?.description

  const handleNavigation = (section: DashboardSection) => {
    setActiveSection(section)
    setMenuOpen(false)
  }

  const handleSignOut = async () => {
    if (isSigningOut) return

    setIsSigningOut(true)
    const token = sessionStorage.getItem('kidstech.school.session')

    try {
      if (token) {
        await fetch('/api/auth/logout', {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            Authorization: `Bearer ${token}`,
          },
        })
      }
    } catch {
      // Local credentials are still cleared if the network is unavailable.
    } finally {
      sessionStorage.removeItem('kidstech.school.session')
      sessionStorage.removeItem('kidstech.school.session.expiresAt')
      window.location.replace('/login')
    }
  }

  if (!isAssigned) {
    return (
      <main className="school-admin__auth-state" aria-labelledby="school-admin-unassigned-title">
        <section className="school-admin__auth-card">
          <span className="school-admin__auth-brand" aria-hidden="true">K</span>
          <h1 id="school-admin-unassigned-title">Your School Admin account is active</h1>
          <p>Your account has been approved. The Platform Admin has not connected it to a school yet.</p>
          <p>You can access this dashboard, but school records and management tools remain unavailable until a school is assigned.</p>
          <button type="button" onClick={() => void handleSignOut()} disabled={isSigningOut}>
            {isSigningOut ? 'Signing out…' : 'Sign out'}
          </button>
        </section>
      </main>
    )
  }

  const handleIssueResetCode = async (student: StudentRecord) => {
    if (resettingStudentId) return
    setResettingStudentId(student.id)
    setStudentsError('')
    setIssuedReset(null)
    const token = sessionStorage.getItem('kidstech.school.session')
    try {
      const response = await fetch('/api/school-admin/students/' + student.id + '/password-reset', {
        method: 'POST',
        headers: { Accept: 'application/json', Authorization: 'Bearer ' + token },
      })
      const result: unknown = await response.json()
      if (!response.ok) {
        const message = typeof result === 'object' && result !== null && 'message' in result && typeof result.message === 'string' ? result.message : 'A reset code could not be generated.'
        throw new Error(message)
      }
      if (typeof result !== 'object' || result === null || !('code' in result) || typeof result.code !== 'string') throw new Error('The server did not return a valid reset code.')
      setIssuedReset({
        studentName: [student.firstName, student.middleName, student.lastName].filter(Boolean).join(' '),
        code: result.code,
        expiresInMinutes: 'expiresInMinutes' in result && typeof result.expiresInMinutes === 'number' ? result.expiresInMinutes : 15,
      })
    } catch (error) {
      setStudentsError(error instanceof Error ? error.message : 'A reset code could not be generated.')
    } finally {
      setResettingStudentId('')
    }
  }

  return (
    <div className="school-admin">
      <aside className={`school-admin__sidebar ${menuOpen ? 'school-admin__sidebar--open' : ''}`} aria-label="School administrator navigation">
        <a className="school-admin__brand" href="/" aria-label="Kids Tech Global home">
          <span className="school-admin__brand-mark" aria-hidden="true">K</span>
          <span className="school-admin__brand-copy">
            <strong>Kids Tech</strong>
            <small>GLOBAL</small>
          </span>
        </a>

        <div className="school-admin__school-card">
          <span className="school-admin__school-avatar" aria-hidden="true">{schoolName ? schoolName.split(/\s+/).slice(0, 2).map((word) => word.charAt(0)).join('').toUpperCase() : '—'}</span>
          <span className="school-admin__school-details">
            <small>YOUR SCHOOL</small>
            <strong>{profileLoading ? 'Loading school…' : schoolName || 'School unavailable'}</strong>
          </span>
          <span className="school-admin__school-chevron" aria-hidden="true" />
        </div>

        <nav className="school-admin__nav" aria-label="Main menu">
          <span className="school-admin__nav-label">SCHOOL MANAGEMENT</span>
          {navigation.map((item) => (
            <button
              className={`school-admin__nav-item ${activeSection === item.label ? 'is-active' : ''}`}
              key={item.label}
              type="button"
              onClick={() => handleNavigation(item.label)}
              aria-current={activeSection === item.label ? 'page' : undefined}
            >
              <span className="school-admin__nav-icon" aria-hidden="true">{item.icon}</span>
              <span>{item.label}</span>
              {item.label === 'Teachers' && <span className="school-admin__nav-indicator" aria-label="Teacher applications need review">•</span>}
            </button>
          ))}
        </nav>

        <div className="school-admin__sidebar-bottom">
          <div className="school-admin__help-card">
            <span className="school-admin__help-icon" aria-hidden="true">?</span>
            <div>
              <strong>Need help?</strong>
              <p>Contact the Kids Tech support team.</p>
              <a href="mailto:support@kidstechglobal.com">Get support <span aria-hidden="true">→</span></a>
            </div>
          </div>
          <button
            className="school-admin__signout"
            type="button"
            onClick={() => void handleSignOut()}
            disabled={isSigningOut}
          >
            <span aria-hidden="true">↪</span>
            {isSigningOut ? 'Signing out…' : 'Sign out'}
          </button>
        </div>
      </aside>

      {menuOpen && <button className="school-admin__backdrop" type="button" aria-label="Close navigation menu" onClick={() => setMenuOpen(false)} />}

      <div className="school-admin__workspace">
        <header className="school-admin__topbar">
          <button className="school-admin__menu-toggle" type="button" aria-label="Open navigation menu" aria-expanded={menuOpen} onClick={() => setMenuOpen((open) => !open)}>
            <span />
            <span />
            <span />
          </button>
          <div className="school-admin__breadcrumb">
            <span>School portal</span>
            <span aria-hidden="true">/</span>
            <strong>{activeSection}</strong>
          </div>
          <div className="school-admin__topbar-actions">
            <button className="school-admin__notification" type="button" aria-label="Notifications">
              <span aria-hidden="true">♧</span>
              <i />
            </button>
            <span className="school-admin__topbar-divider" />
            <div className="school-admin__profile">
              <span className="school-admin__profile-avatar">{administratorInitials}</span>
              <span className="school-admin__profile-copy">
                <strong>{profileLoading ? 'Loading profile…' : administratorName}</strong>
                <small>{schoolName || 'School administrator'}</small>
              </span>
              <span className="school-admin__profile-chevron" aria-hidden="true" />
            </div>
          </div>
        </header>

        <main className="school-admin__main">
          {isDashboard ? (
            <>
              <section className="school-admin__welcome" aria-labelledby="school-admin-title">
                <div>
                  <p className="school-admin__eyebrow">SCHOOL OVERVIEW</p>
                  <h1 id="school-admin-title">Good day, {administrator?.firstName || 'Administrator'} <span aria-hidden="true">✦</span></h1>
                  <p>Here is what is happening at your school today.</p>
                </div>
                <div className="school-admin__date-chip">
                  <span aria-hidden="true">▦</span>
                  School dashboard
                </div>
              </section>

              <section className="school-admin__metrics" aria-label="School statistics">
                {metrics.map((metric) => (
                  <article className={`school-admin__metric ${metric.highlight ? 'school-admin__metric--highlight' : ''}`} key={metric.label}>
                    <div className="school-admin__metric-top">
                      <span>{metric.label}</span>
                      <span className="school-admin__metric-icon" aria-hidden="true">{metric.icon}</span>
                    </div>
                    <strong className="school-admin__metric-value">{metric.value}</strong>
                    <small>{metric.note}</small>
                  </article>
                ))}
              </section>

              <section className="school-admin__content-grid">
                <article className="school-admin__panel school-admin__applications" aria-labelledby="applications-title">
                  <div className="school-admin__panel-heading">
                    <div>
                      <h2 id="applications-title">Teacher applications</h2>
                      <p>Review staff applications submitted to your school.</p>
                    </div>
                    <button type="button" className="school-admin__text-action" onClick={() => handleNavigation('Teachers')}>View teachers <span aria-hidden="true">→</span></button>
                  </div>
                  <div className="school-admin__empty-state">
                    <span className="school-admin__empty-icon" aria-hidden="true">♙</span>
                    <strong>Applications will appear here</strong>
                    <p>New teacher applications awaiting your approval will be listed in this section.</p>
                    <button type="button" onClick={() => handleNavigation('Teachers')}>Go to teacher management</button>
                  </div>
                </article>

                <article className="school-admin__panel school-admin__quick-actions" aria-labelledby="quick-actions-title">
                  <div className="school-admin__panel-heading">
                    <div>
                      <h2 id="quick-actions-title">Quick actions</h2>
                      <p>Common school management tasks.</p>
                    </div>
                  </div>
                  <div className="school-admin__action-list">
                    <button type="button" onClick={() => handleNavigation('Teachers')}>
                      <span className="school-admin__action-icon school-admin__action-icon--green" aria-hidden="true">♙</span>
                      <span><strong>Review teachers</strong><small>Approve or manage staff</small></span>
                      <span className="school-admin__action-arrow" aria-hidden="true">→</span>
                    </button>
                    <button type="button" onClick={() => handleNavigation('Students')}>
                      <span className="school-admin__action-icon school-admin__action-icon--amber" aria-hidden="true">♧</span>
                      <span><strong>Manage students</strong><small>View student accounts</small></span>
                      <span className="school-admin__action-arrow" aria-hidden="true">→</span>
                    </button>
                    <button type="button" onClick={() => handleNavigation('Academic Management')}>
                      <span className="school-admin__action-icon school-admin__action-icon--blue" aria-hidden="true">▤</span>
                      <span><strong>Manage courses</strong><small>Organise learning content</small></span>
                      <span className="school-admin__action-arrow" aria-hidden="true">→</span>
                    </button>
                    <button type="button" onClick={() => handleNavigation('School Settings')}>
                      <span className="school-admin__action-icon school-admin__action-icon--purple" aria-hidden="true">⚙</span>
                      <span><strong>School settings</strong><small>Update school information</small></span>
                      <span className="school-admin__action-arrow" aria-hidden="true">→</span>
                    </button>
                  </div>
                </article>
              </section>

              <section className="school-admin__panel school-admin__students-panel" aria-labelledby="students-title">
                <div className="school-admin__panel-heading">
                  <div>
                    <h2 id="students-title">Recently added students</h2>
                    <p>New student accounts registered at your school.</p>
                  </div>
                  <button type="button" className="school-admin__text-action" onClick={() => handleNavigation('Students')}>View students <span aria-hidden="true">→</span></button>
                </div>
                <div className="school-admin__table-empty">Student records will appear here when connected to your school database.</div>
              </section>
            </>
          ) : activeSection === 'Academic Management' ? (
            <AcademicManagement />
          ) : activeSection === 'Students' ? (
            <section className="school-admin__students-management" aria-labelledby="students-management-title">
              <div className="school-admin__welcome">
                <div>
                  <p className="school-admin__eyebrow">SCHOOL MANAGEMENT</p>
                  <h1 id="students-management-title">Student accounts</h1>
                  <p>View students registered at your school and issue one-time password reset codes.</p>
                </div>
              </div>
              {issuedReset && (
                <aside className="school-admin__reset-code" aria-live="polite">
                  <div>
                    <strong>Reset code for {issuedReset.studentName}</strong>
                    <p>Give this code directly to the student. It expires in {issuedReset.expiresInMinutes} minutes and works only once.</p>
                  </div>
                  <output aria-label="One-time password reset code">{issuedReset.code}</output>
                  <button type="button" onClick={() => setIssuedReset(null)}>Hide code</button>
                </aside>
              )}
              {studentsError && <p className="school-admin__students-error" role="alert">{studentsError}</p>}
              <section className="school-admin__panel" aria-label="Student account list">
                <div className="school-admin__panel-heading">
                  <div><h2>Registered students</h2><p>{students.length} student account{students.length === 1 ? '' : 's'} found in this school.</p></div>
                </div>
                {studentsLoading ? (
                  <p className="school-admin__students-loading" role="status">Loading student accounts…</p>
                ) : students.length === 0 ? (
                  <p className="school-admin__table-empty">No student accounts were found for this school.</p>
                ) : (
                  <div className="school-admin__students-table-wrap">
                    <table className="school-admin__students-table">
                      <thead><tr><th scope="col">Student</th><th scope="col">Username</th><th scope="col">Status</th><th scope="col">Password recovery</th></tr></thead>
                      <tbody>{students.map((student) => (
                        <tr key={student.id}>
                          <td><Link className="school-admin__student-detail-link" to={`/students/${student.id}`}>{[student.firstName, student.middleName, student.lastName].filter(Boolean).join(' ')}</Link></td>
                          <td>{student.username}</td>
                          <td><span className={'school-admin__student-status school-admin__student-status--' + student.status}>{student.status.replaceAll('_', ' ')}</span></td>
                          <td><button className="school-admin__reset-button" type="button" onClick={() => void handleIssueResetCode(student)} disabled={student.status !== 'active' || Boolean(resettingStudentId)}>{resettingStudentId === student.id ? 'Generating…' : 'Generate reset code'}</button></td>
                        </tr>
                      ))}</tbody>
                    </table>
                  </div>
                )}
              </section>
              <p className="school-admin__reset-guidance">Only issue a reset code after confirming the student's identity. Generating a new code immediately invalidates any earlier code for that student.</p>
            </section>
          ) : (
            <section className="school-admin__section-placeholder" aria-labelledby="section-title">
              <p className="school-admin__eyebrow">SCHOOL MANAGEMENT</p>
              <h1 id="section-title">{activeSection}</h1>
              <p>{activeDescription}</p>
              <div className="school-admin__placeholder-card">
                <span aria-hidden="true">✦</span>
                <h2>This section is being prepared</h2>
                <p>Its tools and school data will be added in the next implementation stage.</p>
                <button type="button" onClick={() => handleNavigation('Dashboard')}>Return to dashboard</button>
              </div>
            </section>
          )}
          {profileError && <p className="school-admin__profile-error" role="alert">{profileError}</p>}
          <footer className="school-admin__footer">
            <span>© {new Date().getFullYear()} Kids Tech Global</span>
            <span>School administration portal</span>
          </footer>
        </main>
      </div>
    </div>
  )
}

export default SchoolAdminDashboard
