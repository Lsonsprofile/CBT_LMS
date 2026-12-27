import { Router } from 'express'
import { z } from 'zod'
import { platformPool, withSchoolTransaction } from '../config/database.js'
import { requirePlatformAdmin, requireSuperAdmin } from '../middleware/platform-auth.js'

const router = Router()
router.use(requirePlatformAdmin, requireSuperAdmin)

const roles = ['school_admin', 'teacher', 'student'] as const
const permissionKeys = [
  'dashboard.view',
  'students.view', 'students.create', 'students.edit', 'students.delete', 'students.reset_password',
  'teachers.view', 'teachers.approve', 'teachers.reject',
  'academics.view',
  'academics.courses.create', 'academics.courses.edit', 'academics.courses.delete',
  'academics.subjects.create', 'academics.subjects.edit', 'academics.subjects.delete',
  'academics.assign_students', 'academics.assign_teachers',
  'exams.view', 'exams.manage', 'results.view',
  'settings.view', 'settings.manage',
  'messages.view', 'messages.send', 'messages.manage',
  'profile.view', 'profile.edit',
  'teacher.subjects.view', 'teacher.class.view',
  'student.courses.view', 'student.materials.view', 'student.assignments.view',
  'student.exams.view', 'student.results.view', 'student.timetable.view',
  'student.notifications.view', 'student.settings.view', 'student.settings.edit',
] as const

const permissionSchema = z.record(z.string(), z.boolean()).superRefine((value, context) => {
  for (const key of Object.keys(value)) {
    if (!permissionKeys.includes(key as typeof permissionKeys[number])) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: [key], message: 'Unknown permission.' })
    }
  }
})

router.get('/users', async (request, response, next) => {
  if (!platformPool) return response.status(503).json({ message: 'Platform administration is not configured.' })
  const parsed = z.object({ role: z.enum(roles) }).safeParse(request.query)
  if (!parsed.success) return response.status(400).json({ message: 'Select a valid user role.' })
  try {
    const result = await platformPool.query(
      `SELECT account.id, account.first_name AS "firstName",
              account.last_name AS "lastName", account.username, account.email,
              account.role, COALESCE(access_grant.permissions, '{}'::jsonb) AS permissions
       FROM public.users AS account
       LEFT JOIN public.user_access_permissions AS access_grant ON access_grant.user_id = account.id
       WHERE account.role = $1
       ORDER BY account.first_name, account.last_name, account.username
       LIMIT 500`,
      [parsed.data.role],
    )
    response.setHeader('Cache-Control', 'no-store')
    response.json({ users: result.rows, permissionKeys })
  } catch (error) { next(error) }
})

router.put('/users/:userId', async (request, response, next) => {
  if (!platformPool) return response.status(503).json({ message: 'Platform administration is not configured.' })
  const userId = z.string().uuid().safeParse(request.params.userId)
  const parsed = z.object({
    role: z.enum(roles),
    permissions: permissionSchema,
  }).strict().safeParse(request.body)
  if (!userId.success || !parsed.success) {
    const validationIssues = [
      ...(!userId.success ? userId.error.issues.map((issue) => `userId: ${issue.message}`) : []),
      ...(!parsed.success ? parsed.error.issues.map((issue) => `${issue.path.join('.') || 'request'}: ${issue.message}`) : []),
    ]
    return response.status(400).json({
      message: `Invalid permission request: ${validationIssues.join('; ')}`,
    })
  }
  try {
    const client = await platformPool.connect()
    try {
      await client.query('BEGIN')
      const account = await client.query(
        'SELECT id FROM public.users WHERE id = $1 AND role = $2 FOR UPDATE',
        [userId.data, parsed.data.role],
      )
      if (account.rowCount !== 1) {
        await client.query('ROLLBACK')
        return response.status(404).json({ message: 'User not found for the selected role.' })
      }
      await client.query(
        `INSERT INTO public.user_access_permissions (user_id, role, permissions, granted_by, updated_at)
         VALUES ($1, $2, $3::jsonb, $4, NOW())
         ON CONFLICT (user_id) DO UPDATE
         SET role = EXCLUDED.role, permissions = EXCLUDED.permissions,
             granted_by = EXCLUDED.granted_by, updated_at = NOW()`,
        [userId.data, parsed.data.role, JSON.stringify(parsed.data.permissions), response.locals.platformAdmin.id],
      )
      await client.query('COMMIT')
      if (parsed.data.role === 'teacher') {
        await platformPool.query(
          'UPDATE teacher_sessions SET revoked_at = NOW() WHERE teacher_id = $1 AND revoked_at IS NULL',
          [userId.data],
        )
      } else {
        const account = await platformPool.query<{ school_id: string | null }>(
          'SELECT school_id FROM public.users WHERE id = $1 AND role = $2 LIMIT 1',
          [userId.data, parsed.data.role],
        )
        const schoolId = account.rows[0]?.school_id
        if (schoolId) {
          await withSchoolTransaction(schoolId, (schoolClient) =>
            schoolClient.query(
              'UPDATE school_user_sessions SET revoked_at = NOW() WHERE school_id = $1 AND user_id = $2 AND revoked_at IS NULL',
              [schoolId, userId.data],
            ),
          )
        }
      }
      response.setHeader('Cache-Control', 'no-store')
      response.json({
        message: 'Permissions updated. The user must sign in again for the new access rules to take effect.',
        userId: userId.data,
        permissions: parsed.data.permissions,
        sessionRevoked: true,
      })
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally { client.release() }
  } catch (error) { next(error) }
})

export default router
