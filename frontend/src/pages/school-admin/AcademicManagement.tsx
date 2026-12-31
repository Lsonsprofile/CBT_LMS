import { useCallback, useEffect, useState, type FormEvent } from 'react'
import './AcademicManagement.css'

type SchoolClass = { id: string; name: string }
type Course = { id: string; name: string; courseCode: string; description: string }
type Subject = { id: string; courseId: string; name: string }
type Person = { id: string; firstName: string; lastName: string }
type LearningMaterial = { id: string; title: string; description: string; createdAt: string; className: string; subjectName: string; courseName: string }
type Assignments = {
  classStudents: { classId: string; studentId: string }[]
  classCourses: { classId: string; courseId: string }[]
  subjectTeachers: { classId: string; subjectId: string; teacherId: string }[]
}
type AcademicData = {
  classes: SchoolClass[]
  courses: Course[]
  subjects: Subject[]
  students: Person[]
  teachers: Person[]
  assignments: Assignments
}
type AssignmentInput =
  | { type: 'class-course'; classId: string; courseId: string }
  | { type: 'class-student'; classId: string; studentId: string }
  | { type: 'subject-teacher'; classId: string; subjectId: string; teacherId: string }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

const isNamedItem = (value: unknown): value is SchoolClass =>
  isRecord(value) && typeof value.id === 'string' && typeof value.name === 'string'

const isPerson = (value: unknown): value is Person =>
  isRecord(value) && typeof value.id === 'string'
  && typeof value.firstName === 'string' && typeof value.lastName === 'string'

const isAcademicData = (value: unknown): value is AcademicData => {
  if (!isRecord(value) || !isRecord(value.assignments)) return false
  const isPairList = (list: unknown, first: string, second: string) =>
    Array.isArray(list) && list.every((item) =>
      isRecord(item) && typeof item[first] === 'string' && typeof item[second] === 'string',
    )
  return Array.isArray(value.classes) && value.classes.every(isNamedItem)
    && Array.isArray(value.courses) && value.courses.every((item) =>
      isRecord(item) && typeof item.id === 'string'
        && typeof item.name === 'string' && typeof item.courseCode === 'string' && typeof item.description === 'string',
    )
    && Array.isArray(value.subjects) && value.subjects.every((item) =>
      isRecord(item) && typeof item.id === 'string'
        && typeof item.name === 'string' && typeof item.courseId === 'string',
    )
    && Array.isArray(value.students) && value.students.every(isPerson)
    && Array.isArray(value.teachers) && value.teachers.every(isPerson)
    && isPairList(value.assignments.classStudents, 'classId', 'studentId')
    && isPairList(value.assignments.classCourses, 'classId', 'courseId')
    && Array.isArray(value.assignments.subjectTeachers) && value.assignments.subjectTeachers.every((item) =>
      isRecord(item) && typeof item.classId === 'string' && typeof item.subjectId === 'string' && typeof item.teacherId === 'string',
    )
}

const AcademicManagement = ({ permissions }: { permissions: Record<string, boolean> }) => {
  const [data, setData] = useState<AcademicData | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [materials, setMaterials] = useState<LearningMaterial[]>([])
  const [materialsLoading, setMaterialsLoading] = useState(true)

  const loadData = useCallback(async (signal?: AbortSignal) => {
    const token = sessionStorage.getItem('kidstech.school.session')
    if (!token) {
      window.location.assign('/login')
      return
    }
    const response = await fetch('/api/school-admin/academic', {
      headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
      signal,
      cache: 'no-store',
    })
    if (response.status === 401) {
      window.location.assign('/login')
      return
    }
    const result: unknown = await response.json()
    if (!response.ok) {
      const message = isRecord(result) && typeof result.message === 'string'
        ? result.message
        : 'Academic management data could not be loaded.'
      throw new Error(message)
    }
    if (!isAcademicData(result)) throw new Error('The academic management response is invalid.')
    return result
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    void loadData(controller.signal)
      .then((result) => {
        if (result && !controller.signal.aborted) setData(result)
      })
      .catch((reason: unknown) => {
        if (reason instanceof Error && reason.name === 'AbortError') return
        if (!controller.signal.aborted) {
          setError(reason instanceof Error ? reason.message : 'Academic management data could not be loaded.')
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [loadData])

  const loadMaterials = useCallback(async (signal?: AbortSignal) => {
    if (permissions['academics.materials.manage'] !== true) return
    const token = sessionStorage.getItem('kidstech.school.session')
    if (!token) { window.location.assign('/login'); return }
    const response = await fetch('/api/school-admin/academic/materials', {
      headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
      signal,
      cache: 'no-store',
    })
    if (response.status === 401) { window.location.assign('/login'); return }
    const result: unknown = await response.json()
    if (!response.ok || !isRecord(result) || !Array.isArray(result.materials)) {
      throw new Error(isRecord(result) && typeof result.message === 'string' ? result.message : 'Learning materials could not be loaded.')
    }
    const rows = result.materials.filter((item): item is LearningMaterial =>
      isRecord(item) && typeof item.id === 'string' && typeof item.title === 'string'
      && typeof item.description === 'string' && typeof item.createdAt === 'string'
      && typeof item.className === 'string' && typeof item.subjectName === 'string'
      && typeof item.courseName === 'string',
    )
    if (rows.length !== result.materials.length) throw new Error('The learning materials response is invalid.')
    return rows
  }, [permissions])

  useEffect(() => {
    if (permissions['academics.materials.manage'] !== true) return
    const controller = new AbortController()
    const fetchMaterials = async () => {
      try {
        const rows = await loadMaterials(controller.signal)
        if (!controller.signal.aborted && rows) setMaterials(rows)
      } catch (reason: unknown) {
        if (!(reason instanceof Error && reason.name === 'AbortError') && !controller.signal.aborted) {
          setError(reason instanceof Error ? reason.message : 'Learning materials could not be loaded.')
        }
      } finally {
        if (!controller.signal.aborted) setMaterialsLoading(false)
      }
    }
    void fetchMaterials()
    return () => controller.abort()
  }, [loadMaterials, permissions])

  const runRequest = async (path: string, method: 'POST' | 'PATCH' | 'DELETE', body?: unknown) => {
    const token = sessionStorage.getItem('kidstech.school.session')
    if (!token) {
      window.location.assign('/login')
      return
    }
    const response = await fetch(`/api/school-admin/academic${path}`, {
      method,
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    if (response.status === 401) {
      window.location.assign('/login')
      return
    }
    if (!response.ok) {
      const result: unknown = await response.json()
      const message = isRecord(result) && typeof result.message === 'string'
        ? result.message
        : 'The academic management request could not be completed.'
      throw new Error(message)
    }
  }

  const handleAction = async (action: () => Promise<void>, successMessage: string) => {
    if (busy) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await action()
      const refreshedData = await loadData()
      if (refreshedData) setData(refreshedData)
      if (permissions['academics.materials.manage'] === true) {
        const refreshedMaterials = await loadMaterials()
        if (refreshedMaterials) setMaterials(refreshedMaterials)
      }
      setNotice(successMessage)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The academic management request could not be completed.')
    } finally {
      setBusy(false)
    }
  }

  const handleCreate = (event: FormEvent<HTMLFormElement>, kind: 'classes' | 'courses' | 'subjects') => {
    event.preventDefault()
    const form = event.currentTarget
    const formData = new FormData(form)
    const name = String(formData.get('name') ?? '').trim()
    const description = String(formData.get('description') ?? '').trim()
    const courseId = String(formData.get('courseId') ?? '')
    const body = kind === 'courses'
      ? { name, description }
      : kind === 'subjects'
        ? { name, courseId }
        : { name }
    void handleAction(async () => {
      await runRequest(`/${kind}`, 'POST', body)
      form.reset()
    }, 'Academic record created.')
  }

  const handleEdit = (
    event: FormEvent<HTMLFormElement>,
    kind: 'classes' | 'courses' | 'subjects',
    id: string,
  ) => {
    event.preventDefault()
    const formData = new FormData(event.currentTarget)
    const name = String(formData.get('name') ?? '').trim()
    const description = String(formData.get('description') ?? '').trim()
    const courseId = String(formData.get('courseId') ?? '')
    const body = kind === 'courses'
      ? { name, description }
      : kind === 'subjects'
        ? { name, courseId }
        : { name }
    void handleAction(
      () => runRequest(`/${kind}/${id}`, 'PATCH', body),
      'Academic record updated.',
    )
  }

  const handleCreateMaterial = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = event.currentTarget
    const formData = new FormData(form)
    const body = {
      classId: String(formData.get('classId') ?? ''),
      subjectId: String(formData.get('subjectId') ?? ''),
      title: String(formData.get('title') ?? '').trim(),
      description: String(formData.get('description') ?? '').trim(),
    }
    void handleAction(async () => {
      await runRequest('/materials', 'POST', body)
      form.reset()
    }, 'Learning material published to the selected class.')
  }

  const handleAssignment = (
    event: FormEvent<HTMLFormElement>,
    type: AssignmentInput['type'],
  ) => {
    event.preventDefault()
    const formData = new FormData(event.currentTarget)
    let body: AssignmentInput
    if (type === 'class-student') {
      body = { type, classId: String(formData.get('classId') ?? ''), studentId: String(formData.get('personId') ?? '') }
    } else if (type === 'class-course') {
      body = { type, classId: String(formData.get('classId') ?? ''), courseId: String(formData.get('courseId') ?? '') }
    } else {
      body = { type, classId: String(formData.get('classId') ?? ''), subjectId: String(formData.get('subjectId') ?? ''), teacherId: String(formData.get('personId') ?? '') }
    }
    const form = event.currentTarget
    void handleAction(async () => {
      await runRequest('/assignments', 'POST', body)
      form.reset()
    }, 'Assignment saved.')
  }

  const handleUnassign = (assignment: AssignmentInput) =>
    handleAction(
      () => runRequest('/assignments', 'DELETE', assignment),
      'Assignment removed.',
    )

  const handleDelete = (kind: 'classes' | 'courses' | 'subjects', id: string, name: string) => {
    if (!window.confirm(`Delete "${name}"? Its linked assignments will also be removed.`)) return
    void handleAction(
      () => runRequest(`/${kind}/${id}`, 'DELETE'),
      'Academic record deleted.',
    )
  }

  const personName = (id: string, people: Person[]) => {
    const person = people.find((item) => item.id === id)
    return person ? `${person.firstName} ${person.lastName}` : 'Unavailable account'
  }

  return (
    <section className="school-academic" aria-labelledby="academic-title">
      <header className="school-academic__header">
        <div>
          <p className="school-academic__eyebrow">SCHOOL MANAGEMENT</p>
          <h1 id="academic-title">Academic management</h1>
          <p>Manage school classes and enrolments, then assign global catalogue courses and subjects to learning groups.</p>
        </div>
      </header>
      {error && <p className="school-academic__message school-academic__message--error" role="alert">{error}</p>}
      {notice && <p className="school-academic__message school-academic__message--success" role="status">{notice}</p>}
      {loading ? (
        <p className="school-academic__loading" role="status">Loading school academic records…</p>
      ) : data ? (
        <>
          <div className="school-academic__create-grid">
            {permissions['academics.classes.create'] === true && <form className="school-academic__form" onSubmit={(event) => handleCreate(event, 'classes')}>
              <h2>Create a class</h2>
              <label>Class name<input name="name" required maxLength={120} placeholder="e.g. JSS 1A" /></label>
              <button type="submit" disabled={busy}>Add class</button>
            </form>}
            <aside className="school-academic__form">
              <h2>Global course and subject catalogue</h2>
              <p>Courses and subjects are shared catalogue records. The Platform Admin manages catalogue changes; school administrators assign them to classes.</p>
            </aside>
          </div>

          <div className="school-academic__assignment-grid">
            {permissions['academics.assign_students'] === true && <form className="school-academic__form school-academic__form--assignment" onSubmit={(event) => handleAssignment(event, 'class-student')}>
              <h2>Assign a student to a class</h2>
              <label>Class<select name="classId" required defaultValue=""><option value="" disabled>Select a class</option>{data.classes.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
              <label>Student<select name="personId" required defaultValue=""><option value="" disabled>Select a student</option>{data.students.map((item) => <option key={item.id} value={item.id}>{personName(item.id, data.students)}</option>)}</select></label>
              <button type="submit" disabled={busy || !data.classes.length || !data.students.length}>Assign student</button>
              <small>A student can be in one class at a time. Reassignment moves them to the selected class.</small>
            </form>}

            {permissions['academics.courses.edit'] === true && <form className="school-academic__form school-academic__form--assignment" onSubmit={(event) => handleAssignment(event, 'class-course')}>
              <h2>Assign a course to a class</h2>
              <label>Class<select name="classId" required defaultValue=""><option value="" disabled>Select a class</option>{data.classes.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
              <label>Course<select name="courseId" required defaultValue=""><option value="" disabled>Select a course</option>{data.courses.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
              <button type="submit" disabled={busy || !data.classes.length || !data.courses.length}>Assign course</button>
              <small>Courses can be reused across multiple classes.</small>
            </form>}

            {permissions['academics.assign_teachers'] === true && <form className="school-academic__form school-academic__form--assignment" onSubmit={(event) => handleAssignment(event, 'subject-teacher')}>
              <h2>Assign a teacher to a class subject</h2>
              <label>Class<select name="classId" required defaultValue=""><option value="" disabled>Select a class</option>{data.classes.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
              <label>Subject<select name="subjectId" required defaultValue=""><option value="" disabled>Select a subject</option>{data.subjects.map((item) => <option key={item.id} value={item.id}>{item.name} · {data.courses.find((course) => course.id === item.courseId)?.name}</option>)}</select></label>
              <label>Teacher<select name="personId" required defaultValue=""><option value="" disabled>Select a teacher</option>{data.teachers.map((item) => <option key={item.id} value={item.id}>{personName(item.id, data.teachers)}</option>)}</select></label>
              <button type="submit" disabled={busy || !data.classes.length || !data.subjects.length || !data.teachers.length}>Assign teacher</button>
            </form>}
          </div>

          {permissions['academics.materials.manage'] === true && <section className="school-academic__materials" aria-labelledby="learning-materials-heading">
            <div className="school-academic__materials-heading">
              <div><p className="school-academic__eyebrow">LEARNING DELIVERY</p><h2 id="learning-materials-heading">Publish learning materials</h2>
                <p>Publish class-specific learning notes and resources. Students see materials only when they are actively enrolled in the selected class.</p></div>
              <span>{materials.length} published</span>
            </div>
            <form className="school-academic__form school-academic__material-form" onSubmit={handleCreateMaterial}>
              <label>Class<select name="classId" required defaultValue=""><option value="" disabled>Select a class</option>{data.classes.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
              <label>Subject<select name="subjectId" required defaultValue=""><option value="" disabled>Select a subject</option>{data.subjects.map((item) => <option key={item.id} value={item.id}>{item.name} · {data.courses.find((course) => course.id === item.courseId)?.name ?? 'Course'}</option>)}</select></label>
              <label>Material title<input name="title" required maxLength={200} placeholder="e.g. Introduction to algebra" /></label>
              <label className="school-academic__material-description">Description<textarea name="description" rows={3} maxLength={5000} placeholder="Add a short summary or instructions for students." /></label>
              <button type="submit" disabled={busy || !data.classes.length || !data.subjects.length}>Publish material</button>
              <small>The selected subject must belong to a course assigned to the selected class. File uploads are not enabled in this publishing form.</small>
            </form>
            <div className="school-academic__materials-list">
              <h3>Published materials</h3>
              {materialsLoading ? <p role="status">Loading learning materials…</p> : materials.length === 0
                ? <p>No learning materials have been published yet.</p>
                : materials.map((material) => <article className="school-academic__material-item" key={material.id}>
                    <div><strong>{material.title}</strong><p>{material.description || 'No description provided.'}</p>
                      <small>{material.courseName} · {material.subjectName} · {material.className}</small></div>
                      <time dateTime={material.createdAt}>{new Date(material.createdAt).toLocaleDateString()}</time>
                  </article>)}
            </div>
          </section>}

          <div className="school-academic__record-grid">
            <section className="school-academic__record-panel" aria-labelledby="classes-heading">
              <h2 id="classes-heading">Classes <span>{data.classes.length}</span></h2>
              {data.classes.length === 0 ? <p>No classes have been created.</p> : data.classes.map((item) => (
                <article className="school-academic__record" key={item.id}>
                  {permissions['academics.classes.edit'] === true
                    ? <form onSubmit={(event) => handleEdit(event, 'classes', item.id)}>
                        <input aria-label={`Class name: ${item.name}`} name="name" required maxLength={120} defaultValue={item.name} />
                        <button type="submit" disabled={busy}>Save</button>
                      </form>
                    : <h3>{item.name}</h3>}
                  {permissions['academics.classes.delete'] === true && <button className="school-academic__delete" type="button" disabled={busy} onClick={() => handleDelete('classes', item.id, item.name)}>Delete class</button>}
                  <div className="school-academic__nested-record">
                    <strong>Assigned courses</strong>
                    {data.assignments.classCourses.filter((link) => link.classId === item.id).length === 0
                      ? <p>No courses assigned to this class.</p>
                      : <ul>{data.assignments.classCourses.filter((link) => link.classId === item.id).map((link) => {
                        const course = data.courses.find((candidate) => candidate.id === link.courseId)
                        if (!course) return null
                        return <li key={link.courseId}>{course.name} {permissions['academics.courses.edit'] === true && <button type="button" aria-label={`Remove ${course.name} from ${item.name}`} onClick={() => void handleUnassign({ type: 'class-course', classId: item.id, courseId: link.courseId })}>Remove</button>}</li>
                      })}</ul>}
                  </div>
                  <ul>
                    {data.assignments.classStudents.filter((link) => link.classId === item.id).map((link) => (
                      <li key={link.studentId}>Student: {personName(link.studentId, data.students)} {permissions['academics.assign_students'] === true && <button type="button" aria-label={`Remove ${personName(link.studentId, data.students)} from ${item.name}`} onClick={() => void handleUnassign({ type: 'class-student', classId: item.id, studentId: link.studentId })}>Remove</button>}</li>
                    ))}
                  </ul>
                </article>
              ))}
            </section>
            <section className="school-academic__record-panel" aria-labelledby="courses-heading">
              <h2 id="courses-heading">Courses &amp; subjects <span>{data.courses.length}</span></h2>
              {data.courses.length === 0 ? <p>No courses have been created.</p> : (
                <div className="school-academic__course-grid">
                  {data.courses.map((course) => {
                    const courseSubjects = data.subjects.filter((subject) => subject.courseId === course.id)
                    return (
                      <article className="school-academic__course-card" key={course.id}>
                        <div className="school-academic__course-card-top">
                          <span className="school-academic__course-label">COURSE</span>
                          {course.courseCode && <span className="school-academic__course-code">{course.courseCode}</span>}
                        </div>
                        <h3>{course.name}</h3>
                        <p className="school-academic__course-description">{course.description || 'No course description added.'}</p>
                        <div className="school-academic__course-subjects">
                          <div className="school-academic__course-subjects-heading">
                            <strong>Subjects</strong><span>{courseSubjects.length}</span>
                          </div>
                          {courseSubjects.length === 0
                            ? <p>No subjects added to this course yet.</p>
                            : courseSubjects.map((subject) => (
                              <div className="school-academic__nested-record" key={subject.id}>
                                <h4>{subject.name}</h4>
                                <ul>{data.assignments.subjectTeachers.filter((link) => link.subjectId === subject.id).map((link) => (
                                  <li key={`${link.classId}:${link.teacherId}`}>Teacher: {personName(link.teacherId, data.teachers)} · {data.classes.find((item) => item.id === link.classId)?.name ?? 'Class unavailable'} {permissions['academics.assign_teachers'] === true && <button type="button" aria-label={`Remove ${personName(link.teacherId, data.teachers)} from ${subject.name}`} onClick={() => void handleUnassign({ type: 'subject-teacher', classId: link.classId, subjectId: subject.id, teacherId: link.teacherId })}>Remove</button>}</li>
                                ))}</ul>
                              </div>
                            ))}
                        </div>
                      </article>
                    )
                  })}
                </div>
              )}
            </section>
          </div>
        </>
      ) : null}
    </section>
  )
}

export default AcademicManagement
