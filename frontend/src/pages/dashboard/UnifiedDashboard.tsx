import { lazy, Suspense, useEffect, useState } from 'react'
import { Navigate } from 'react-router-dom'
import LoadingScreen from '../../components/common/LoadingScreen'
import { DashboardWorkspaceContext } from '../../components/dashboard/DashboardWorkspaceContext'
import './UnifiedDashboard.css'

const StudentDashboard = lazy(() => import('../student/StudentDashboard'))
const TeacherDashboard = lazy(() => import('../teacher/TeacherDashboard'))
const SchoolAdminDashboard = lazy(() => import('../school-admin/SchoolAdminDashboard'))
const PlatformAdminDashboard = lazy(() => import('../platform-admin/PlatformAdminDashboard'))

type DashboardRole = 'student' | 'teacher' | 'school_admin' | 'platform_admin'
type MembershipOption = { membershipId: string; schoolId: string | null; role: DashboardRole; schoolName: string | null; isCurrent: boolean }
type IdentityResponse = {
  identity: { id: string; role: DashboardRole }
  permissions: Record<string, boolean>
  capabilities: string[]
}

const SESSION_KEYS: Record<string, { token: string; expiry: string }> = {
  school: { token: 'kidstech.school.session', expiry: 'kidstech.school.session.expiresAt' },
  teacher: { token: 'kidstech.teacher.session', expiry: 'kidstech.teacher.session.expiresAt' },
  platform: { token: 'kidstech.platform.session', expiry: 'kidstech.platform.session.expiresAt' },
}

const UnifiedDashboard = () => {
  const [identity, setIdentity] = useState<IdentityResponse | null>(null)
  const [status, setStatus] = useState<'loading' | 'error' | 'denied'>('loading')
  const [loginPath, setLoginPath] = useState('/login')
  const [sessionToken, setSessionToken] = useState('')
  const [memberships, setMemberships] = useState<MembershipOption[]>([])
  const [selectedMembership, setSelectedMembership] = useState('')
  const [switchingMembership, setSwitchingMembership] = useState(false)
  const [switchError, setSwitchError] = useState('')

  useEffect(() => {
    const activeSession = sessionStorage.getItem('kidstech.active.session') ?? ''
    const orderedKeys = [
      ...(SESSION_KEYS[activeSession] ? [SESSION_KEYS[activeSession]] : []),
      ...Object.entries(SESSION_KEYS).filter(([name]) => name !== activeSession).map(([, keys]) => keys),
    ]
    const candidates = orderedKeys
      .map((keys) => {
        const token = sessionStorage.getItem(keys.token)
        const expiry = sessionStorage.getItem(keys.expiry)
        const expiryTime = expiry ? Date.parse(expiry) : null
        if (token && expiry && (expiryTime === null || !Number.isFinite(expiryTime) || expiryTime <= Date.now())) {
          sessionStorage.removeItem(keys.token)
          sessionStorage.removeItem(keys.expiry)
          return null
        }
        return token ? { keys, token } : null
      })
      .filter((candidate): candidate is { keys: { token: string; expiry: string }; token: string } => candidate !== null)
    let cancelled = false

    const resolveIdentity = async () => {
      for (const candidate of candidates) {
        try {
          const response = await fetch('/api/dashboard/identity', {
            headers: { Accept: 'application/json', Authorization: `Bearer ${candidate.token}` },
            cache: 'no-store',
          })
          if (response.status === 401) {
            sessionStorage.removeItem(candidate.keys.token)
            sessionStorage.removeItem(candidate.keys.expiry)
            continue
          }
          if (response.status === 403) {
            if (!cancelled) setStatus('denied')
            return
          }
          if (!response.ok) throw new Error('Dashboard identity could not be verified.')
          const data: unknown = await response.json()
          if (typeof data !== 'object' || data === null || !('identity' in data)
            || typeof data.identity !== 'object' || data.identity === null
            || !('id' in data.identity) || typeof data.identity.id !== 'string'
            || !('role' in data.identity)
            || !['student', 'teacher', 'school_admin', 'platform_admin'].includes(String(data.identity.role))
            || !('permissions' in data) || typeof data.permissions !== 'object' || data.permissions === null
            || (data.permissions as Record<string, unknown>)['dashboard.view'] !== true) {
            if (!cancelled) setStatus('denied')
            return
          }
          const resolved = data as IdentityResponse
          if (!cancelled) {
            const activeKey = candidate.keys.token
            sessionStorage.setItem('kidstech.active.session', activeKey === SESSION_KEYS.platform.token ? 'platform' : activeKey === SESSION_KEYS.teacher.token ? 'teacher' : 'school')
            setSessionToken(candidate.token)
            setIdentity(resolved)
          }
          return
        } catch {
          if (!cancelled) setStatus('error')
          return
        }
      }
      if (!cancelled) {
        setLoginPath(activeSession === 'platform' ? '/platform-admin/login' : '/login')
        setStatus('denied')
      }
    }

    void resolveIdentity()
    return () => { cancelled = true }
  }, [])

  useEffect(() => {
    if (!sessionToken) return
    let cancelled = false
    const loadMemberships = async () => {
      try {
        const response = await fetch('/api/auth/memberships', {
          headers: { Accept: 'application/json', Authorization: `Bearer ${sessionToken}` },
          cache: 'no-store',
        })
        if (!response.ok) return
        const data: unknown = await response.json()
        if (typeof data !== 'object' || data === null || !('memberships' in data) || !Array.isArray(data.memberships)) return
        const options = data.memberships.filter((item): item is MembershipOption =>
          typeof item === 'object' && item !== null
          && typeof item.membershipId === 'string'
          && ['student', 'teacher', 'school_admin', 'platform_admin'].includes(String(item.role))
          && (item.schoolId === null || typeof item.schoolId === 'string')
          && (item.schoolName === null || typeof item.schoolName === 'string')
          && typeof item.isCurrent === 'boolean',
        )
        if (!cancelled) {
          setMemberships(options)
          const current = options.find((item) => item.isCurrent)
          if (current) setSelectedMembership(current.membershipId)
        }
      } catch {
        if (!cancelled) setMemberships([])
      }
    }
    void loadMemberships()
    return () => { cancelled = true }
  }, [sessionToken])

  const switchMembership = async () => {
    if (!selectedMembership || !sessionToken) return
    setSwitchingMembership(true)
    setSwitchError('')
    try {
      const response = await fetch('/api/auth/switch-membership', {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          Authorization: `Bearer ${sessionToken}`,
        },
        body: JSON.stringify({ membershipId: selectedMembership }),
      })
      const data: unknown = await response.json()
      if (!response.ok || typeof data !== 'object' || data === null
        || !('membership' in data) || typeof data.membership !== 'object' || data.membership === null
        || !('role' in data.membership)) {
        throw new Error(typeof data === 'object' && data !== null && 'message' in data
          ? String(data.message) : 'Membership switch failed.')
      }
      const role = String(data.membership.role) as DashboardRole
      if (!['student', 'teacher', 'school_admin', 'platform_admin'].includes(role)) {
        throw new Error('The selected workspace returned an unsupported account role.')
      }
      const nextKeys = role === 'platform_admin' ? SESSION_KEYS.platform
        : role === 'teacher' ? SESSION_KEYS.teacher : SESSION_KEYS.school
      for (const keys of Object.values(SESSION_KEYS)) {
        if (sessionStorage.getItem(keys.token) === sessionToken && keys.token !== nextKeys.token) {
          sessionStorage.removeItem(keys.token)
          sessionStorage.removeItem(keys.expiry)
        }
      }
      sessionStorage.setItem(nextKeys.token, sessionToken)
      sessionStorage.setItem('kidstech.active.session',
        nextKeys.token === SESSION_KEYS.platform.token ? 'platform' : nextKeys.token === SESSION_KEYS.teacher.token ? 'teacher' : 'school')
      window.location.reload()
    } catch (error) {
      setSwitchError(error instanceof Error ? error.message : 'Membership switch failed.')
    } finally {
      setSwitchingMembership(false)
    }
  }

  if (status === 'loading' && !identity) return <LoadingScreen message='Loading your unified dashboard...' />
  if (status === 'error') return <main role='alert'><h1>Dashboard temporarily unavailable</h1><p>We could not verify your account. Check your connection and try again.</p><button type='button' onClick={() => window.location.reload()}>Try again</button></main>
  if (status === 'denied' || !identity) return <Navigate to={loginPath} replace />

  const workspace = {
    student: <StudentDashboard />,
    teacher: <TeacherDashboard />,
    school_admin: <SchoolAdminDashboard />,
    platform_admin: <PlatformAdminDashboard />,
  }[identity.identity.role]

  return (
    <div className='unified-dashboard-root'>
      <DashboardWorkspaceContext.Provider value={memberships.length > 1 ? (
        <>
          <label htmlFor='unified-membership-select'>Workspace</label>
          <select
            id='unified-membership-select'
            value={selectedMembership}
            onChange={(event) => setSelectedMembership(event.target.value)}
            disabled={switchingMembership}
          >
            {memberships.map((membership) => (
              <option key={membership.membershipId} value={membership.membershipId}>
                {membership.role.replace('_', ' ')} · {membership.schoolName ?? 'Platform-wide'}
              </option>
            ))}
          </select>
          <button
            type='button'
            onClick={() => void switchMembership()}
            disabled={switchingMembership || !selectedMembership || memberships.some((item) => item.membershipId === selectedMembership && item.isCurrent)}
          >
            {switchingMembership ? 'Switching…' : 'Switch'}
          </button>
          {switchError && <span role='alert'>{switchError}</span>}
        </>
      ) : null}>
        <Suspense fallback={<LoadingScreen message='Opening your workspace...' />}>{workspace}</Suspense>
      </DashboardWorkspaceContext.Provider>
    </div>
  )
}

export default UnifiedDashboard
