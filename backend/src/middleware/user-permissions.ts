import type { RequestHandler } from 'express'
import { platformPool, withMembershipTransaction } from '../config/database.js'
import type { SchoolUserIdentity } from './school-auth.js'

export type ManagedUserRole = 'school_admin' | 'teacher' | 'student'

async function getCanonicalPermissions(
  userId: string,
  membershipId: string,
): Promise<Record<string, boolean>> {
  return withMembershipTransaction(userId, membershipId, async (client, context) => {
    const result = await client.query<{ key: string; granted: boolean }>(
      `SELECT permission.key,
              CASE
                WHEN override.effect = 'deny' THEN FALSE
                WHEN override.effect = 'allow' THEN TRUE
                ELSE role_permission.permission_id IS NOT NULL
              END AS granted
       FROM public.permissions AS permission
       LEFT JOIN public.role_permissions AS role_permission
         ON role_permission.permission_id = permission.id
        AND role_permission.role_id = (
          SELECT membership.role_id
          FROM public.school_memberships AS membership
          WHERE membership.id = $2 AND membership.user_id = $1
        )
       LEFT JOIN public.user_permission_overrides AS override
         ON override.permission_id = permission.id
        AND override.user_id = $1
        AND override.school_id IS NOT DISTINCT FROM $3::UUID
       ORDER BY permission.key`,
      [userId, membershipId, context.schoolId],
    )
    return Object.fromEntries(result.rows.map((item) => [item.key, item.granted === true]))
  })
}

export async function getUserPermissions(
  userId: string,
  role: ManagedUserRole,
  membershipId?: string,
): Promise<Record<string, boolean>> {
  if (membershipId) return getCanonicalPermissions(userId, membershipId)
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
  membershipId?: string,
): Promise<boolean> {
  if (membershipId) {
    const permissions = await getCanonicalPermissions(userId, membershipId)
    return permissions[permission] === true
  }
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
    const session = response.locals.schoolSession as { membershipId?: string } | undefined
    try {
      const allowed = await userHasPermission(user.id, user.role, permission, session?.membershipId)
      if (!allowed) {
        response.status(403).json({ message: 'This action is not permitted.' })
        return
      }
      next()
    } catch (error) { next(error) }
  }
