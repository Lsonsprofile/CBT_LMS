import { Router } from 'express'
import { z } from 'zod'
import { withSchoolMembershipTransaction } from '../config/database.js'
import { requireSchoolUser, type SchoolUserIdentity } from '../middleware/school-auth.js'
import { requireUserPermission } from '../middleware/user-permissions.js'

const router = Router()
const idSchema = z.string().uuid()
const entrySchema = z.object({
  classId: idSchema,
  subjectId: idSchema,
  teacherId: idSchema,
  dayOfWeek: z.number().int().min(1).max(7),
  startTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a valid 24-hour start time.'),
  endTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a valid 24-hour end time.'),
  room: z.string().trim().max(80).optional().nullable(),
}).strict().refine((value) => value.endTime > value.startTime, {
  path: ['endTime'],
  message: 'End time must be later than start time.',
})

router.use(requireSchoolUser, (request, response, next) => {
  const user = response.locals.schoolUser as SchoolUserIdentity | undefined
  if (user?.role !== 'school_admin') {
    response.status(403).json({ message: 'School administrator access required.' })
    return
  }
  next()
})

router.get('/', requireUserPermission('timetable.view'), async (_request, response, next) => {
  const user = response.locals.schoolUser as SchoolUserIdentity
  try {
    const data = await withSchoolMembershipTransaction(user.id, user.schoolId, async (client) => {
      const [entries, classes, subjects, teachers, classCourses] = await Promise.all([
        client.query(
          `SELECT entry.id, entry.class_id AS "classId", class.name AS "className",
                  entry.subject_id AS "subjectId", subject.name AS "subjectName",
                  entry.teacher_id AS "teacherId",
                  CONCAT(teacher.first_name, ' ', teacher.last_name) AS "teacherName",
                  entry.day_of_week AS "dayOfWeek",
                  TO_CHAR(entry.start_time, 'HH24:MI') AS "startTime",
                  TO_CHAR(entry.end_time, 'HH24:MI') AS "endTime",
                  entry.room, entry.status
           FROM timetable_entries AS entry
           JOIN classes AS class
             ON class.id = entry.class_id AND class.school_id = entry.school_id
           JOIN subjects AS subject
             ON subject.id = entry.subject_id
           JOIN users AS teacher
             ON teacher.id = entry.teacher_id AND teacher.school_id = entry.school_id
           WHERE entry.school_id = $1
           ORDER BY entry.day_of_week, entry.start_time, class.name`,
          [user.schoolId],
        ),
        client.query('SELECT id, name FROM classes WHERE school_id = $1 ORDER BY name', [user.schoolId]),
        client.query(
          `SELECT id, course_id AS "courseId", name FROM subjects WHERE status = 'active' ORDER BY name`,
        ),
        client.query(
          `SELECT DISTINCT teacher.id,
                  teacher.first_name AS "firstName",
                  teacher.last_name AS "lastName"
           FROM users AS teacher
           JOIN teacher_assignments AS assignment
             ON assignment.teacher_id = teacher.id
            AND assignment.school_id = $1
            AND assignment.role_type = 'subject_teacher'
           WHERE teacher.school_id = $1
             AND teacher.role = 'teacher' AND teacher.status = 'active'
           ORDER BY teacher.first_name, teacher.last_name`,
          [user.schoolId],
        ),
        client.query(
          `SELECT class_id AS "classId", course_id AS "courseId"
           FROM class_courses WHERE school_id = $1 AND status = 'active'`,
          [user.schoolId],
        ),
      ])
      return {
        entries: entries.rows,
        classes: classes.rows,
        subjects: subjects.rows,
        teachers: teachers.rows,
        classCourses: classCourses.rows,
      }
    })
    response.setHeader('Cache-Control', 'no-store')
    response.json(data)
  } catch (error) { next(error) }
})

async function validateAssignments(
  client: import('pg').PoolClient,
  schoolId: string,
  value: z.infer<typeof entrySchema>,
): Promise<boolean> {
  const result = await client.query(
    `SELECT 1
     FROM classes AS class
     JOIN subjects AS subject
       ON subject.id = $2 AND subject.school_id = $1
     JOIN class_courses AS class_course
       ON class_course.class_id = class.id
      AND class_course.course_id = subject.course_id
      AND class_course.school_id = $1
     JOIN users AS teacher
       ON teacher.id = $3 AND teacher.school_id = $1
      AND teacher.role = 'teacher' AND teacher.status = 'active'
     JOIN teacher_assignments AS assignment
       ON assignment.subject_id = subject.id
      AND assignment.teacher_id = teacher.id
      AND assignment.class_id = class.id
      AND assignment.school_id = $1
      AND assignment.role_type = 'subject_teacher'
     WHERE class.id = $4 AND class.school_id = $1
     LIMIT 1`,
    [schoolId, value.subjectId, value.teacherId, value.classId],
  )
  return result.rowCount === 1
}

async function hasScheduleConflict(
  client: import('pg').PoolClient,
  schoolId: string,
  value: z.infer<typeof entrySchema>,
  excludeId?: string,
): Promise<boolean> {
  const result = await client.query(
    `SELECT 1
     FROM timetable_entries
     WHERE school_id = $1 AND day_of_week = $2
       AND ($6::uuid IS NULL OR id <> $6::uuid)
       AND (class_id = $3 OR teacher_id = $4)
       AND start_time < $5::time
       AND end_time > $7::time
     LIMIT 1`,
    [schoolId, value.dayOfWeek, value.classId, value.teacherId,
      value.endTime, excludeId ?? null, value.startTime],
  )
  return (result.rowCount ?? 0) > 0
}

router.post('/', requireUserPermission('timetable.manage'), async (request, response, next) => {
  const parsed = entrySchema.safeParse(request.body)
  if (!parsed.success) {
    response.status(400).json({ message: 'Provide a valid class, subject, teacher, day and time range.' })
    return
  }
  const user = response.locals.schoolUser as SchoolUserIdentity
  try {
    const entry = await withSchoolMembershipTransaction(user.id, user.schoolId, async (client) => {
      if (!await validateAssignments(client, user.schoolId, parsed.data)) return { error: 'assignment' as const }
      if (await hasScheduleConflict(client, user.schoolId, parsed.data)) return { error: 'conflict' as const }
      const result = await client.query(
        `INSERT INTO timetable_entries
           (school_id, class_id, subject_id, teacher_id, day_of_week,
            start_time, end_time, room, created_by)
         VALUES ($1, $2, $3, $4, $5, $6::time, $7::time, $8, $9)
         RETURNING id`,
        [user.schoolId, parsed.data.classId, parsed.data.subjectId, parsed.data.teacherId,
          parsed.data.dayOfWeek, parsed.data.startTime, parsed.data.endTime,
          parsed.data.room || null, user.id],
      )
      return { id: result.rows[0].id }
    })
    if ('error' in entry) {
      response.status(entry.error === 'conflict' ? 409 : 400).json({
        message: entry.error === 'conflict'
          ? 'This class or teacher already has a timetable entry during that time.'
          : "The subject's course must be assigned to the selected class, and the teacher must be assigned to that subject.",
      })
      return
    }
    response.status(201).json({ id: entry.id, message: 'Timetable entry created as a draft.' })
  } catch (error) { next(error) }
})

router.patch('/:id', requireUserPermission('timetable.manage'), async (request, response, next) => {
  const id = idSchema.safeParse(request.params.id)
  const parsed = entrySchema.safeParse(request.body)
  if (!id.success || !parsed.success) {
    response.status(400).json({ message: 'Provide a valid timetable entry and complete schedule details.' })
    return
  }
  const user = response.locals.schoolUser as SchoolUserIdentity
  try {
    const outcome = await withSchoolMembershipTransaction(user.id, user.schoolId, async (client) => {
      if (!await validateAssignments(client, user.schoolId, parsed.data)) return 'assignment'
      if (await hasScheduleConflict(client, user.schoolId, parsed.data, id.data)) return 'conflict'
      const result = await client.query(
        `UPDATE timetable_entries
         SET class_id = $3, subject_id = $4, teacher_id = $5,
             day_of_week = $6, start_time = $7::time, end_time = $8::time,
             room = $9, updated_at = NOW()
         WHERE id = $1 AND school_id = $2
         RETURNING id`,
        [id.data, user.schoolId, parsed.data.classId, parsed.data.subjectId,
          parsed.data.teacherId, parsed.data.dayOfWeek, parsed.data.startTime,
          parsed.data.endTime, parsed.data.room || null],
      )
      return result.rowCount === 1 ? 'updated' : 'missing'
    })
    if (outcome !== 'updated') {
      response.status(outcome === 'conflict' ? 409 : outcome === 'missing' ? 404 : 400).json({
        message: outcome === 'conflict'
          ? 'This class or teacher already has a timetable entry during that time.'
          : outcome === 'missing'
            ? 'Timetable entry not found in your school.'
            : 'The selected class, subject and assigned teacher must belong to your school.',
      })
      return
    }
    response.json({ message: 'Timetable entry updated.' })
  } catch (error) { next(error) }
})

router.patch('/:id/status', requireUserPermission('timetable.manage'), async (request, response, next) => {
  const id = idSchema.safeParse(request.params.id)
  const parsed = z.object({ status: z.enum(['draft', 'published']) }).strict().safeParse(request.body)
  if (!id.success || !parsed.success) {
    response.status(400).json({ message: 'Provide a valid timetable entry and publication status.' })
    return
  }
  const user = response.locals.schoolUser as SchoolUserIdentity
  try {
    const result = await withSchoolMembershipTransaction(user.id, user.schoolId, (client) =>
      client.query(
        `UPDATE timetable_entries SET status = $3, updated_at = NOW()
         WHERE id = $1 AND school_id = $2 RETURNING id`,
        [id.data, user.schoolId, parsed.data.status],
      ),
    )
    if (result.rowCount !== 1) {
      response.status(404).json({ message: 'Timetable entry not found in your school.' })
      return
    }
    response.json({ message: parsed.data.status === 'published' ? 'Timetable entry published.' : 'Timetable entry returned to draft.' })
  } catch (error) { next(error) }
})

router.delete('/:id', requireUserPermission('timetable.manage'), async (request, response, next) => {
  const id = idSchema.safeParse(request.params.id)
  if (!id.success) {
    response.status(400).json({ message: 'Invalid timetable entry identifier.' })
    return
  }
  const user = response.locals.schoolUser as SchoolUserIdentity
  try {
    const result = await withSchoolMembershipTransaction(user.id, user.schoolId, (client) =>
      client.query('DELETE FROM timetable_entries WHERE id = $1 AND school_id = $2 RETURNING id', [id.data, user.schoolId]),
    )
    if (result.rowCount !== 1) {
      response.status(404).json({ message: 'Timetable entry not found in your school.' })
      return
    }
    response.status(204).end()
  } catch (error) { next(error) }
})

export default router
