import { useEffect, useState, type ReactNode } from 'react'
import { Link, Navigate, useLocation } from 'react-router-dom'
import { canRoleAccessPath, type DashboardRole } from '../../auth/rolePermissions'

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
  const [state, setState] = useState<VerificationState>('checking')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (!canRoleAccessPath(role, location.pathname)) {
      setState('denied')
      return
    }

    const keys = SESSION_KEYS[role]
    const token = sessionStorage.getItem(keys.token)
    const expiry = sessionStorage.getItem(keys.expiry)
    if (!token || (expiry && Date.parse(expiry) <= Date.now())) {
      setState('denied')
      return
    }

    const controller = new AbortController()
    setState('checking')

    const verify = async () => {
      try {
        const response = await fetch(verificationEndpoint[role], {
          headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
          signal: controller.signal,
          cache: 'no-store',
        })
        if (response.status === 401 || response.status === 403) {
          setState('denied')
          return
        }
        if (!response.ok) throw new Error('Account verification is temporarily unavailable.')

        const result: unknown = await response.json()
        if (role === 'student' || role === 'school_admin') {
          if (typeof result !== 'object' || result === null || !('user' in result)
            || typeof result.user !== 'object' || result.user === null
            || !('role' in result.user) || result.user.role !== role) {
            setState('denied')
            return
          }
        } else if (role === 'platform_admin') {
          if (typeof result !== 'object' || result === null || !('admin' in result)
            || typeof result.admin !== 'object' || result.admin === null) {
            setState('denied')
            return
          }
        } else if (typeof result !== 'object' || result === null || !('user' in result)
          || typeof result.user !== 'object' || result.user === null) {
          setState('denied')
          return
        }

        setState('allowed')
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') return
        setState('error')
      }
    }

    void verify()
    return () => controller.abort()
  }, [attempt, location.pathname, role])

  if (state === 'denied') return <Navigate to="/login" replace state={{ from: location }} />
  if (state === 'checking') {
    return <main className="ktg-dashboard-route-state" role="status">Verifying your account access…</main>
  }
  if (state === 'error') {
    return (
      <main className="ktg-dashboard-route-state">
        <h1>Unable to verify account access</h1>
        <p>The authentication service could not be reached. Your session has not been cleared.</p>
        <button type="button" onClick={() => setAttempt((value) => value + 1)}>Try again</button>
        <Link to="/login">Return to sign in</Link>
      </main>
    )
  }

  return <>{children}</>
}

export default ProtectedDashboardRoute
