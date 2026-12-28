import { lazy, Suspense, useEffect, useState } from 'react'
import { Navigate } from 'react-router-dom'
import LoadingScreen from '../../components/common/LoadingScreen'

const StudentDashboard = lazy(() => import('../student/StudentDashboard'))
const TeacherDashboard = lazy(() => import('../teacher/TeacherDashboard'))
const SchoolAdminDashboard = lazy(() => import('../school-admin/SchoolAdminDashboard'))
const PlatformAdminDashboard = lazy(() => import('../platform-admin/PlatformAdminDashboard'))

type DashboardRole = 'student' | 'teacher' | 'school_admin' | 'platform_admin'
type IdentityResponse = {
  identity: { id: string; role: DashboardRole }
  permissions: Record<string, boolean>
  capabilities: string[]
}

const SESSION_KEYS: Record<string, string> = {
  school: 'kidstech.school.session',
  teacher: 'kidstech.teacher.session',
  platform: 'kidstech.platform.session',
}

const UnifiedDashboard = () => {
  const [identity, setIdentity] = useState<IdentityResponse | null>(null)
  const [status, setStatus] = useState<'loading' | 'error' | 'denied'>('loading')
  const [loginPath, setLoginPath] = useState('/login')

  useEffect(() => {
    const activeSession = sessionStorage.getItem('kidstech.active.session') ?? ''
    const orderedKeys = [
      ...(SESSION_KEYS[activeSession] ? [SESSION_KEYS[activeSession]] : []),
      ...Object.values(SESSION_KEYS).filter((key) => key !== SESSION_KEYS[activeSession]),
    ]
    const candidates = orderedKeys
      .map((key) => ({ key, token: sessionStorage.getItem(key) }))
      .filter((candidate): candidate is { key: string; token: string } => Boolean(candidate.token))
    let cancelled = false

    const resolveIdentity = async () => {
      for (const candidate of candidates) {
        try {
          const response = await fetch('/api/dashboard/identity', {
            headers: { Accept: 'application/json', Authorization: `Bearer ${candidate.token}` },
            cache: 'no-store',
          })
          if (response.status === 401) continue
          if (response.status === 403) {
            if (!cancelled) setStatus('denied')
            return
          }
          if (!response.ok) throw new Error('Dashboard identity could not be verified.')
          const data: unknown = await response.json()
          if (typeof data !== 'object' || data === null || !('identity' in data)
            || typeof data.identity !== 'object' || data.identity === null
            || !('role' in data.identity)
            || !['student', 'teacher', 'school_admin', 'platform_admin'].includes(String(data.identity.role))
            || !('permissions' in data) || typeof data.permissions !== 'object' || data.permissions === null
            || (data.permissions as Record<string, unknown>)['dashboard.view'] !== true) {
            if (!cancelled) setStatus('denied')
            return
          }
          const resolved = data as IdentityResponse
          if (!cancelled) {
            sessionStorage.setItem('kidstech.active.session', candidate.key === SESSION_KEYS.platform ? 'platform' : candidate.key === SESSION_KEYS.teacher ? 'teacher' : 'school')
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

  if (status === 'loading' && !identity) return <LoadingScreen message='Loading your unified dashboard...' />
  if (status === 'error') return <main role='alert'><h1>Dashboard temporarily unavailable</h1><p>We could not verify your account. Check your connection and try again.</p><button type='button' onClick={() => window.location.reload()}>Try again</button></main>
  if (status === 'denied' || !identity) return <Navigate to={loginPath} replace />

  const workspace = {
    student: <StudentDashboard />,
    teacher: <TeacherDashboard />,
    school_admin: <SchoolAdminDashboard />,
    platform_admin: <PlatformAdminDashboard />,
  }[identity.identity.role]

  return <Suspense fallback={<LoadingScreen message='Opening your workspace...' />}>{workspace}</Suspense>
}

export default UnifiedDashboard
