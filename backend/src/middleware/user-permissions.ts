import type { RequestHandler } from 'express'
import { platformPool } from '../config/database.js'
import type { SchoolUserIdentity } from './school-auth.js'

export type ManagedUserRole = 'school_admin' | 'teacher' | 'student'

export async function getUserPermissions(
  userId: string,
  role: ManagedUserRole,
): Promise<Record<string, boolean>> {
  if (!platformPool) return {}
  const result = await platformPool.query<{ permissions: Record<string, boolean> }>(
    `SELECT permissions FROM public.user_access_permissions
     WHERE user_id = $1 AND role = $2 LIMIT 1`,
    [userId, role],
  )
  return result.rows[0]?.permissions ?? {}
}

export async function userHasPermission(
  userId: string,
  role: ManagedUserRole,
  permission: string,
): Promise<boolean> {
  if (!platformPool) return false
  const result = await platformPool.query<{ granted: boolean }>(
    `SELECT COALESCE((permissions ->> $3)::boolean, FALSE) AS granted
     FROM public.user_access_permissions
     WHERE user_id = $1 AND role = $2 LIMIT 1`,
    [userId, role, permission],
  )
  return result.rows[0]?.granted === true
}

export const requireUserPermission = (permission: string): RequestHandler =>
  async (_request, response, next) => {
    const user = response.locals.schoolUser as SchoolUserIdentity | undefined
    if (!user) {
      response.status(401).json({ message: 'Authentication required.' })
      return
    }
    try {
      const allowed = await userHasPermission(user.id, user.role, permission)
      if (!allowed) {
        response.status(403).json({ message: 'This action is not permitted.' })
        return
      }
      next()
    } catch (error) { next(error) }
  }
