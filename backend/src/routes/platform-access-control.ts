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
  'academics.classes.create', 'academics.classes.edit', 'academics.classes.delete',
  'academics.courses.create', 'academics.courses.edit', 'academics.courses.delete',
  'academics.subjects.create', 'academics.subjects.edit', 'academics.subjects.delete',
  'academics.assign_students', 'academics.assign_teachers',
  'timetable.view', 'timetable.manage',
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
      'SELECT * FROM public.platform_list_access_control_users($1, $2)',
      [parsed.data.role, response.locals.platformAdmin.id],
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

  let schoolId: string | null
  try {
    const client = await platformPool.connect()
    try {
      await client.query('BEGIN')
      const updated = await client.query<{ school_id: string | null }>(
        'SELECT school_id FROM public.platform_set_access_control_permissions($1, $2, $3::jsonb, $4)',
        [
          userId.data,
          parsed.data.role,
          JSON.stringify(parsed.data.permissions),
          response.locals.platformAdmin.id,
        ],
      )
      if (updated.rowCount !== 1) {
        await client.query('ROLLBACK')
        return response.status(404).json({ message: 'User not found for the selected role.' })
      }
      schoolId = updated.rows[0].school_id
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined)
      throw error
    } finally {
      client.release()
    }

    // Revoke existing sessions so a changed grant set is reloaded on next sign-in.
    if (parsed.data.role === 'teacher') {
      await platformPool.query(
        'UPDATE teacher_sessions SET revoked_at = NOW() WHERE teacher_id = $1 AND revoked_at IS NULL',
        [userId.data],
      )
    } else if (schoolId) {
      await withSchoolTransaction(schoolId, (schoolClient) =>
        schoolClient.query(
          'UPDATE school_user_sessions SET revoked_at = NOW() WHERE school_id = $1 AND user_id = $2 AND revoked_at IS NULL',
          [schoolId, userId.data],
        ),
      )
    }

    response.setHeader('Cache-Control', 'no-store')
    response.json({
      message: 'Permissions updated. The user must sign in again for the new access rules to take effect.',
      userId: userId.data,
      permissions: parsed.data.permissions,
      sessionRevoked: true,
    })
  } catch (error) { next(error) }
})

export default router
