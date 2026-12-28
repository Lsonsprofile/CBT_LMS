import type { RequestHandler } from 'express'
import { withMembershipTransaction, withSchoolMembershipTransaction } from '../config/database.js'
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
  schoolId?: string | null,
): Promise<Record<string, boolean>> {
  if (membershipId) return getCanonicalPermissions(userId, membershipId)

  // Legacy sessions must resolve an active tenant membership before reading
  // permissions. Never query the platform connection or trust a role alone.
  if (!schoolId) return {}

  return withSchoolMembershipTransaction(userId, schoolId, async (client, context) => {
    if (context.role !== role) return {}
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
      [userId, context.membershipId, context.schoolId],
    )
    return Object.fromEntries(result.rows.map((item) => [item.key, item.granted === true]))
  })
}

export async function userHasPermission(
  userId: string,
  role: ManagedUserRole,
  permission: string,
  membershipId?: string,
  schoolId?: string | null,
): Promise<boolean> {
  const permissions = await getUserPermissions(userId, role, membershipId, schoolId)
  return permissions[permission] === true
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
