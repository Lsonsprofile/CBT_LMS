import { useEffect, useState } from 'react'
import { Navigate, useSearchParams } from 'react-router-dom'
import SharedDashboardShell, { type DashboardNavIcon, type DashboardNavItem } from '../../components/dashboard/SharedDashboardShell'
import DashboardWelcome from '../../components/dashboard/DashboardWelcome'
import SharedProfilePage from '../../components/dashboard/SharedProfilePage'
import { formatDisplayName } from '../../utils/formatDisplayName'
import './PlatformAdminDashboard.css'
import TeacherManagement from './TeacherManagement'
import PlatformCourseAssignments from './PlatformCourseAssignments'
import PlatformAccessControl from './PlatformAccessControl'
import PlatformAuditLogs from './PlatformAuditLogs'
import PlatformUsers from './PlatformUsers'
import PlatformExaminationMonitoring from './PlatformExaminationMonitoring'

type AdminProfile = { id: string; username: string; email: string | null; isSuperAdmin: boolean }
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
  { key: 'manageClasses', label: 'View academic management' },
  { key: 'manageCourses', label: 'Create and manage courses' },
  { key: 'manageSubjects', label: 'Create and manage subjects' },
  { key: 'assignStudentsToClasses', label: 'Assign students to classes' },
  { key: 'manageTeacherSubjects', label: 'Assign teachers to subjects' },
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
  manageClasses: false, manageCourses: false, manageSubjects: false,
  assignStudentsToClasses: false, manageTeacherSubjects: false,
  manageExaminations: false, viewResults: false,
  manageSchoolSettings: false,
}

type SchoolAdminApplication = {
  user_id: string
  status: 'pending_approval' | 'approved' | 'rejected'
  school_id: string | null
  school_name: string | null
  first_name: string
  middle_name: string | null
  last_name: string
  email: string | null
  auth_method: 'google' | 'kids_tech'
  username: string | null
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
  | 'Dashboard' | 'Schools' | 'Users'
  | 'School Admin Applications' | 'Teachers' | 'Courses'
  | 'Audit Logs' | 'Examinations & CBT' | 'Access Control' | 'My Profile'

const navigation: { group: string; items: { label: Section; icon: string }[] }[] = [
  { group: 'OVERVIEW', items: [{ label: 'Dashboard', icon: '⌂' }] },
  { group: 'PLATFORM MANAGEMENT', items: [{ label: 'Schools', icon: '▦' }] },
  { group: 'USER MANAGEMENT', items: [{ label: 'Users', icon: '♙' }, { label: 'School Admin Applications', icon: '✓' }, { label: 'Teachers', icon: '♧' }] },
  { group: 'ACADEMIC MANAGEMENT', items: [{ label: 'Courses', icon: '▤' }, { label: 'Examinations & CBT', icon: '▣' }] },
  { group: 'MONITORING & REPORTS', items: [{ label: 'Audit Logs', icon: '≡' }] },
  { group: 'SYSTEM ACCESS', items: [{ label: 'Access Control', icon: '⌘' }] },
]

const platformNavigationIcons: Record<Section, DashboardNavIcon> = {
  Dashboard: 'grid',
  Schools: 'building',
  Users: 'users-round',
  'School Admin Applications': 'user-check',
  Teachers: 'users-round',
  Courses: 'book-open',
  'Audit Logs': 'list-checks',
  'Examinations & CBT': 'monitor-check',
  'Access Control': 'shield-check',
  'My Profile': 'user-round',
}

const platformAdminNavItems: DashboardNavItem[] = navigation.flatMap((group) =>
  group.items.map((item) => ({
    id: item.label,
    label: item.label,
    icon: platformNavigationIcons[item.label],
    group: group.group,
  })),
)

const PlatformAdminDashboard = () => {
  const [admin, setAdmin] = useState<AdminProfile | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [redirect, setRedirect] = useState(false)
  const [signingOut, setSigningOut] = useState(false)
  const [statistics, setStatistics] = useState<PlatformStatistics | null>(null)
  const [statisticsLoading, setStatisticsLoading] = useState(false)
  const [statisticsError, setStatisticsError] = useState('')
  const [recentActivity, setRecentActivity] = useState<Array<{ id: string; action: string; actorType: string; resourceType: string; createdAt: string; schoolId: string | null }>>([])
  const [recentActivityLoading, setRecentActivityLoading] = useState(false)
  const [recentActivityError, setRecentActivityError] = useState('')
  const [schools, setSchools] = useState<School[]>([])
  const [visibleSchoolCodes, setVisibleSchoolCodes] = useState<Record<string, boolean>>({})
  const [schoolsTotal, setSchoolsTotal] = useState(0)
  const [schoolsLoading, setSchoolsLoading] = useState(false)
  const [schoolsError, setSchoolsError] = useState('')
  const [searchParams, setSearchParams] = useSearchParams()
  const requestedSection = searchParams.get('section')
  const validSections: Section[] = [
    'Dashboard', 'Schools', 'Users', 'School Admin Applications',
    'Teachers', 'Courses', 'Audit Logs', 'Examinations & CBT', 'Access Control', 'My Profile',
  ]
  const activeSection: Section = validSections.includes(requestedSection as Section)
    ? requestedSection as Section
    : 'Dashboard'
  const setActiveSection = (section: Section) => {
    setSearchParams((current) => {
      const next = new URLSearchParams(current)
      if (section === 'Dashboard') next.delete('section')
      else next.set('section', section)
      return next
    })
  }
  const [schoolsReload, setSchoolsReload] = useState(0)
  const [schoolActionError, setSchoolActionError] = useState('')
  const [registrationUpdating, setRegistrationUpdating] = useState<Record<string, boolean>>({})
  const [schoolAdminApplications, setSchoolAdminApplications] = useState<SchoolAdminApplication[]>([])
  const [applicationSchools, setApplicationSchools] = useState<School[]>([])
  const [applicationAssignments, setApplicationAssignments] = useState<Record<string, { schoolId: string; permissions: SchoolAdminPermissionSet }>>({})
  const [applicationsLoading, setApplicationsLoading] = useState(false)
  const [applicationsError, setApplicationsError] = useState('')
  const [applicationsReload, setApplicationsReload] = useState(0)
  const [applicationsNotice, setApplicationsNotice] = useState('')
  const [reviewingApplicationId, setReviewingApplicationId] = useState<string | null>(null)
  const visiblePlatformAdminNavItems = platformAdminNavItems.filter((item) => !['Access Control', 'Users'].includes(item.id) || admin?.isSuperAdmin === true)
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
          !('email' in result.admin) || (result.admin.email !== null && typeof result.admin.email !== 'string') ||
          !('isSuperAdmin' in result.admin) || typeof result.admin.isSuperAdmin !== 'boolean'
        ) throw new Error('The platform administrator profile response is invalid.')

        setAdmin({ id: result.admin.id, username: result.admin.username, email: result.admin.email, isSuperAdmin: result.admin.isSuperAdmin })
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
    const loadRecentActivity = async () => {
      const token = sessionStorage.getItem('kidstech.platform.session')
      if (!token) return
      setRecentActivityLoading(true)
      setRecentActivityError('')
      try {
        const response = await fetch('/api/platform/audit-logs?limit=6&offset=0', {
          headers: { Accept: 'application/json', Authorization: 'Bearer ' + token },
          cache: 'no-store', signal: controller.signal,
        })
        const result: unknown = await response.json().catch(() => null)
        if (!response.ok) throw new Error(typeof result === 'object' && result !== null && 'message' in result && typeof result.message === 'string' ? result.message : 'Recent platform activity could not be loaded.')
        if (typeof result !== 'object' || result === null || !('logs' in result) || !Array.isArray(result.logs)) throw new Error('The recent activity response is invalid.')
        setRecentActivity(result.logs as typeof recentActivity)
      } catch (cause) {
        if (cause instanceof Error && cause.name === 'AbortError') return
        setRecentActivityError(cause instanceof Error ? cause.message : 'Recent platform activity could not be loaded.')
      } finally { if (!controller.signal.aborted) setRecentActivityLoading(false) }
    }
    void loadRecentActivity()
    return () => controller.abort()
  }, [activeSection])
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


  const changeSchoolAdminApplicationState = async (application: SchoolAdminApplication, action: 'reopen' | 'unassign') => {
    const description = action === 'reopen'
      ? 'Reopen this rejected application for review?'
      : 'Unassign this administrator? Their account will remain, but school access will be revoked and active sessions ended.'
    if (!window.confirm(description)) return
    const token = sessionStorage.getItem('kidstech.platform.session')
    if (!token) { setRedirect(true); return }
    setReviewingApplicationId(application.user_id)
    setApplicationsError('')
    setApplicationsNotice('')
    try {
      const response = await fetch(
        `/api/platform/school-admin-applications/${application.user_id}/${action}`,
        { method: 'POST', headers: { Accept: 'application/json', Authorization: `Bearer ${token}` } },
      )
      const result: unknown = await response.json()
      if (response.status === 401 || response.status === 403) {
        sessionStorage.removeItem('kidstech.platform.session')
        sessionStorage.removeItem('kidstech.platform.session.expiresAt')
        setRedirect(true)
        return
      }
      if (!response.ok) {
        throw new Error(typeof result === 'object' && result !== null && 'message' in result
          ? String(result.message) : 'The requested action could not be completed.')
      }
      setApplicationsNotice(action === 'reopen'
        ? 'Application reopened and returned to pending review.'
        : 'School assignment removed. The administrator account was retained.')
      setApplicationsReload((count) => count + 1)
    } catch (cause) {
      setApplicationsError(cause instanceof Error ? cause.message : 'The requested action could not be completed.')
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

  const changeStudentRegistration = async (school: School) => {
    if (registrationUpdating[school.id]) return
    const token = sessionStorage.getItem('kidstech.platform.session')
    if (!token) { setRedirect(true); return }
    const registrationEnabled = !school.registrationEnabled
    setRegistrationUpdating((current) => ({ ...current, [school.id]: true }))
    setSchoolActionError('')
    try {
      const response = await fetch('/api/platform/schools/' + school.id + '/registration', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify({ registrationEnabled }),
      })
      const result: unknown = await response.json()
      if (response.status === 401 || response.status === 403) {
        sessionStorage.removeItem('kidstech.platform.session')
        sessionStorage.removeItem('kidstech.platform.session.expiresAt')
        setRedirect(true)
        return
      }
      if (!response.ok) {
        throw new Error(typeof result === 'object' && result !== null && 'message' in result
          ? String(result.message)
          : 'Student registration setting could not be changed.')
      }
      setSchools((current) => current.map((item) => item.id === school.id ? { ...item, registrationEnabled } : item))
    } catch (cause) {
      setSchoolActionError(cause instanceof Error ? cause.message : 'Student registration setting could not be changed.')
    } finally {
      setRegistrationUpdating((current) => ({ ...current, [school.id]: false }))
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
          <img className="platform-admin__home-logo" src="/images/kidstech-logo.png" alt="Kids Tech Global" />
          <h1>{error ? 'Dashboard unavailable' : 'Verifying your access'}</h1>
          <p>{error || 'Securely checking your platform administrator session.'}</p>
          {error && <button type="button" onClick={() => window.location.reload()}>Try again</button>}
          {error && <a href="/ktg-control-room">Return to sign in</a>}
        </section>
      </main>
    )
  }

  const displayName = formatDisplayName(admin?.username.replace(/[._-]+/g, ' ')) || 'Platform Administrator'
  const handleShellNavigation = (itemId: string) => {
    if (itemId === 'profile') {
      setActiveSection('My Profile')
      return
    }
    if (visiblePlatformAdminNavItems.some((item) => item.id === itemId)) {
      setActiveSection(itemId as Section)
    }
  }

  return (
    <SharedDashboardShell
      roleLabel="Platform Administration"
      showRoleLabel={false}
      navItems={visiblePlatformAdminNavItems}
      activeItem={activeSection}
      onNavigate={handleShellNavigation}
      initials={admin?.username.slice(0, 1).toUpperCase() || 'A'}
      userName={displayName}
      onSignOut={() => void signOut()}
    >
      <div className="platform-admin">
        <main className="platform-admin__main">
          {activeSection === 'Dashboard' ? (
            <>
              <DashboardWelcome
                className="platform-admin__welcome"
                eyebrow="KIDS TECH GLOBAL"
                eyebrowClassName="platform-admin__eyebrow"
                title={`Welcome back, ${displayName}`}
                titleId="platform-dashboard-title"
                description="Monitor schools, users and academic services across the Kids Tech Global platform."
                aside={<time dateTime={new Date().toISOString().slice(0, 10)}>{new Date().toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}</time>}
              />

              <section className="platform-admin__metrics" aria-label="Platform totals" aria-live="polite">
                {[
                  { label: 'Total Schools', icon: '▦', value: statistics?.total_schools },
                  { label: 'Active Schools', icon: '✓', value: statistics?.active_schools },
                  { label: 'Total Students', icon: '♙', value: statistics?.total_students },
                  { label: 'Total Teachers', icon: '♧', value: statistics?.total_teachers },
                  { label: 'Pending Applications', icon: '◷', value: statistics?.pending_school_admin_applications },
                ].map((metric) => <article className="platform-admin__metric" key={metric.label}><div><span>{metric.label}</span><span aria-hidden="true">{metric.icon}</span></div><strong>{statisticsLoading ? '…' : metric.value?.toLocaleString() ?? '—'}</strong><small>{statisticsError || (statistics ? metric.label === 'Pending Applications' ? 'Awaiting review' : 'Current platform total' : 'Data unavailable')}</small></article>)}
              </section>

              <section className="platform-admin__quick-actions" aria-labelledby="quick-actions-title">
                <div className="platform-admin__section-heading"><div><h2 id="quick-actions-title">Quick actions</h2><p>Shortcuts to frequently used platform management areas.</p></div></div>
                <div className="platform-admin__action-grid">
                  {[
                    ['Create a School', 'Set up a school and its registration code', 'Schools'],
                    ['Review Applications', 'Approve or reject school administrator requests', 'School Admin Applications'],
                    ['Manage Users', 'Find and manage platform user accounts', 'Users'],
                    ['Monitor Examinations', 'View CBT activity across active schools', 'Examinations & CBT'],
                  ].map(([label, description, section]) => <button type="button" key={label} onClick={() => setActiveSection(section as Section)}><strong>{label}</strong><span>{description}</span><b aria-hidden="true">→</b></button>)}
                </div>
              </section>

              <section className="platform-admin__dashboard-grid">
                <article className="platform-admin__panel platform-admin__growth"><div className="platform-admin__section-heading"><div><h2>Platform growth</h2><p>Current registered platform totals.</p></div><button type="button" onClick={() => setActiveSection('Schools')}>Open school directory →</button></div><div className="platform-admin__overview-grid"><div><span>Schools</span><strong>{statisticsLoading ? '…' : statistics?.total_schools.toLocaleString() ?? '—'}</strong></div><div><span>Students</span><strong>{statisticsLoading ? '…' : statistics?.total_students.toLocaleString() ?? '—'}</strong></div><div><span>Teachers</span><strong>{statisticsLoading ? '…' : statistics?.total_teachers.toLocaleString() ?? '—'}</strong></div><div><span>Active schools</span><strong>{statisticsLoading ? '…' : statistics?.active_schools.toLocaleString() ?? '—'}</strong></div></div>{statisticsError && <p className="platform-admin__not-connected" role="alert">{statisticsError}</p>}</article>
                <article className="platform-admin__panel"><div className="platform-admin__section-heading"><div><h2>Notifications & attention items</h2><p>Updates and tasks that may require platform administrator attention.</p></div></div><div className="platform-admin__empty"><span aria-hidden="true">♢</span><strong>No notifications to display</strong><p>Platform updates and attention items will appear here when the notification service is available.</p></div></article>
              </section>

              <section className="platform-admin__panel"><div className="platform-admin__section-heading"><div><h2>Recent platform activity</h2><p>Latest administrative and system events recorded across the platform.</p></div><button type="button" onClick={() => setActiveSection('Audit Logs')}>View audit logs →</button></div>{recentActivityError ? <p role="status">{recentActivityError}</p> : <div className="platform-admin__table-wrap"><table><thead><tr><th>Activity</th><th>Actor</th><th>School</th><th>Date &amp; time</th></tr></thead><tbody>{recentActivityLoading ? <tr><td colSpan={4}>Loading recent activity…</td></tr> : recentActivity.length === 0 ? <tr><td colSpan={4}>No recent activity has been recorded.</td></tr> : recentActivity.map((item) => <tr key={item.id}><td><strong>{item.action}</strong><small>{item.resourceType}</small></td><td>{item.actorType.replaceAll('_', ' ')}</td><td>{item.schoolId || 'Platform-wide'}</td><td><time dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleString()}</time></td></tr>)}</tbody></table></div>}</section>


            </>
          ) : activeSection === 'Schools' ? (
            <section className="platform-admin__schools" aria-labelledby="schools-title">
              <div className="platform-admin__schools-heading">
                <div>
                  <p className="platform-admin__eyebrow">PLATFORM MANAGEMENT</p>
                  <h1 id="schools-title">Schools Management</h1>
                  <p>Create and manage school accounts, registration codes and access status. New schools begin suspended until activated.</p>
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
                          <td>
                            <span className={`platform-admin__registration ${school.registrationEnabled ? 'is-enabled' : 'is-disabled'}`}>{school.registrationEnabled ? 'Enabled' : 'Disabled'}</span>
                            <button
                              type="button"
                              onClick={() => void changeStudentRegistration(school)}
                              disabled={registrationUpdating[school.id]}
                              aria-label={`${school.registrationEnabled ? 'Disable' : 'Enable'} student registration for ${school.name}`}
                            >
                              {registrationUpdating[school.id] ? 'Saving…' : school.registrationEnabled ? 'Disable' : 'Enable'}
                            </button>
                          </td>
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
                  <p>Review School Admin applications, approve account access, then assign an active school and the permissions each administrator needs.</p>
                </div>
                <div className="platform-admin__schools-total">
                  <span>Applications & assignments</span>
                  <strong>{schoolAdminApplications.length.toLocaleString()}</strong>
                </div>
              </div>

              <section className="platform-admin__panel" aria-label="Pending School Admin applications">
                <div className="platform-admin__applications-toolbar">
                  <div>
                    <h2>School Admin requests and assignments</h2>
                    <p>Review requests, manage school assignments, and reverse previous decisions.</p>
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
                        <th scope="col">Sign-in method / identity</th>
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
                        <tr><td colSpan={6} className="platform-admin__schools-empty">There are no School Admin requests or assignments.</td></tr>
                      ) : schoolAdminApplications.map((application) => {
                        const isReviewing = reviewingApplicationId === application.user_id
                        const applicantName = formatDisplayName([application.first_name, application.middle_name, application.last_name]
                          .filter(Boolean)
                          .join(' '))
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
                              {application.status !== 'rejected' && !(application.status === 'approved' && application.school_id) && (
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
                              )}
                              {application.status === 'approved' && application.school_id && (
                                <small className="platform-admin__application-detail">Currently assigned to school ID: {application.school_id}</small>
                              )}
                            </td>
                            <td>{application.auth_method === 'google' ? (application.email ? <a href={`mailto:${application.email}`}>{application.email}</a> : 'Google account') : <>Keystech · {application.username || 'Username pending'}</>}</td>
                            <td>{application.phone_number || '—'}</td>
                            <td><time dateTime={application.submitted_at}>{new Date(application.submitted_at).toLocaleDateString()}</time></td>
                            <td>
                              <div className="platform-admin__application-actions">
                                {(application.status === 'pending_approval' || (application.status === 'approved' && !application.school_id)) && (
                                  <button
                                    className="is-approve"
                                    type="button"
                                    onClick={() => void reviewSchoolAdminApplication(application, 'approve')}
                                    disabled={reviewingApplicationId !== null || (application.status === 'approved' && (!applicationAssignments[application.user_id]?.schoolId || !applicationAssignments[application.user_id]?.permissions.viewDashboard))}
                                  >
                                    {isReviewing ? 'Processing…' : application.status === 'approved' ? 'Assign school' : 'Approve account'}
                                  </button>
                                )}
                                {application.status === 'pending_approval' && (
                                  <button
                                    className="is-reject"
                                    type="button"
                                    onClick={() => void reviewSchoolAdminApplication(application, 'reject')}
                                    disabled={reviewingApplicationId !== null}
                                  >Reject</button>
                                )}
                                {application.status === 'rejected' && (
                                  <button type="button" onClick={() => void changeSchoolAdminApplicationState(application, 'reopen')} disabled={reviewingApplicationId !== null}>Reopen</button>
                                )}
                                {application.status === 'approved' && application.school_id && (
                                  <button className="is-reject" type="button" onClick={() => void changeSchoolAdminApplicationState(application, 'unassign')} disabled={reviewingApplicationId !== null}>Unassign school</button>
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
            ) : activeSection === 'Audit Logs' ? (
            <PlatformAuditLogs />
          ) : activeSection === 'Users' ? (
            <PlatformUsers />
          ) : activeSection === 'Access Control' ? (
            <PlatformAccessControl />
          ) : activeSection === 'Teachers' ? (
            <TeacherManagement />
          ) : activeSection === 'Courses' ? (
            <PlatformCourseAssignments />
          ) : activeSection === 'Examinations & CBT' ? (
            <PlatformExaminationMonitoring />
          ) : activeSection === 'My Profile' ? (
            <SharedProfilePage
              role="Platform Admin"
              name={displayName}
              initials={admin?.username.slice(0, 1).toUpperCase() || 'A'}
              description="Your platform administrator account information."
              fields={[
                { label: 'Platform Admin ID', value: admin?.id },
                { label: 'Username', value: admin?.username },
                { label: 'Email address', value: admin?.email },
                { label: 'Account role', value: 'Platform Admin' },
              ]}
            />
          ) : (
            null
          )}
        </main>
      </div>
    </SharedDashboardShell>
  )
}

export default PlatformAdminDashboard
