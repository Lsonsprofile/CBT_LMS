import { useEffect, useState, type ReactNode } from 'react'
import { Link, Navigate, useLocation } from 'react-router-dom'
import { canRoleAccessPath, ROLE_LOGIN_PATH, type DashboardRole } from '../../auth/rolePermissions'
import LoadingScreen from '../common/LoadingScreen'

type ProtectedDashboardRouteProps = {
  role: DashboardRole
  children: ReactNode
}

type VerificationState = 'checking' | 'allowed' | 'denied' | 'error'

const SESSION_KEYS: Record<DashboardRole, { token: string; expiry: string }> = {
  student: { token: 'kidstech.school.session', expiry: 'kidstech.school.session.expiresAt' },
  teacher: { token: 'kidstech.teacher.session', expiry: 'kidstech.teacher.session.expiresAt' },
  school_admin: { token: 'kidstech.school.session', expiry: 'kidstech.school.session.expiresAt' },
  platform_admin: { token: 'kidstech.platform.session', expiry: 'kidstech.platform.session.expiresAt' },
}

const verificationEndpoint: Record<DashboardRole, string> = {
  student: '/api/auth/me',
  teacher: '/api/teacher/dashboard',
  school_admin: '/api/auth/me',
  platform_admin: '/api/platform/auth/me',
}

const ProtectedDashboardRoute = ({ role, children }: ProtectedDashboardRouteProps) => {
  const location = useLocation()
  const [verification, setVerification] = useState<{ pathname: string; state: VerificationState }>({
    pathname: '',
    state: 'checking',
  })
  const [attempt, setAttempt] = useState(0)
  const state = verification.pathname === location.pathname ? verification.state : 'checking'

  useEffect(() => {
    const pathname = location.pathname
    const update = (next: VerificationState) => setVerification({ pathname, state: next })

    if (!canRoleAccessPath(role, pathname)) {
      Promise.resolve().then(() => update('denied'))
      return
    }

    const keys = SESSION_KEYS[role]
    const token = sessionStorage.getItem(keys.token)
    const expiry = sessionStorage.getItem(keys.expiry)
    const expiryTime = expiry ? Date.parse(expiry) : null
    if (!token || (expiry && (expiryTime === null || !Number.isFinite(expiryTime) || expiryTime <= Date.now()))) {
      Promise.resolve().then(() => update('denied'))
      return
    }

    const controller = new AbortController()
    const verify = async () => {
      try {
        const response = await fetch(verificationEndpoint[role], {
          headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
          signal: controller.signal,
          cache: 'no-store',
        })
        if (response.status === 401 || response.status === 403) {
          update('denied')
          return
        }
        if (!response.ok) throw new Error('Account verification is temporarily unavailable.')

        const result: unknown = await response.json()
        if (typeof result !== 'object' || result === null) {
          update('denied')
          return
        }

        if (role === 'student' || role === 'school_admin') {
          if (!('user' in result) || typeof result.user !== 'object' || result.user === null
            || !('id' in result.user) || typeof result.user.id !== 'string'
            || !('role' in result.user) || result.user.role !== role) {
            update('denied')
            return
          }
        } else if (role === 'platform_admin') {
          if (!('admin' in result) || typeof result.admin !== 'object' || result.admin === null
            || !('id' in result.admin) || typeof result.admin.id !== 'string') {
            update('denied')
            return
          }
        } else if (!('user' in result) || typeof result.user !== 'object' || result.user === null
          || !('id' in result.user) || typeof result.user.id !== 'string') {
          update('denied')
          return
        }

        if (role === 'student' || role === 'school_admin') {
          const permissionsResponse = await fetch('/api/auth/permissions', {
            headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
            signal: controller.signal,
            cache: 'no-store',
          })
          if (!permissionsResponse.ok) {
            update(permissionsResponse.status === 401 || permissionsResponse.status === 403 ? 'denied' : 'error')
            return
          }
          const permissionData: unknown = await permissionsResponse.json()
          if (typeof permissionData !== 'object' || permissionData === null
            || !('permissions' in permissionData) || typeof permissionData.permissions !== 'object'
            || permissionData.permissions === null) {
            update('denied')
            return
          }
          const grants = permissionData.permissions as Record<string, unknown>
          const requiredPermission = role === 'school_admin' && pathname.startsWith('/students/')
            ? 'students.view'
            : 'dashboard.view'
          if (grants[requiredPermission] !== true) {
            update('denied')
            return
          }
        }

        update('allowed')
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') return
        update('error')
      }
    }

    void verify()
    return () => controller.abort()
  }, [attempt, location.pathname, role])

  if (state === 'denied') return <Navigate to={ROLE_LOGIN_PATH[role]} replace state={{ from: location }} />
  if (state === 'checking') {
    return <LoadingScreen message='Verifying your account access...' />
  }
  if (state === 'error') {
    return (
      <main className="ktg-dashboard-route-state">
        <h1>Unable to verify account access</h1>
        <p>The authentication service could not be reached. Your session has not been cleared.</p>
        <button type="button" onClick={() => setAttempt((value) => value + 1)}>Try again</button>
        <Link to={ROLE_LOGIN_PATH[role]}>Return to sign in</Link>
      </main>
    )
  }

  return <>{children}</>
}

export default ProtectedDashboardRoute
