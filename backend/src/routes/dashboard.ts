import { Router } from 'express'
import { createHash } from 'node:crypto'
import { pool, platformPool, withSchoolTransaction, withMembershipTransaction, isV2DatabaseNotReady } from '../config/database.js'
import { getUserPermissions, type ManagedUserRole } from '../middleware/user-permissions.js'

const router = Router()

type SchoolSession = {
  session_id: string
  school_id: string | null
  user_id: string
  first_name: string
  middle_name: string | null
  last_name: string
  role: ManagedUserRole
  username: string
  email: string | null
}

type TeacherSession = {
  session_id: string
  teacher_id: string
  school_id: string | null
  first_name: string
  last_name: string
  email: string | null
}

type PlatformAdminSession = {
  id: string
  username: string
  email: string | null
  isSuperAdmin: boolean
}

const PLATFORM_ADMIN_CAPABILITIES = [
  'dashboard.view',
  'platform.schools.view',
  'platform.users.view',
  'platform.administrators.view',
  'platform.school_admin_applications.view',
  'platform.teachers.view',
  'platform.courses.view',
  'platform.question_bank.view',
  'platform.examinations.view',
  'platform.audit_logs.view',
  'platform.notifications.view',
  'messages.view',
  'platform.support.view',
  'platform.settings.view',
  'profile.view',
] as const

router.get('/identity', async (request, response, next) => {
  const match = request.get('authorization')?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)
  if (!match) {
    response.status(401).json({ message: 'Authentication required.' })
    return
  }

  const tokenHash = createHash('sha256').update(match[1]).digest('hex')

  try {
    // Canonical v2 sessions are authoritative. Resolve identity and the active
    // membership from the database; never accept role or school context from
    // the browser.
    let hasCanonicalSession = false
    try {
      const canonicalExists = await pool.query<{ exists: boolean }>(
        'SELECT app.auth_session_exists($1) AS exists',
        [tokenHash],
      )
      hasCanonicalSession = canonicalExists.rows[0]?.exists === true
    } catch (error) {
      if (!isV2DatabaseNotReady(error)) throw error

      // The legacy school-session resolver also lives in the app schema.
      // Do not fall through to it when the v2 database objects are missing.
      response.status(503).json({
        message: 'The service is temporarily unavailable because the database is not ready.',
      })
      return
    }

    if (hasCanonicalSession) {
      const resolved = await pool.query<{
        session_id: string
        user_id: string
        membership_id: string
      }>('SELECT * FROM app.resolve_auth_session($1)', [tokenHash])

      if (resolved.rowCount !== 1) {
        response.status(401).json({ message: 'Invalid or expired session.' })
        return
      }

      const canonical = await withMembershipTransaction(
        resolved.rows[0].user_id,
        resolved.rows[0].membership_id,
        async (client, context) => {
          const accountResult = await client.query<{
            id: string
            first_name: string
            middle_name: string | null
            last_name: string
            username: string
            email: string | null
            role: string
          }>(
            `SELECT id, first_name, middle_name, last_name, username, email, role
             FROM public.users
             WHERE id = $1 AND status = 'active'
             LIMIT 1`,
            [resolved.rows[0].user_id],
          )
          if (accountResult.rowCount !== 1) return null

          const permissionResult = await client.query<{
            key: string
            granted: boolean
          }>(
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
            [resolved.rows[0].user_id, resolved.rows[0].membership_id, context.schoolId],
          )

          await client.query(
            'UPDATE public.auth_sessions SET last_used_at = NOW() WHERE id = $1 AND user_id = $2',
            [resolved.rows[0].session_id, resolved.rows[0].user_id],
          )

          const permissions = Object.fromEntries(
            permissionResult.rows.map((item) => [item.key, item.granted === true]),
          ) as Record<string, boolean>
          const account = accountResult.rows[0]
          const profileVisible = permissions['profile.view'] === true

          return {
            identity: {
              id: account.id,
              schoolId: context.schoolId,
              firstName: account.first_name,
              middleName: account.middle_name,
              lastName: account.last_name,
              username: profileVisible ? account.username : '',
              email: profileVisible ? account.email : null,
              role: context.role,
            },
            permissions,
            capabilities: Object.keys(permissions).filter((key) => permissions[key] === true),
          }
        },
      )

      if (!canonical) {
        response.status(403).json({ message: 'The active membership is not permitted to access this dashboard.' })
        return
      }
      if (!['student', 'teacher', 'school_admin', 'platform_admin'].includes(canonical.identity.role)) {
        response.status(403).json({ message: 'This account role cannot access the dashboard.' })
        return
      }
      if (canonical.permissions['dashboard.view'] !== true) {
        response.status(403).json({ message: 'Dashboard access is not enabled for this account.' })
        return
      }

      response.setHeader('Cache-Control', 'no-store')
      response.json(canonical)
      return
    }

    // School-user sessions cover students and School Admins. The database
    // resolves the account and tenant from the opaque session hash.
    const schoolResult = await pool.query<SchoolSession>(
      'SELECT * FROM app.resolve_legacy_school_user_session($1)',
      [tokenHash],
    )

    if (schoolResult.rowCount === 1) {
      const session = schoolResult.rows[0]
      if (session.school_id) {
        await withSchoolTransaction(session.school_id, async (client) => {
          await client.query(
            'UPDATE school_user_sessions SET last_used_at = NOW() WHERE id = $1',
            [session.session_id],
          )
        })
      }

      const permissions = await getUserPermissions(session.user_id, session.role, undefined, session.school_id)
      if (permissions['dashboard.view'] !== true) {
        response.status(403).json({ message: 'Dashboard access is not enabled for this account.' })
        return
      }

      response.setHeader('Cache-Control', 'no-store')
      response.json({
        identity: {
          id: session.user_id,
          schoolId: session.school_id,
          firstName: session.first_name,
          middleName: session.middle_name,
          lastName: session.last_name,
          username: permissions['profile.view'] === true ? session.username : '',
          email: permissions['profile.view'] === true ? session.email : null,
          role: session.role,
        },
        permissions,
        capabilities: Object.keys(permissions).filter((permission) => permissions[permission] === true),
      })
      return
    }

    if (!platformPool) {
      response.status(401).json({ message: 'Invalid or expired session.' })
      return
    }

    // Teacher invitations create teacher_sessions, which are distinct from
    // school_user_sessions and platform administrator sessions.
    const teacherResult = await platformPool.query<TeacherSession>(
      'SELECT * FROM find_teacher_session($1)',
      [tokenHash],
    )

    if (teacherResult.rowCount === 1) {
      const session = teacherResult.rows[0]
      await platformPool.query(
        'UPDATE teacher_sessions SET last_used_at = NOW() WHERE id = $1',
        [session.session_id],
      )

      const permissions = await getUserPermissions(session.teacher_id, 'teacher', undefined, session.school_id)
      if (permissions['dashboard.view'] !== true) {
        response.status(403).json({ message: 'Dashboard access is not enabled for this account.' })
        return
      }

      response.setHeader('Cache-Control', 'no-store')
      response.json({
        identity: {
          id: session.teacher_id,
          schoolId: permissions['profile.view'] === true || permissions['teacher.subjects.view'] === true || permissions['teacher.class.view'] === true
            ? session.school_id
            : null,
          firstName: session.first_name,
          lastName: session.last_name,
          email: permissions['profile.view'] === true ? session.email : null,
          role: 'teacher',
        },
        permissions,
        capabilities: Object.keys(permissions).filter((permission) => permissions[permission] === true),
      })
      return
    }

    // Platform administrators use their own session store and account table.
    const platformResult = await platformPool.query<PlatformAdminSession>(
      `SELECT admin.id, admin.username, admin.email,
              admin.is_super_admin AS "isSuperAdmin"
       FROM platform_admin_sessions AS session
       JOIN platform_admins AS admin
         ON admin.id = session.platform_admin_id
       WHERE session.token_hash = $1
         AND session.revoked_at IS NULL
         AND session.expires_at > NOW()
         AND admin.status = 'active'
       LIMIT 1`,
      [tokenHash],
    )

    if (platformResult.rowCount !== 1) {
      response.status(401).json({ message: 'Invalid or expired session.' })
      return
    }

    const admin = platformResult.rows[0]
    await platformPool.query(
      'UPDATE platform_admin_sessions SET last_used_at = NOW() WHERE token_hash = $1',
      [tokenHash],
    )

    const capabilities = [
      ...PLATFORM_ADMIN_CAPABILITIES,
      ...(admin.isSuperAdmin ? ['platform.access_control.view'] : []),
    ]
    const permissions = Object.fromEntries(capabilities.map((capability) => [capability, true]))

    response.setHeader('Cache-Control', 'no-store')
    response.json({
      identity: {
        id: admin.id,
        username: admin.username,
        email: admin.email,
        role: 'platform_admin',
        isSuperAdmin: admin.isSuperAdmin,
      },
      permissions,
      capabilities,
    })
  } catch (error) {
    next(error)
  }
})

export default router
