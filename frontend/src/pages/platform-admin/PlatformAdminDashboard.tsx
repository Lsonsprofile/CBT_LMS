import { useEffect, useState } from 'react'
import { Navigate, useSearchParams } from 'react-router-dom'
import './PlatformAdminDashboard.css'
import TeacherManagement from './TeacherManagement'

type AdminProfile = { id: string; username: string; email: string | null }
type PlatformStatistics = { total_schools: number; active_schools: number; total_students: number; total_teachers: number; pending_school_admin_applications: number }
type SchoolStatus = 'suspended' | 'active' | 'deactivated'
type School = {
  id: string
  name: string
  schoolCode: string
  registrationEnabled: boolean
  status: SchoolStatus
  createdAt: string
}
const SCHOOL_ADMIN_PERMISSIONS = [
  { key: 'viewDashboard', label: 'View dashboard' },
  { key: 'viewStudents', label: 'View students' },
  { key: 'registerStudents', label: 'Register students' },
  { key: 'editStudents', label: 'Edit student records' },
  { key: 'deleteStudents', label: 'Delete student records' },
  { key: 'resetStudentPasswords', label: 'Reset student passwords' },
  { key: 'viewTeachers', label: 'View teachers' },
  { key: 'approveTeachers', label: 'Approve teachers' },
  { key: 'rejectTeachers', label: 'Reject teachers' },
  { key: 'manageClasses', label: 'Manage classes' },
  { key: 'manageExaminations', label: 'Manage examinations' },
  { key: 'viewResults', label: 'View results' },
  { key: 'manageSchoolSettings', label: 'Manage school settings' },
] as const

type SchoolAdminPermissionKey = typeof SCHOOL_ADMIN_PERMISSIONS[number]['key']
type SchoolAdminPermissionSet = Record<SchoolAdminPermissionKey, boolean>
const EMPTY_SCHOOL_ADMIN_PERMISSIONS: SchoolAdminPermissionSet = {
  viewDashboard: false, viewStudents: false, registerStudents: false,
  editStudents: false, deleteStudents: false, resetStudentPasswords: false,
  viewTeachers: false, approveTeachers: false, rejectTeachers: false,
  manageClasses: false, manageExaminations: false, viewResults: false,
  manageSchoolSettings: false,
}

type SchoolAdminApplication = {
  user_id: string
  status: 'pending_approval' | 'approved'
  school_id: string | null
  school_name: string | null
  first_name: string
  middle_name: string | null
  last_name: string
  email: string
  phone_number: string | null
  submitted_at: string
  applicationDetails?: {
    country: string
    state: string
    city: string
    address: string
    postalCode: string
    website: string | null
    gender: string
    jobTitle: string
    alternateMobileNumber: string
  } | null
}
const DEFAULT_SCHOOLS_PAGE_SIZE = 25
const SCHOOL_PAGE_SIZES = [25, 50, 100] as const
const SCHOOL_STATUSES: SchoolStatus[] = ['suspended', 'active', 'deactivated']
type Section =
  | 'Dashboard' | 'Schools' | 'Subscriptions' | 'Payments' | 'Users'
  | 'Administrators' | 'School Admin Applications' | 'Teachers' | 'Courses' | 'Question Bank' | 'CBT & Examinations'
  | 'Analytics' | 'Examination Analytics' | 'Audit Logs'
  | 'Notifications' | 'Support' | 'Platform Settings'

const navigation: { group: string; items: { label: Section; icon: string; available?: boolean }[] }[] = [
  { group: 'OVERVIEW', items: [{ label: 'Dashboard', icon: '⌂' }] },
  { group: 'PLATFORM MANAGEMENT', items: [{ label: 'Schools', icon: '▦' }, { label: 'Subscriptions', icon: '◇', available: false }, { label: 'Payments', icon: '＄', available: false }] },
  { group: 'USER MANAGEMENT', items: [{ label: 'Users', icon: '♙' }, { label: 'Administrators', icon: '♧' }, { label: 'School Admin Applications', icon: '✓' }, { label: 'Teachers', icon: '♧' }] },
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
  const [statistics, setStatistics] = useState<PlatformStatistics | null>(null)
  const [statisticsLoading, setStatisticsLoading] = useState(false)
  const [statisticsError, setStatisticsError] = useState('')
  const [schools, setSchools] = useState<School[]>([])
  const [visibleSchoolCodes, setVisibleSchoolCodes] = useState<Record<string, boolean>>({})
  const [schoolsTotal, setSchoolsTotal] = useState(0)
  const [schoolsLoading, setSchoolsLoading] = useState(false)
  const [schoolsError, setSchoolsError] = useState('')
  const [searchParams, setSearchParams] = useSearchParams()
  const [schoolsReload, setSchoolsReload] = useState(0)
  const [schoolActionError, setSchoolActionError] = useState('')
  const [schoolAdminApplications, setSchoolAdminApplications] = useState<SchoolAdminApplication[]>([])
  const [applicationSchools, setApplicationSchools] = useState<School[]>([])
  const [applicationAssignments, setApplicationAssignments] = useState<Record<string, { schoolId: string; permissions: SchoolAdminPermissionSet }>>({})
  const [applicationsLoading, setApplicationsLoading] = useState(false)
  const [applicationsError, setApplicationsError] = useState('')
  const [applicationsReload, setApplicationsReload] = useState(0)
  const [applicationsNotice, setApplicationsNotice] = useState('')
  const [reviewingApplicationId, setReviewingApplicationId] = useState<string | null>(null)
  const schoolSearch = searchParams.get('q') ?? ''
  const requestedStatus = searchParams.get('status')
  const schoolStatus: 'all' | SchoolStatus = SCHOOL_STATUSES.includes(requestedStatus as SchoolStatus)
    ? requestedStatus as SchoolStatus
    : 'all'
  const requestedPage = Number(searchParams.get('page') ?? '1')
  const schoolsPage = Number.isInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1
  const requestedLimit = Number(searchParams.get('limit') ?? DEFAULT_SCHOOLS_PAGE_SIZE)
  const schoolsPageSize = SCHOOL_PAGE_SIZES.includes(requestedLimit as typeof SCHOOL_PAGE_SIZES[number])
    ? requestedLimit
    : DEFAULT_SCHOOLS_PAGE_SIZE

  const updateSchoolQuery = (updates: { q?: string; status?: 'all' | SchoolStatus; page?: number; limit?: number }) => {
    setSearchParams((current) => {
      const next = new URLSearchParams(current)
      if (updates.q !== undefined) {
        if (updates.q.trim()) next.set('q', updates.q)
        else next.delete('q')
      }
      if (updates.status !== undefined) {
        if (updates.status === 'all') next.delete('status')
        else next.set('status', updates.status)
      }
      if (updates.page !== undefined) {
        if (updates.page <= 1) next.delete('page')
        else next.set('page', String(updates.page))
      }
      if (updates.limit !== undefined) {
        if (updates.limit === DEFAULT_SCHOOLS_PAGE_SIZE) next.delete('limit')
        else next.set('limit', String(updates.limit))
      }
      return next
    }, { replace: updates.q !== undefined })
  }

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
          !('username' in result.admin) || typeof result.admin.username !== 'string' ||
          !('email' in result.admin) || (result.admin.email !== null && typeof result.admin.email !== 'string')
        ) throw new Error('The platform administrator profile response is invalid.')

        setAdmin({ id: result.admin.id, username: result.admin.username, email: result.admin.email })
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

  useEffect(() => {
    if (activeSection !== 'Dashboard') return
    const controller = new AbortController()
    const loadStatistics = async () => {
      setStatisticsLoading(true)
      setStatisticsError('')
      const token = sessionStorage.getItem('kidstech.platform.session')
      if (!token) { setRedirect(true); setStatisticsLoading(false); return }
      try {
        const response = await fetch('/api/platform/statistics', {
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
        if (!response.ok) throw new Error('Platform statistics could not be loaded.')
        const result: unknown = await response.json()
        if (typeof result !== 'object' || result === null || !('statistics' in result) || typeof result.statistics !== 'object' || result.statistics === null) throw new Error('The platform statistics response is invalid.')
        const values = result.statistics as Record<string, unknown>
        const keys = ['total_schools', 'active_schools', 'total_students', 'total_teachers', 'pending_school_admin_applications']
        if (keys.some((key) => typeof values[key] !== 'number' || !Number.isInteger(values[key]) || (values[key] as number) < 0)) throw new Error('The platform statistics contain invalid values.')
        setStatistics(values as PlatformStatistics)
      } catch (cause) {
        if (cause instanceof Error && cause.name === 'AbortError') return
        setStatisticsError(cause instanceof Error ? cause.message : 'Unable to load platform statistics.')
      } finally {
        if (!controller.signal.aborted) setStatisticsLoading(false)
      }
    }
    void loadStatistics()
    return () => controller.abort()
  }, [activeSection])

  useEffect(() => {
    if (activeSection !== 'Schools') return

    const controller = new AbortController()
    const loadSchools = async () => {
      setSchoolsLoading(true)
      setSchoolsError('')

      const token = sessionStorage.getItem('kidstech.platform.session')
      if (!token) {
        setRedirect(true)
        setSchoolsLoading(false)
        return
      }

      const params = new URLSearchParams({
        limit: String(schoolsPageSize),
        offset: String((schoolsPage - 1) * schoolsPageSize),
      })
      if (schoolStatus !== 'all') params.set('status', schoolStatus)
      if (schoolSearch.trim()) params.set('q', schoolSearch.trim())

      try {
        const response = await fetch(`/api/platform/schools?${params.toString()}`, {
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
        if (!response.ok) {
          throw new Error('Schools could not be loaded. Please try again.')
        }

        const result: unknown = await response.json()
        if (
          typeof result !== 'object' || result === null ||
          !('schools' in result) || !Array.isArray(result.schools) ||
          !('pagination' in result) || typeof result.pagination !== 'object' ||
          result.pagination === null || !('total' in result.pagination) ||
          typeof result.pagination.total !== 'number'
        ) {
          throw new Error('The schools response from the server is invalid.')
        }

        setSchools(result.schools as School[])
        setSchoolsTotal(result.pagination.total)
      } catch (cause) {
        if (cause instanceof Error && cause.name === 'AbortError') return
        setSchoolsError(cause instanceof Error ? cause.message : 'Unable to load schools.')
      } finally {
        if (!controller.signal.aborted) setSchoolsLoading(false)
      }
    }

    const searchDelay = window.setTimeout(() => void loadSchools(), 250)
    return () => {
      window.clearTimeout(searchDelay)
      controller.abort()
    }
  }, [activeSection, schoolSearch, schoolStatus, schoolsPage, schoolsPageSize, schoolsReload])

  useEffect(() => {
    if (activeSection !== 'School Admin Applications') return

    const controller = new AbortController()
    const loadApplications = async () => {
      setApplicationsLoading(true)
      setApplicationsError('')

      const token = sessionStorage.getItem('kidstech.platform.session')
      if (!token) {
        setRedirect(true)
        setApplicationsLoading(false)
        return
      }

      try {
        const [response, schoolsResponse] = await Promise.all([
          fetch('/api/platform/school-admin-applications', {
            headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
            signal: controller.signal,
            cache: 'no-store',
          }),
          fetch('/api/platform/schools?limit=100&offset=0&status=active', {
            headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
            signal: controller.signal,
            cache: 'no-store',
          }),
        ])

        if (response.status === 401 || response.status === 403 || schoolsResponse.status === 401 || schoolsResponse.status === 403) {
          sessionStorage.removeItem('kidstech.platform.session')
          sessionStorage.removeItem('kidstech.platform.session.expiresAt')
          setRedirect(true)
          return
        }
        if (!response.ok) {
          throw new Error('School Admin applications could not be loaded. Please try again.')
        }

        if (!schoolsResponse.ok) throw new Error('Available schools could not be loaded for administrator assignment.')
        const [result, schoolResult]: [unknown, unknown] = await Promise.all([response.json(), schoolsResponse.json()])
        if (
          typeof result !== 'object' || result === null ||
          !('applications' in result) || !Array.isArray(result.applications) ||
          typeof schoolResult !== 'object' || schoolResult === null ||
          !('schools' in schoolResult) || !Array.isArray(schoolResult.schools)
        ) {
          throw new Error('The School Admin applications or school list response is invalid.')
        }

        setSchoolAdminApplications(result.applications as SchoolAdminApplication[])
        setApplicationSchools((schoolResult.schools as School[]).filter((school) => school.status === 'active'))
      } catch (cause) {
        if (cause instanceof Error && cause.name === 'AbortError') return
        setApplicationsError(cause instanceof Error ? cause.message : 'Unable to load applications.')
      } finally {
        if (!controller.signal.aborted) setApplicationsLoading(false)
      }
    }

    void loadApplications()
    return () => controller.abort()
  }, [activeSection, applicationsReload])

  const updateApplicationAssignment = (
    applicationId: string,
    update: Partial<{ schoolId: string; permissions: SchoolAdminPermissionSet }>,
  ) => {
    setApplicationAssignments((current) => {
      const previous = current[applicationId] ?? {
        schoolId: '',
        permissions: { ...EMPTY_SCHOOL_ADMIN_PERMISSIONS },
      }
      return { ...current, [applicationId]: { ...previous, ...update } }
    })
  }

  const reviewSchoolAdminApplication = async (application: SchoolAdminApplication, action: 'approve' | 'reject') => {
    let rejectionReason: string | undefined
    const assignment = applicationAssignments[application.user_id]
    if (action === 'approve' && application.status === 'approved' && (!assignment?.schoolId || !assignment.permissions)) {
      setApplicationsError('Select an active school and grant permissions before assigning this administrator.')
      return
    }
    if (action === 'reject') {
      const enteredReason = window.prompt('Enter a rejection reason (optional):')
      if (enteredReason === null) return
      rejectionReason = enteredReason.trim() || undefined
    }

    const token = sessionStorage.getItem('kidstech.platform.session')
    if (!token) {
      setRedirect(true)
      return
    }

    setReviewingApplicationId(application.user_id)
    setApplicationsError('')
    setApplicationsNotice('')

    try {
      const isAssignment = action === 'approve' && application.status === 'approved'
      const response = await fetch(
        isAssignment
          ? `/api/platform/school-admin-applications/${application.user_id}/assignment`
          : `/api/platform/school-admin-applications/${application.user_id}/review`,
        {
          method: isAssignment ? 'PATCH' : 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(isAssignment
            ? { schoolId: assignment?.schoolId, permissions: assignment?.permissions }
            : { action, ...(action === 'reject' && rejectionReason ? { rejectionReason } : {}) }),
        },
      )

      const result: unknown = await response.json()
      if (response.status === 401 || response.status === 403) {
        sessionStorage.removeItem('kidstech.platform.session')
        sessionStorage.removeItem('kidstech.platform.session.expiresAt')
        setRedirect(true)
        return
      }
      if (!response.ok) {
        const message = typeof result === 'object' && result !== null && 'message' in result
          ? String(result.message)
          : 'The application review could not be completed.'
        throw new Error(message)
      }

      setApplicationsNotice(action === 'approve'
        ? isAssignment
          ? `${application.first_name} ${application.last_name} has been connected to the selected school. They must sign in again.`
          : `${application.first_name} ${application.last_name}'s application was approved and a login account was created. School assignment is pending.`
        : `${application.first_name} ${application.last_name}'s application was rejected.`)
      setApplicationsReload((count) => count + 1)
    } catch (cause) {
      setApplicationsError(cause instanceof Error ? cause.message : 'The application review could not be completed.')
    } finally {
      setReviewingApplicationId(null)
    }
  }

  const createSchool = async () => {
    const name = window.prompt('Enter the official school name:')
    if (!name?.trim()) return
    const token = sessionStorage.getItem('kidstech.platform.session')
    if (!token) { setRedirect(true); return }
    try {
      const response = await fetch('/api/platform/schools', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ name: name.trim() }),
      })
      const result: unknown = await response.json()
      if (!response.ok) throw new Error(typeof result === 'object' && result !== null && 'message' in result ? String(result.message) : 'School could not be created.')
      const schoolCode = typeof result === 'object' && result !== null
        && 'school' in result && typeof result.school === 'object' && result.school !== null
        && 'schoolCode' in result.school && typeof result.school.schoolCode === 'string'
        ? result.school.schoolCode
        : null
      setSchoolActionError('')
      if (schoolCode) window.alert(`School created. Registration code: ${schoolCode}`)
      setSchoolsReload((count) => count + 1)
    } catch (cause) {
      setSchoolActionError(cause instanceof Error ? cause.message : 'School could not be created.')
    }
  }

  const changeSchoolStatus = async (schoolId: string, status: SchoolStatus) => {
    const token = sessionStorage.getItem('kidstech.platform.session')
    if (!token) { setRedirect(true); return }
    try {
      const response = await fetch(`/api/platform/schools/${schoolId}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ status }),
      })
      const result: unknown = await response.json()
      if (!response.ok) throw new Error(typeof result === 'object' && result !== null && 'message' in result ? String(result.message) : 'School status could not be changed.')
      setSchoolActionError('')
      setSchoolsReload((count) => count + 1)
    } catch (cause) {
      setSchoolActionError(cause instanceof Error ? cause.message : 'School status could not be changed.')
    }
  }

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
      window.location.replace('/ktg-control-room')
    }
  }

  if (redirect) return <Navigate to="/ktg-control-room" replace />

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
          {error && <a href="/ktg-control-room">Return to sign in</a>}
        </section>
      </main>
    )
  }

  const displayName = admin?.username.replace(/[._-]+/g, ' ') || 'Platform Administrator'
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
                  onClick={() => {
                    setActiveSection(item.label)
                    setMenuOpen(false)
                  }}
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
            <span className="platform-admin__avatar" aria-hidden="true">{admin?.username.slice(0, 1).toUpperCase() || 'A'}</span>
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

              <section className="platform-admin__metrics" aria-label="Platform totals" aria-live="polite">
                {[
                  { label: 'Total Schools', icon: '▦', value: statistics?.total_schools },
                  { label: 'Active Schools', icon: '✓', value: statistics?.active_schools },
                  { label: 'Total Students', icon: '♙', value: statistics?.total_students },
                  { label: 'Total Teachers', icon: '♧', value: statistics?.total_teachers },
                  { label: 'Pending School Admins', icon: '◷', value: statistics?.pending_school_admin_applications },
                ].map((metric) => <article className="platform-admin__metric" key={metric.label}><div><span>{metric.label}</span><span aria-hidden="true">{metric.icon}</span></div><strong>{statisticsLoading ? '…' : metric.value?.toLocaleString() ?? '—'}</strong><small>{statisticsError || (statistics ? 'Live platform count' : 'Statistics unavailable')}</small></article>)}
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

              <section className="platform-admin__panel"><div className="platform-admin__section-heading"><div><h2>Recent platform activity</h2><p>Latest administrative events across the platform.</p></div><button type="button" onClick={() => setActiveSection('Audit Logs')}>View audit logs →</button></div><div className="platform-admin__table-wrap"><table><thead><tr><th>Activity</th><th>User or school</th><th>Date & time</th><th>Status</th><th>Action</th></tr></thead><tbody><tr><td colSpan={6}>Activity records will appear when the audit log endpoint is connected.</td></tr></tbody></table></div></section>

              <section className="platform-admin__overview-grid">
                {[
                  ['Schools overview', 'Recently registered schools and their account status.', 'Schools'],
                  ['User overview', 'Recent student, teacher and school administrator registrations.', 'Users'],
                  ['Academic overview', 'Courses, question bank and published examinations.', 'Courses'],
                  ['Support overview', 'New, open, in-progress and resolved support requests.', 'Support'],
                ].map(([heading, description, section]) => <article className="platform-admin__panel" key={heading}><div className="platform-admin__section-heading"><div><h2>{heading}</h2><p>{description}</p></div><button type="button" onClick={() => setActiveSection(section as Section)}>View →</button></div><p className="platform-admin__not-connected">Data will display when the relevant platform service is available.</p></article>)}
              </section>
            </>
          ) : activeSection === 'Schools' ? (
            <section className="platform-admin__schools" aria-labelledby="schools-title">
              <div className="platform-admin__schools-heading">
                <div>
                  <p className="platform-admin__eyebrow">PLATFORM MANAGEMENT</p>
                  <h1 id="schools-title">Schools Management</h1>
                  <p>Kids Tech creates schools as Suspended and activates them when ready.</p>
                </div>
                <div className="platform-admin__schools-total">
                  <span>Total matching schools</span>
                  <strong>{schoolsTotal.toLocaleString()}</strong>
                </div>
                <button type="button" onClick={() => void createSchool()}>Create school</button>
              </div>

              <section className="platform-admin__panel" aria-label="School directory">
                <div className="platform-admin__schools-toolbar">
                  <label className="platform-admin__school-search">
                    <span>Search schools</span>
                    <input
                      type="search"
                      value={schoolSearch}
                      onChange={(event) => updateSchoolQuery({ q: event.target.value, page: 1 })}
                      placeholder="Search by school name or slug"
                    />
                  </label>
                  <label className="platform-admin__school-filter">
                    <span>School status</span>
                    <select
                      value={schoolStatus}
                      onChange={(event) => updateSchoolQuery({ status: event.target.value as 'all' | SchoolStatus, page: 1 })}
                    >
                      <option value="all">All schools</option>
                      <option value="suspended">Suspended</option>
                      <option value="active">Active</option>
                      <option value="deactivated">Deactivated</option>
                    </select>
                  </label>
                  <label className="platform-admin__school-filter">
                    <span>Rows per page</span>
                    <select
                      value={schoolsPageSize}
                      onChange={(event) => updateSchoolQuery({ limit: Number(event.target.value), page: 1 })}
                    >
                      {SCHOOL_PAGE_SIZES.map((size) => <option key={size} value={size}>{size} per page</option>)}
                    </select>
                  </label>
                </div>

                {schoolActionError && <div className="platform-admin__schools-message is-error" role="alert"><p>{schoolActionError}</p></div>}
                {schoolsError && (
                  <div className="platform-admin__schools-message is-error" role="alert">
                    <p>{schoolsError}</p>
                    <button type="button" onClick={() => setSchoolsReload((count) => count + 1)}>Try again</button>
                  </div>
                )}

                <div className="platform-admin__table-wrap platform-admin__schools-table">
                  <table>
                    <thead>
                      <tr>
                        <th scope="col">Applicant school details & assignment</th>
                        <th scope="col">Registration code</th>
                        <th scope="col">School status</th>
                        <th scope="col">Student registration</th>
                        <th scope="col">Date registered</th>
                        <th scope="col">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {schoolsLoading ? (
                        <tr><td colSpan={6} className="platform-admin__schools-empty">Loading schools…</td></tr>
                      ) : schoolsError ? (
                        <tr><td colSpan={6} className="platform-admin__schools-empty">School records are unavailable.</td></tr>
                      ) : schools.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="platform-admin__schools-empty">
                            {schoolStatus === 'suspended'
                              ? 'No suspended schools match these search criteria.'
                              : schoolStatus === 'active'
                                ? 'No active schools match these search criteria.'
                                : schoolStatus === 'deactivated'
                                  ? 'No deactivated schools match these search criteria.'
                                  : 'No schools match these search criteria.'}
                          </td>
                        </tr>
                      ) : schools.map((school) => (
                        <tr key={school.id}>
                          <td><strong className="platform-admin__school-name">{school.name}</strong></td>
                          <td>
                            <div className="platform-admin__school-code">
                              <code>{visibleSchoolCodes[school.id] ? school.schoolCode : '••••••'}</code>
                              <button
                                type="button"
                                className="platform-admin__school-code-toggle"
                                aria-label={visibleSchoolCodes[school.id] ? 'Hide school registration code' : 'Show school registration code'}
                                title={visibleSchoolCodes[school.id] ? 'Hide code' : 'Show code'}
                                onClick={() => setVisibleSchoolCodes((current) => ({
                                  ...current,
                                  [school.id]: !current[school.id],
                                }))}
                              >
                                {visibleSchoolCodes[school.id] ? (
                                  <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                                    <path d="M3 3l18 18" />
                                    <path d="M10.6 10.6a2 2 0 0 0 2.8 2.8" />
                                    <path d="M9.9 5.2A10.8 10.8 0 0 1 12 5c5 0 8.5 4.5 9.5 7-.4 1-1.2 2.1-2.3 3.1" />
                                    <path d="M6.2 6.2C3.8 7.7 2.5 10 2 12c1 2.5 4.5 7 10 7 1.1 0 2.1-.2 3-.5" />
                                  </svg>
                                ) : (
                                  <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                                    <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
                                    <circle cx="12" cy="12" r="3" />
                                  </svg>
                                )}
                              </button>
                            </div>
                          </td>
                          <td><span className={`platform-admin__status platform-admin__status--${school.status}`}>{school.status}</span></td>
                          <td><span className={`platform-admin__registration ${school.registrationEnabled ? 'is-enabled' : 'is-disabled'}`}>{school.registrationEnabled ? 'Enabled' : 'Disabled'}</span></td>
                          <td>{new Date(school.createdAt).toLocaleDateString()}</td>
                          <td>{school.status === 'active' ? <button type="button" onClick={() => void changeSchoolStatus(school.id, 'suspended')}>Suspend</button> : school.status === 'suspended' ? <button type="button" onClick={() => void changeSchoolStatus(school.id, 'active')}>Activate</button> : <button type="button" onClick={() => void changeSchoolStatus(school.id, 'suspended')}>Restore</button>}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="platform-admin__schools-pagination">
                  <span>
                    {schoolsTotal === 0 ? 'No results' : `Showing ${(schoolsPage - 1) * schoolsPageSize + 1}–${Math.min(schoolsPage * schoolsPageSize, schoolsTotal)} of ${schoolsTotal}`}
                  </span>
                  <div>
                    <button type="button" onClick={() => updateSchoolQuery({ page: schoolsPage - 1 })} disabled={schoolsPage <= 1 || schoolsLoading}>Previous</button>
                    <span>Page {schoolsPage} of {Math.max(1, Math.ceil(schoolsTotal / schoolsPageSize))}</span>
                    <button type="button" onClick={() => updateSchoolQuery({ page: schoolsPage + 1 })} disabled={schoolsPage * schoolsPageSize >= schoolsTotal || schoolsLoading}>Next</button>
                  </div>
                </div>
              </section>
            </section>
          ) : activeSection === 'School Admin Applications' ? (
            <section className="platform-admin__applications" aria-labelledby="school-admin-applications-title">
              <div className="platform-admin__schools-heading">
                <div>
                  <p className="platform-admin__eyebrow">USER MANAGEMENT</p>
                  <h1 id="school-admin-applications-title">School Admin Applications</h1>
                  <p>Review applicants, assign each approved administrator to a school, and select their permissions.</p>
                </div>
                <div className="platform-admin__schools-total">
                  <span>Pending applications</span>
                  <strong>{schoolAdminApplications.length.toLocaleString()}</strong>
                </div>
              </div>

              <section className="platform-admin__panel" aria-label="Pending School Admin applications">
                <div className="platform-admin__applications-toolbar">
                  <div>
                    <h2>Pending review</h2>
                    <p>Approve or reject each School Admin account request.</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setApplicationsReload((count) => count + 1)}
                    disabled={applicationsLoading || reviewingApplicationId !== null}
                  >
                    Refresh list
                  </button>
                </div>

                {applicationsNotice && <p className="platform-admin__applications-notice" role="status">{applicationsNotice}</p>}
                {applicationsError && (
                  <div className="platform-admin__schools-message is-error" role="alert">
                    <p>{applicationsError}</p>
                    <button type="button" onClick={() => setApplicationsReload((count) => count + 1)}>Try again</button>
                  </div>
                )}

                <div className="platform-admin__table-wrap platform-admin__applications-table">
                  <table>
                    <thead>
                      <tr>
                        <th scope="col">Applicant</th>
                        <th scope="col">Applicant school details &amp; assignment</th>
                        <th scope="col">Email</th>
                        <th scope="col">Phone</th>
                        <th scope="col">Submitted</th>
                        <th scope="col">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {applicationsLoading ? (
                        <tr><td colSpan={6} className="platform-admin__schools-empty">Loading applications…</td></tr>
                      ) : applicationsError ? (
                        <tr><td colSpan={6} className="platform-admin__schools-empty">Application records are unavailable.</td></tr>
                      ) : schoolAdminApplications.length === 0 ? (
                        <tr><td colSpan={6} className="platform-admin__schools-empty">There are no School Admin applications awaiting review.</td></tr>
                      ) : schoolAdminApplications.map((application) => {
                        const isReviewing = reviewingApplicationId === application.user_id
                        const applicantName = [application.first_name, application.middle_name, application.last_name]
                          .filter(Boolean)
                          .join(' ')
                        return (
                          <tr key={application.user_id}>
                            <td>
                              <strong className="platform-admin__application-name">{applicantName}</strong>
                              {application.applicationDetails && (
                                <small className="platform-admin__application-detail">
                                  {application.applicationDetails.gender} · {application.applicationDetails.jobTitle}
                                </small>
                              )}
                            </td>
                            <td>
                              {application.applicationDetails && (
                                <small className="platform-admin__application-detail">
                                  {application.applicationDetails.city}, {application.applicationDetails.state}, {application.applicationDetails.country}
                                  <br />
                                  {application.applicationDetails.address} · {application.applicationDetails.postalCode}
                                  <br />
                                  {application.applicationDetails.website ? <><br />{application.applicationDetails.website}</> : null}
                                  <br />
                                  Alternate mobile: {application.applicationDetails.alternateMobileNumber || '—'}
                                </small>
                              )}
                              <div className="platform-admin__application-assignment">
                                <label>
                                  <span>Assign to school</span>
                                  <select
                                    value={applicationAssignments[application.user_id]?.schoolId ?? ''}
                                    onChange={(event) => updateApplicationAssignment(application.user_id, { schoolId: event.target.value })}
                                    disabled={reviewingApplicationId !== null}
                                  >
                                    <option value="">Select an active school</option>
                                    {applicationSchools.map((school) => (
                                      <option key={school.id} value={school.id}>{school.name}</option>
                                    ))}
                                  </select>
                                </label>
                                <fieldset>
                                  <legend>Administrator permissions</legend>
                                  <div className="platform-admin__permission-grid">
                                    {SCHOOL_ADMIN_PERMISSIONS.map((permission) => (
                                      <label key={permission.key}>
                                        <input
                                          type="checkbox"
                                          checked={applicationAssignments[application.user_id]?.permissions[permission.key] ?? false}
                                          onChange={(event) => {
                                            const current = applicationAssignments[application.user_id] ?? {
                                              schoolId: '',
                                              permissions: { ...EMPTY_SCHOOL_ADMIN_PERMISSIONS },
                                            }
                                            updateApplicationAssignment(application.user_id, {
                                              permissions: { ...current.permissions, [permission.key]: event.target.checked },
                                            })
                                          }}
                                          disabled={reviewingApplicationId !== null}
                                        />
                                        <span>{permission.label}</span>
                                      </label>
                                    ))}
                                  </div>
                                </fieldset>
                              </div>
                            </td>
                            <td><a href={`mailto:${application.email}`}>{application.email}</a></td>
                            <td>{application.phone_number || '—'}</td>
                            <td><time dateTime={application.submitted_at}>{new Date(application.submitted_at).toLocaleDateString()}</time></td>
                            <td>
                              <div className="platform-admin__application-actions">
                                <button
                                  className="is-approve"
                                  type="button"
                                  onClick={() => void reviewSchoolAdminApplication(application, 'approve')}
                                  disabled={reviewingApplicationId !== null || (application.status === 'approved' && (!applicationAssignments[application.user_id]?.schoolId || !SCHOOL_ADMIN_PERMISSIONS.some((permission) => applicationAssignments[application.user_id]?.permissions[permission.key])))}
                                >
                                  {isReviewing ? 'Processing…' : application.status === 'approved' ? 'Assign school' : 'Approve account'}
                                </button>
                                {application.status === 'pending_approval' && (
                                  <button
                                    className="is-reject"
                                    type="button"
                                    onClick={() => void reviewSchoolAdminApplication(application, 'reject')}
                                    disabled={reviewingApplicationId !== null}
                                  >
                                    Reject
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              </section>
            </section>
          ) : activeSection === 'Teachers' ? (
            <TeacherManagement />
          ) : (
            <section className="platform-admin__section-placeholder"><p className="platform-admin__eyebrow">PLATFORM MANAGEMENT</p><h1>{activeSection}</h1><p>This section is reserved for the {activeSection.toLowerCase()} workflow. Its data and actions will be connected to the relevant secured platform API before it is enabled.</p><button type="button" onClick={() => setActiveSection('Dashboard')}>Return to dashboard</button></section>
          )}
        </main>
      </div>
    </div>
  )
}

export default PlatformAdminDashboard
