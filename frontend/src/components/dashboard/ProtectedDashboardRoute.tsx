import { useEffect, useState, type ReactNode } from 'react'
import { Link, Navigate, useLocation } from 'react-router-dom'
import { canRoleAccessPath, ROLE_LOGIN_PATH, type DashboardRole } from '../../auth/rolePermissions'
import LoadingScreen from '../common/LoadingScreen'
import './ProtectedDashboardRoute.css'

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
        <section className="ktg-route-error-card" role="alert" aria-labelledby="route-error-title">
          <div className="ktg-route-error-icon" aria-hidden="true">
            <svg viewBox="0 0 48 48" fill="none">
              <path d="M24 5.5 43 39H5L24 5.5Z" stroke="currentColor" strokeWidth="2.5" strokeLinejoin="round" />
              <path d="M24 17v10" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
              <circle cx="24" cy="33" r="1.8" fill="currentColor" />
            </svg>
          </div>
          <p className="ktg-route-error-eyebrow">TEMPORARY CONNECTION ISSUE</p>
          <h1 id="route-error-title">Unable to verify account access</h1>
          <p className="ktg-route-error-description">
            We couldn’t reach the authentication service right now. Your session is still intact and has not been cleared.
            Please check your connection and try again.
          </p>
          <button
            className="ktg-route-error-retry"
            type="button"
            onClick={() => setAttempt((value) => value + 1)}
          >
            <svg viewBox="0 0 20 20" fill="none" aria-hidden="true">
              <path d="M16 8a6.2 6.2 0 0 0-10.8-2L3.5 8M3.5 8V4.5M3.5 8H7M4 12a6.2 6.2 0 0 0 10.8 2l1.7-2M16.5 12v3.5M16.5 12H13" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            Try again
          </button>
          <div className="ktg-route-error-divider"><span>OR</span></div>
          <Link className="ktg-route-error-login" to={ROLE_LOGIN_PATH[role]}>
            <span aria-hidden="true">←</span>
            Return to sign in
          </Link>
          <p className="ktg-route-error-footnote">If the problem continues, please try again in a few moments.</p>
        </section>
        <p className="ktg-route-error-brand">KIDS TECH GLOBAL <span>·</span> LEARN. GROW. ACHIEVE.</p>
      </main>
    )
  }

  return <>{children}</>
}

export default ProtectedDashboardRoute
