import { useCallback, useEffect, useState, type FormEvent } from 'react'
import './AcademicManagement.css'

type SchoolClass = { id: string; name: string }
type Course = { id: string; name: string; courseCode: string; description: string }
type Subject = { id: string; courseId: string; name: string }
type Person = { id: string; firstName: string; lastName: string }
type Assignments = {
  classStudents: { classId: string; studentId: string }[]
  subjectTeachers: { subjectId: string; teacherId: string }[]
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
  | { type: 'class-student'; classId: string; studentId: string }
  | { type: 'subject-teacher'; subjectId: string; teacherId: string }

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
    && isPairList(value.assignments.subjectTeachers, 'subjectId', 'teacherId')
}

const AcademicManagement = () => {
  const [data, setData] = useState<AcademicData | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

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
      setNotice(successMessage)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The academic management request could not be completed.')
    } finally {
      setBusy(false)
    }
  }

  const handleCreate = (event: FormEvent<HTMLFormElement>, kind: 'courses' | 'subjects') => {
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
    kind: 'courses' | 'subjects',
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

  const handleAssignment = (
    event: FormEvent<HTMLFormElement>,
    type: AssignmentInput['type'],
  ) => {
    event.preventDefault()
    const formData = new FormData(event.currentTarget)
    let body: AssignmentInput
    if (type === 'class-student') {
      body = { type, classId: String(formData.get('classId') ?? ''), studentId: String(formData.get('personId') ?? '') }
    } else {
      body = { type, subjectId: String(formData.get('subjectId') ?? ''), teacherId: String(formData.get('personId') ?? '') }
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

  const handleDelete = (kind: 'courses' | 'subjects', id: string, name: string) => {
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
          <p>Organise classes, courses and subjects, then connect teachers and students to learning.</p>
        </div>
      </header>
      {error && <p className="school-academic__message school-academic__message--error" role="alert">{error}</p>}
      {notice && <p className="school-academic__message school-academic__message--success" role="status">{notice}</p>}
      {loading ? (
        <p className="school-academic__loading" role="status">Loading school academic records…</p>
      ) : data ? (
        <>
          <div className="school-academic__create-grid">
            <form className="school-academic__form" onSubmit={(event) => handleCreate(event, 'courses')}>
              <h2>Create a course</h2>
              <label>Course name<input name="name" required maxLength={120} placeholder="e.g. Junior Computing" /></label>
              <label>Description<input name="description" maxLength={500} placeholder="Optional course overview" /></label>
              <button type="submit" disabled={busy}>Add course</button>
            </form>
            <form className="school-academic__form" onSubmit={(event) => handleCreate(event, 'subjects')}>
              <h2>Create a subject</h2>
              <label>Subject name<input name="name" required maxLength={120} placeholder="e.g. Programming" /></label>
              <label>Course
                <select name="courseId" required defaultValue="">
                  <option value="" disabled>Select a course</option>
                  {data.courses.map((course) => <option key={course.id} value={course.id}>{course.name}</option>)}
                </select>
              </label>
              <button type="submit" disabled={busy || data.courses.length === 0}>Add subject</button>
              {data.courses.length === 0 && <small>Create a course before adding subjects.</small>}
            </form>
          </div>

          <div className="school-academic__assignment-grid">
            <form className="school-academic__form school-academic__form--assignment" onSubmit={(event) => handleAssignment(event, 'class-student')}>
              <h2>Assign a student to a class</h2>
              <label>Class<select name="classId" required defaultValue=""><option value="" disabled>Select a class</option>{data.classes.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
              <label>Student<select name="personId" required defaultValue=""><option value="" disabled>Select a student</option>{data.students.map((item) => <option key={item.id} value={item.id}>{personName(item.id, data.students)}</option>)}</select></label>
              <button type="submit" disabled={busy || !data.classes.length || !data.students.length}>Assign student</button>
              <small>A student can be in one class at a time. Reassignment moves them to the selected class.</small>
            </form>

            <form className="school-academic__form school-academic__form--assignment" onSubmit={(event) => handleAssignment(event, 'subject-teacher')}>
              <h2>Assign a teacher to a subject</h2>
              <label>Subject<select name="subjectId" required defaultValue=""><option value="" disabled>Select a subject</option>{data.subjects.map((item) => <option key={item.id} value={item.id}>{item.name} · {data.courses.find((course) => course.id === item.courseId)?.name}</option>)}</select></label>
              <label>Teacher<select name="personId" required defaultValue=""><option value="" disabled>Select a teacher</option>{data.teachers.map((item) => <option key={item.id} value={item.id}>{personName(item.id, data.teachers)}</option>)}</select></label>
              <button type="submit" disabled={busy || !data.subjects.length || !data.teachers.length}>Assign teacher</button>
            </form>
          </div>

          <div className="school-academic__record-grid">
            <section className="school-academic__record-panel" aria-labelledby="classes-heading">
              <h2 id="classes-heading">Classes <span>{data.classes.length}</span></h2>
              {data.classes.length === 0 ? <p>No classes have been created.</p> : data.classes.map((item) => (
                <article className="school-academic__record" key={item.id}>
                  <h3>{item.name}</h3>
                  <ul>
                    {data.assignments.classStudents.filter((link) => link.classId === item.id).map((link) => (
                      <li key={link.studentId}>Student: {personName(link.studentId, data.students)} <button type="button" aria-label={`Remove ${personName(link.studentId, data.students)} from ${item.name}`} onClick={() => void handleUnassign({ type: 'class-student', classId: item.id, studentId: link.studentId })}>Remove</button></li>
                    ))}
                  </ul>
                </article>
              ))}
            </section>
            <section className="school-academic__record-panel" aria-labelledby="courses-heading">
              <h2 id="courses-heading">Courses &amp; subjects <span>{data.courses.length}</span></h2>
              {data.courses.length === 0 ? <p>No courses have been created.</p> : data.courses.map((course) => (
                <article className="school-academic__record" key={course.id}>
                  <form onSubmit={(event) => handleEdit(event, 'courses', course.id)}>
                    <input aria-label={`Course name: ${course.name}`} name="name" required maxLength={120} defaultValue={course.name} />
                    <input aria-label={`Description for ${course.name}`} name="description" maxLength={500} defaultValue={course.description} />
                    <button type="submit" disabled={busy}>Save</button>
                    <button className="school-academic__delete" type="button" disabled={busy} onClick={() => handleDelete('courses', course.id, course.name)}>Delete</button>
                  </form>
                  {data.subjects.filter((subject) => subject.courseId === course.id).map((subject) => (
                    <div className="school-academic__nested-record" key={subject.id}>
                      <form onSubmit={(event) => handleEdit(event, 'subjects', subject.id)}>
                        <input aria-label={`Subject name: ${subject.name}`} name="name" required maxLength={120} defaultValue={subject.name} />
                        <select aria-label={`Course for ${subject.name}`} name="courseId" defaultValue={course.id}>{data.courses.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select>
                        <button type="submit" disabled={busy}>Save</button>
                        <button className="school-academic__delete" type="button" disabled={busy} onClick={() => handleDelete('subjects', subject.id, subject.name)}>Delete</button>
                      </form>
                      <ul>{data.assignments.subjectTeachers.filter((link) => link.subjectId === subject.id).map((link) => (
                        <li key={link.teacherId}>Teacher: {personName(link.teacherId, data.teachers)} <button type="button" aria-label={`Remove ${personName(link.teacherId, data.teachers)} from ${subject.name}`} onClick={() => void handleUnassign({ type: 'subject-teacher', subjectId: subject.id, teacherId: link.teacherId })}>Remove</button></li>
                      ))}</ul>
                    </div>
                  ))}
useEffect, useState, type FormEvent } from 'react'
import './AcademicManagement.css'

type SchoolClass = { id: string; name: string }
type Course = { id: string; name: string; courseCode: string; description: string }
type Subject = { id: string; courseId: string; name: string }
type Person = { id: string; firstName: string; lastName: string }
type Assignments = {
  classStudents: { classId: string; studentId: string }[]
  subjectTeachers: { subjectId: string; teacherId: string }[]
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
  | { type: 'class-student'; classId: string; studentId: string }
  | { type: 'subject-teacher'; subjectId: string; teacherId: string }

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
    && isPairList(value.assignments.subjectTeachers, 'subjectId', 'teacherId')
}

const AcademicManagement = () => {
  const [data, setData] = useState<AcademicData | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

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
      setNotice(successMessage)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The academic management request could not be completed.')
    } finally {
      setBusy(false)
    }
  }

  const handleCreate = (event: FormEvent<HTMLFormElement>, kind: 'courses' | 'subjects') => {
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
    kind: 'courses' | 'subjects',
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

  const handleAssignment = (
    event: FormEvent<HTMLFormElement>,
    type: AssignmentInput['type'],
  ) => {
    event.preventDefault()
    const formData = new FormData(event.currentTarget)
    let body: AssignmentInput
    if (type === 'class-student') {
      body = { type, classId: String(formData.get('classId') ?? ''), studentId: String(formData.get('personId') ?? '') }
    } else {
      body = { type, subjectId: String(formData.get('subjectId') ?? ''), teacherId: String(formData.get('personId') ?? '') }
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

  const handleDelete = (kind: 'courses' | 'subjects', id: string, name: string) => {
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
          <p>Organise classes, courses and subjects, then connect teachers and students to learning.</p>
        </div>
      </header>
      {error && <p className="school-academic__message school-academic__message--error" role="alert">{error}</p>}
      {notice && <p className="school-academic__message school-academic__message--success" role="status">{notice}</p>}
      {loading ? (
        <p className="school-academic__loading" role="status">Loading school academic records…</p>
      ) : data ? (
        <>
          <div className="school-academic__create-grid">
            <form className="school-academic__form" onSubmit={(event) => handleCreate(event, 'courses')}>
              <h2>Create a course</h2>
              <label>Course name<input name="name" required maxLength={120} placeholder="e.g. Junior Computing" /></label>
              <label>Description<input name="description" maxLength={500} placeholder="Optional course overview" /></label>
              <button type="submit" disabled={busy}>Add course</button>
            </form>
            <form className="school-academic__form" onSubmit={(event) => handleCreate(event, 'subjects')}>
              <h2>Create a subject</h2>
              <label>Subject name<input name="name" required maxLength={120} placeholder="e.g. Programming" /></label>
              <label>Course
                <select name="courseId" required defaultValue="">
                  <option value="" disabled>Select a course</option>
                  {data.courses.map((course) => <option key={course.id} value={course.id}>{course.name}</option>)}
                </select>
              </label>
              <button type="submit" disabled={busy || data.courses.length === 0}>Add subject</button>
              {data.courses.length === 0 && <small>Create a course before adding subjects.</small>}
            </form>
          </div>

          <div className="school-academic__assignment-grid">
            <form className="school-academic__form school-academic__form--assignment" onSubmit={(event) => handleAssignment(event, 'class-student')}>
              <h2>Assign a student to a class</h2>
              <label>Class<select name="classId" required defaultValue=""><option value="" disabled>Select a class</option>{data.classes.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
              <label>Student<select name="personId" required defaultValue=""><option value="" disabled>Select a student</option>{data.students.map((item) => <option key={item.id} value={item.id}>{personName(item.id, data.students)}</option>)}</select></label>
              <button type="submit" disabled={busy || !data.classes.length || !data.students.length}>Assign student</button>
              <small>A student can be in one class at a time. Reassignment moves them to the selected class.</small>
            </form>

            <form className="school-academic__form school-academic__form--assignment" onSubmit={(event) => handleAssignment(event, 'subject-teacher')}>
              <h2>Assign a teacher to a subject</h2>
              <label>Subject<select name="subjectId" required defaultValue=""><option value="" disabled>Select a subject</option>{data.subjects.map((item) => <option key={item.id} value={item.id}>{item.name} · {data.courses.find((course) => course.id === item.courseId)?.name}</option>)}</select></label>
              <label>Teacher<select name="personId" required defaultValue=""><option value="" disabled>Select a teacher</option>{data.teachers.map((item) => <option key={item.id} value={item.id}>{personName(item.id, data.teachers)}</option>)}</select></label>
              <button type="submit" disabled={busy || !data.subjects.length || !data.teachers.length}>Assign teacher</button>
            </form>
          </div>

          <div className="school-academic__record-grid">
            <section className="school-academic__record-panel" aria-labelledby="classes-heading">
              <h2 id="classes-heading">Classes <span>{data.classes.length}</span></h2>
              {data.classes.length === 0 ? <p>No classes have been created.</p> : data.classes.map((item) => (
                <article className="school-academic__record" key={item.id}>
                  <h3>{item.name}</h3>
                  <ul>
                    {data.assignments.classStudents.filter((link) => link.classId === item.id).map((link) => (
                      <li key={link.studentId}>Student: {personName(link.studentId, data.students)} <button type="button" aria-label={`Remove ${personName(link.studentId, data.students)} from ${item.name}`} onClick={() => void handleUnassign({ type: 'class-student', classId: item.id, studentId: link.studentId })}>Remove</button></li>
                    ))}
                  </ul>
                </article>
              ))}
            </section>
            <section className="school-academic__record-panel" aria-labelledby="courses-heading">
              <h2 id="courses-heading">Courses &amp; subjects <span>{data.courses.length}</span></h2>
              {data.courses.length === 0 ? <p>No courses have been created.</p> : data.courses.map((course) => (
                <article className="school-academic__record" key={course.id}>
                  <form onSubmit={(event) => handleEdit(event, 'courses', course.id)}>
                    <input aria-label={`Course name: ${course.name}`} name="name" required maxLength={120} defaultValue={course.name} />
                    <input aria-label={`Description for ${course.name}`} name="description" maxLength={500} defaultValue={course.description} />
                    <button type="submit" disabled={busy}>Save</button>
                    <button className="school-academic__delete" type="button" disabled={busy} onClick={() => handleDelete('courses', course.id, course.name)}>Delete</button>
                  </form>
                  {data.subjects.filter((subject) => subject.courseId === course.id).map((subject) => (
                    <div className="school-academic__nested-record" key={subject.id}>
                      <form onSubmit={(event) => handleEdit(event, 'subjects', subject.id)}>
                        <input aria-label={`Subject name: ${subject.name}`} name="name" required maxLength={120} defaultValue={subject.name} />
                        <select aria-label={`Course for ${subject.name}`} name="courseId" defaultValue={course.id}>{data.courses.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select>
                        <button type="submit" disabled={busy}>Save</button>
                        <button className="school-academic__delete" type="button" disabled={busy} onClick={() => handleDelete('subjects', subject.id, subject.name)}>Delete</button>
                      </form>
                      <ul>{data.assignments.subjectTeachers.filter((link) => link.subjectId === subject.id).map((link) => (
                        <li key={link.teacherId}>Teacher: {personName(link.teacherId, data.teachers)} <button type="button" aria-label={`Remove ${personName(link.teacherId, data.teachers)} from ${subject.name}`} onClick={() => void handleUnassign({ type: 'subject-teacher', subjectId: subject.id, teacherId: link.teacherId })}>Remove</button></li>
                      ))}</ul>
                    </div>
                  ))}
                  <ul>{data.assignments.courseStudents.filter((link) => link.courseId === course.id).map((link) => (
                    <li key={link.studentId}>Student: {personName(link.studentId, data.students)} <button type="button" aria-label={`Unlink ${personName(link.studentId, data.students)} from ${course.name}`} onClick={() => void handleUnassign({ type: 'course-student', courseId: course.id, studentId: link.studentId })}>Remove</button></li>
                  ))}</ul>
                </article>
              ))}
            </section>
          </div>
        </>
      ) : null}
    </section>
  )
}

export default AcademicManagement
