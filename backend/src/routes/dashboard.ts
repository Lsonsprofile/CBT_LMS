import { Router } from 'express'
import { createHash } from 'node:crypto'
import { pool, platformPool, withSchoolTransaction } from '../config/database.js'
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
    // School-user sessions cover students and School Admins. The database
    // resolves the account and tenant from the opaque session hash.
    const schoolResult = await pool.query<SchoolSession>(
      'SELECT * FROM find_school_user_session($1)',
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

      const permissions = await getUserPermissions(session.user_id, session.role)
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

      const permissions = await getUserPermissions(session.teacher_id, 'teacher')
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
