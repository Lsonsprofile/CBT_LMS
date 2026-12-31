import assert from 'node:assert/strict'
import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto'
import { after, test } from 'node:test'
import pg from 'pg'

const setupUrl = process.env.TEST_DATABASE_URL
const appUrl = process.env.TEST_APP_DATABASE_URL
const setupPool = setupUrl ? new pg.Pool({ connectionString: setupUrl, max: 5 }) : null

after(async () => { await setupPool?.end() })

test('School Admin academic routes retain scoped CRUD and assignment workflows under RLS', {
  skip: !setupUrl || !appUrl,
}, async () => {
  const suffix = randomUUID()
  const schoolIds: string[] = []
  const userIds: string[] = []
  const classIds: string[] = []
  const courseIds: string[] = []
  const subjectIds: string[] = []
  const materialIds: string[] = []
  let membershipId: string | undefined
  let server: import('node:http').Server | undefined
  const token = randomBytes(32).toString('base64url')
  const tokenHash = createHash('sha256').update(token).digest('hex')

  const createSchool = async (index: number) => {
    const result = await setupPool!.query<{ id: string }>(
      `INSERT INTO public.schools (name, slug, school_code, registration_enabled, status)
       VALUES ($1, $2, $3, FALSE, 'active') RETURNING id`,
      [`Academic RLS ${suffix} ${index}`, `academic-rls-${suffix}-${index}`, String(randomInt(100000, 1000000))],
    )
    schoolIds.push(result.rows[0].id)
    return result.rows[0].id
  }

  const createUser = async (
    schoolId: string,
    roleKey: 'school_admin' | 'teacher' | 'student',
    label: string,
  ) => {
    const user = await setupPool!.query<{ id: string }>(
      `INSERT INTO public.users
         (school_id, first_name, last_name, username, email, role, status)
       VALUES ($1, $2, 'Academic RLS', $3, $4, $5, 'active') RETURNING id`,
      [schoolId, label, `academic_rls_${label}_${suffix}`, `academic_rls_${label}_${suffix}@example.test`, roleKey],
    )
    const userId = user.rows[0].id
    userIds.push(userId)
    const membership = await setupPool!.query<{ id: string }>(
      `INSERT INTO public.school_memberships (user_id, school_id, role_id, status)
       SELECT $1, $2, role.id, 'active'
         FROM public.roles AS role
        WHERE role.key = $3 AND role.school_id IS NULL
       RETURNING id`,
      [userId, schoolId, roleKey],
    )
    assert.equal(membership.rowCount, 1)
    return { userId, membershipId: membership.rows[0].id }
  }

  const createClass = async (schoolId: string, name: string) => {
    const result = await setupPool!.query<{ id: string }>(
      'INSERT INTO public.classes (school_id, name) VALUES ($1, $2) RETURNING id',
      [schoolId, `${name} ${suffix}`],
    )
    classIds.push(result.rows[0].id)
    return result.rows[0].id
  }

  try {
    const schoolId = await createSchool(1)
    const otherSchoolId = await createSchool(2)
    const classId = await createClass(schoolId, 'Primary class')
    const otherSchoolClassId = await createClass(otherSchoolId, 'Other school class')
    const admin = await createUser(schoolId, 'school_admin', 'admin')
    membershipId = admin.membershipId
    const student = await createUser(schoolId, 'student', 'student')
    const teacher = await createUser(schoolId, 'teacher', 'teacher')

    await setupPool!.query(
      `INSERT INTO public.auth_sessions
         (user_id, membership_id, refresh_token_hash, expires_at)
       VALUES ($1, $2, $3, NOW() + INTERVAL '1 hour')`,
      [admin.userId, membershipId, tokenHash],
    )
    const course = await setupPool!.query<{ id: string }>(
      'INSERT INTO public.courses (name, description) VALUES ($1, $2) RETURNING id',
      [`Academic RLS Course ${suffix}`, 'RLS assignment regression.'],
    )
    courseIds.push(course.rows[0].id)
    const subject = await setupPool!.query<{ id: string }>(
      'INSERT INTO public.subjects (course_id, name) VALUES ($1, $2) RETURNING id',
      [courseIds[0], `Academic RLS Subject ${suffix}`],
    )
    subjectIds.push(subject.rows[0].id)

    process.env.DATABASE_URL = appUrl!
    process.env.PLATFORM_DATABASE_URL = process.env.TEST_PLATFORM_DATABASE_URL ?? ''
    const { default: app } = await import('../src/app.js')
    server = app.listen(0)
    await new Promise<void>((resolve) => server!.once('listening', resolve))
    const address = server.address()
    assert.ok(address && typeof address !== 'string')
    const baseUrl = `http://127.0.0.1:${address.port}/api/school-admin/academic`
    const headers = {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      'Content-Type': 'application/json',
    }

    const created = await fetch(`${baseUrl}/classes`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: `Created ${suffix}` }),
    })
    assert.equal(created.status, 201)
    const createdBody = await created.json() as { class: { id: string; name: string } }
    classIds.push(createdBody.class.id)

    const edited = await fetch(`${baseUrl}/classes/${createdBody.class.id}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ name: `Updated ${suffix}` }),
    })
    assert.equal(edited.status, 200)

    const crossSchoolEdit = await fetch(`${baseUrl}/classes/${otherSchoolClassId}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ name: 'Must not update' }),
    })
    assert.equal(crossSchoolEdit.status, 404)

    const classCourse = { type: 'class-course', classId, courseId: courseIds[0] }
    const classCourseCreate = await fetch(`${baseUrl}/assignments`, {
      method: 'POST', headers, body: JSON.stringify(classCourse),
    })
    assert.equal(classCourseCreate.status, 204)
    const classCourseUpsert = await fetch(`${baseUrl}/assignments`, {
      method: 'POST', headers, body: JSON.stringify(classCourse),
    })
    assert.equal(classCourseUpsert.status, 204)

    const classStudent = { type: 'class-student', classId, studentId: student.userId }
    const enrolmentCreate = await fetch(`${baseUrl}/assignments`, {
      method: 'POST', headers, body: JSON.stringify(classStudent),
    })
    assert.equal(enrolmentCreate.status, 204)
    const enrolmentUpsert = await fetch(`${baseUrl}/assignments`, {
      method: 'POST', headers, body: JSON.stringify(classStudent),
    })
    assert.equal(enrolmentUpsert.status, 204)

    const crossSchoolAssignment = await fetch(`${baseUrl}/assignments`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ ...classStudent, classId: otherSchoolClassId }),
    })
    assert.equal(crossSchoolAssignment.status, 404)

    const subjectTeacher = await fetch(`${baseUrl}/assignments`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        type: 'subject-teacher',
        classId,
        subjectId: subjectIds[0],
        teacherId: teacher.userId,
      }),
    })
    assert.equal(subjectTeacher.status, 204)

    const materialCreate = await fetch(`${baseUrl}/materials`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        classId,
        subjectId: subjectIds[0],
        title: `Revision notes ${suffix}`,
        description: 'Class-specific learning material.',
      }),
    })
    assert.equal(materialCreate.status, 201)
    const materialBody = await materialCreate.json() as { material: { id: string } }
    materialIds.push(materialBody.material.id)

    const materialList = await fetch(`${baseUrl}/materials`, { headers })
    assert.equal(materialList.status, 200)
    const materialListBody = await materialList.json() as { materials: { id: string; title: string }[] }
    assert.ok(materialListBody.materials.some((item) => item.id === materialBody.material.id))

    const crossClassMaterial = await fetch(`${baseUrl}/materials`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        classId: otherSchoolClassId,
        subjectId: subjectIds[0],
        title: 'Must not publish cross-school',
        description: '',
      }),
    })
    assert.equal(crossClassMaterial.status, 404)

    const enrollmentRemoval = await fetch(`${baseUrl}/assignments`, {
      method: 'DELETE', headers, body: JSON.stringify(classStudent),
    })
    assert.equal(enrollmentRemoval.status, 204)

    const classDelete = await fetch(`${baseUrl}/classes/${createdBody.class.id}`, {
      method: 'DELETE', headers,
    })
    assert.equal(classDelete.status, 204)
  } finally {
    if (server) await new Promise<void>((resolve, reject) => server!.close((error) => error ? reject(error) : resolve()))
    if (materialIds.length) await setupPool!.query('DELETE FROM public.learning_materials WHERE id = ANY($1::uuid[])', [materialIds])
    if (userIds.length) {
      await setupPool!.query('DELETE FROM public.auth_sessions WHERE user_id = ANY($1::uuid[])', [userIds])
      await setupPool!.query('DELETE FROM public.teacher_assignments WHERE teacher_id = ANY($1::uuid[])', [userIds])
      await setupPool!.query('DELETE FROM public.student_enrolments WHERE student_id = ANY($1::uuid[])', [userIds])
      await setupPool!.query('DELETE FROM public.school_memberships WHERE user_id = ANY($1::uuid[])', [userIds])
      await setupPool!.query('DELETE FROM public.users WHERE id = ANY($1::uuid[])', [userIds])
    }
    if (schoolIds.length) {
      await setupPool!.query('DELETE FROM public.class_courses WHERE school_id = ANY($1::uuid[])', [schoolIds])
      await setupPool!.query('DELETE FROM public.classes WHERE school_id = ANY($1::uuid[])', [schoolIds])
      await setupPool!.query('DELETE FROM public.schools WHERE id = ANY($1::uuid[])', [schoolIds])
    }
    if (subjectIds.length) await setupPool!.query('DELETE FROM public.subjects WHERE id = ANY($1::uuid[])', [subjectIds])
    if (courseIds.length) await setupPool!.query('DELETE FROM public.courses WHERE id = ANY($1::uuid[])', [courseIds])
  }
})
