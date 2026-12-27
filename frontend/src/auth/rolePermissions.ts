export type DashboardRole = 'student' | 'teacher' | 'school_admin' | 'platform_admin'

export const ROLE_HOME_PATH: Record<DashboardRole, string> = {
  student: '/student/dashboard',
  teacher: '/teacher/dashboard',
  school_admin: '/school-admin',
  platform_admin: '/ktg-control-room/dashboard',
}

export const ROLE_LOGIN_PATH: Record<DashboardRole, string> = {
  student: '/login',
  teacher: '/login',
  school_admin: '/login',
  platform_admin: '/platform-admin/login',
}

/**
 * Dashboard routes are deliberately declared in one place. These rules control
 * frontend route entry; every protected API must still authenticate and
 * authorize the request independently on the server.
 */
export const ROLE_ROUTE_PERMISSIONS: Record<DashboardRole, readonly string[]> = {
  student: ['/student/dashboard'],
  teacher: ['/teacher/dashboard'],
  school_admin: ['/school-admin', '/schools/:schoolId/admin', '/students/:id'],
  platform_admin: ['/ktg-control-room/dashboard', '/ktg-control-room/teacher-registration'],
}

const routeMatches = (pattern: string, pathname: string): boolean => {
  const patternParts = pattern.split('/').filter(Boolean)
  const pathParts = pathname.split('/').filter(Boolean)
  return patternParts.length === pathParts.length
    && patternParts.every((part, index) => part.startsWith(':') || part === pathParts[index])
}

export const canRoleAccessPath = (role: DashboardRole, pathname: string): boolean =>
  ROLE_ROUTE_PERMISSIONS[role].some((pattern) => routeMatches(pattern, pathname))
