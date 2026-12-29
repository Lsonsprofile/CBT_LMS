import { useEffect, useState, type FormEvent } from 'react'
import './PlatformCourseAssignments.css'

type School = { id: string; name: string }
type Course = { id: string; name: string; courseCode?: string | null; description?: string | null }
type Subject = { id: string; courseId: string; name: string; subjectCode?: string | null; courseName?: string }
type SchoolClass = { id: string; name: string; studentCount: number }
type ClassCourseAssignment = {
  classId: string
  className: string
  courseId: string
  courseName: string
  courseCode?: string | null
  studentCount: number
  assignedAt: string
}

const readMessage = async (response: Response, fallback: string) => {
  const result: unknown = await response.json().catch(() => null)
  if (typeof result === 'object' && result !== null && 'message' in result && typeof result.message === 'string') {
    return result.message
  }
  return fallback
}

const PlatformCourseAssignments = () => {
  const [schools, setSchools] = useState<School[]>([])
  const [schoolId, setSchoolId] = useState('')
  const [courses, setCourses] = useState<Course[]>([])
  const [subjects, setSubjects] = useState<Subject[]>([])
  const [subjectCourseId, setSubjectCourseId] = useState('')
  const [newSubjectName, setNewSubjectName] = useState('')
  const [addingSubject, setAddingSubject] = useState(false)
  const [classes, setClasses] = useState<SchoolClass[]>([])
  const [assignments, setAssignments] = useState<ClassCourseAssignment[]>([])
  const [courseId, setCourseId] = useState('')
  const [classId, setClassId] = useState('')
  const [newCourseName, setNewCourseName] = useState('')
  const [newCourseDescription, setNewCourseDescription] = useState('')
  const [addingCourse, setAddingCourse] = useState(false)
  const [loadingSchools, setLoadingSchools] = useState(true)
  const [loadingRecords, setLoadingRecords] = useState(false)
  const [busy, setBusy] = useState(false)
  const [removingKey, setRemovingKey] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const token = () => sessionStorage.getItem('kidstech.platform.session')

  useEffect(() => {
    const controller = new AbortController()
    const loadSchools = async () => {
      const session = token()
      if (!session) { window.location.assign('/platform-admin/login'); return }
      try {
        const response = await fetch('/api/platform/schools?limit=100&offset=0&status=active', {
          headers: { Accept: 'application/json', Authorization: `Bearer ${session}` },
          cache: 'no-store',
          signal: controller.signal,
        })
        if (!response.ok) throw new Error(await readMessage(response, 'Active schools could not be loaded.'))
        const result: unknown = await response.json()
        if (typeof result !== 'object' || result === null || !('schools' in result) || !Array.isArray(result.schools)) {
          throw new Error('The school list response is invalid.')
        }
        const available = result.schools as School[]
        setSchools(available)
        if (available[0]) setSchoolId(available[0].id)
      } catch (cause) {
        if (cause instanceof Error && cause.name !== 'AbortError') setError(cause.message)
      } finally {
        if (!controller.signal.aborted) setLoadingSchools(false)
      }
    }
    void loadSchools()
    return () => controller.abort()
  }, [])

  useEffect(() => {
    if (!schoolId) return
    const controller = new AbortController()
    const loadSchoolRecords = async () => {
      const session = token()
      if (!session) return
      setLoadingRecords(true)
      setError('')
      try {
        const headers = { Accept: 'application/json', Authorization: `Bearer ${session}` }
        const [courseResponse, classResponse, assignmentResponse, subjectResponse] = await Promise.all([
          fetch(`/api/platform/academic/schools/${schoolId}/courses`, { headers, cache: 'no-store', signal: controller.signal }),
          fetch(`/api/platform/academic/schools/${schoolId}/classes`, { headers, cache: 'no-store', signal: controller.signal }),
          fetch(`/api/platform/academic/schools/${schoolId}/assignments`, { headers, cache: 'no-store', signal: controller.signal }),
          fetch('/api/platform/academic/subjects', { headers, cache: 'no-store', signal: controller.signal }),
        ])
        if (!courseResponse.ok || !classResponse.ok || !assignmentResponse.ok || !subjectResponse.ok) {
          const failed = !courseResponse.ok ? courseResponse : !classResponse.ok ? classResponse : !assignmentResponse.ok ? assignmentResponse : subjectResponse
          throw new Error(await readMessage(failed, 'The selected school records could not be loaded.'))
        }
        const [courseData, classData, assignmentData, subjectData]: [unknown, unknown, unknown, unknown] = await Promise.all([
          courseResponse.json(), classResponse.json(), assignmentResponse.json(), subjectResponse.json(),
        ])
        if (typeof courseData !== 'object' || courseData === null || !('courses' in courseData) || !Array.isArray(courseData.courses)
          || typeof classData !== 'object' || classData === null || !('classes' in classData) || !Array.isArray(classData.classes)
          || typeof assignmentData !== 'object' || assignmentData === null || !('assignments' in assignmentData) || !Array.isArray(assignmentData.assignments)
          || typeof subjectData !== 'object' || subjectData === null || !('subjects' in subjectData) || !Array.isArray(subjectData.subjects)) {
          throw new Error('The academic records response is invalid.')
        }
        setCourses(courseData.courses as Course[])
        setClasses(classData.classes as SchoolClass[])
        setAssignments(assignmentData.assignments as ClassCourseAssignment[])
        setSubjects(subjectData.subjects as Subject[])
        setSubjectCourseId('')
        setCourseId('')
        setClassId('')
      } catch (cause) {
        if (cause instanceof Error && cause.name !== 'AbortError') setError(cause.message)
      } finally {
        if (!controller.signal.aborted) setLoadingRecords(false)
      }
    }
    void loadSchoolRecords()
    return () => controller.abort()
  }, [schoolId])

  const addCourseToSchool = async () => {
    const session = token()
    if (!session) { window.location.assign('/platform-admin/login'); return }
    if (!schoolId || !newCourseName.trim()) return
    setAddingCourse(true)
    setError('')
    setNotice('')
    try {
      const response = await fetch(`/api/platform/academic/schools/${schoolId}/courses`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: `Bearer ${session}` },
        body: JSON.stringify({ name: newCourseName.trim(), description: newCourseDescription.trim() }),
      })
      if (!response.ok) throw new Error(await readMessage(response, 'The course could not be added to this school.'))
      const result: unknown = await response.json()
      if (typeof result !== 'object' || result === null || !('course' in result)) {
        throw new Error('The course was created, but the response was invalid.')
      }
      const created = result.course as Course
      setCourses((existing) => [...existing, created].sort((a, b) => a.name.localeCompare(b.name)))
      setNewCourseName('')
      setNewCourseDescription('')
      setNotice(`${created.name} has been added to the global catalogue.`)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The course could not be added to this school.')
    } finally {
      setAddingCourse(false)
    }
  }

  const addSubject = async () => {
    const session = token()
    if (!session) { window.location.assign('/platform-admin/login'); return }
    if (!subjectCourseId || !newSubjectName.trim()) return
    setAddingSubject(true)
    setError('')
    setNotice('')
    try {
      const response = await fetch('/api/platform/academic/subjects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: `Bearer ${session}` },
        body: JSON.stringify({ courseId: subjectCourseId, name: newSubjectName.trim() }),
      })
      if (!response.ok) throw new Error(await readMessage(response, 'The subject could not be added to the global catalogue.'))
      const result: unknown = await response.json()
      if (typeof result !== 'object' || result === null || !('subject' in result)) {
        throw new Error('The subject was created, but the response was invalid.')
      }
      const created = result.subject as Subject
      setSubjects((existing) => [...existing, created].sort((a, b) => a.name.localeCompare(b.name)))
      setNewSubjectName('')
      setNotice(`${created.name} has been added to the global subject catalogue.`)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The subject could not be added.')
    } finally {
      setAddingSubject(false)
    }
  }

  const assignCourse = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const session = token()
    if (!session) { window.location.assign('/platform-admin/login'); return }
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const response = await fetch('/api/platform/academic/assignments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: `Bearer ${session}` },
        body: JSON.stringify({ schoolId, courseId, classId }),
      })
      if (!response.ok) throw new Error(await readMessage(response, 'The course could not be assigned.'))
      const selectedCourse = courses.find((course) => course.id === courseId)
      const selectedClass = classes.find((schoolClass) => schoolClass.id === classId)
      if (selectedCourse && selectedClass) {
        setAssignments((current) => [...current, {
          classId,
          className: selectedClass.name,
          courseId,
          courseName: selectedCourse.name,
          courseCode: selectedCourse.courseCode,
          studentCount: selectedClass.studentCount,
          assignedAt: new Date().toISOString(),
        }].sort((a, b) => a.className.localeCompare(b.className) || a.courseName.localeCompare(b.courseName)))
      }
      setNotice('Course assigned successfully. Students in this class inherit the course automatically.')
      setCourseId('')
      setClassId('')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The course could not be assigned.')
    } finally {
      setBusy(false)
    }
  }

  const removeAssignment = async (assignment: ClassCourseAssignment) => {
    const session = token()
    if (!session) { window.location.assign('/platform-admin/login'); return }
    const key = `${assignment.classId}:${assignment.courseId}`
    setRemovingKey(key)
    setError('')
    setNotice('')
    try {
      const response = await fetch('/api/platform/academic/assignments', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: `Bearer ${session}` },
        body: JSON.stringify({ schoolId, courseId: assignment.courseId, classId: assignment.classId }),
      })
      if (!response.ok) throw new Error(await readMessage(response, 'The class course assignment could not be removed.'))
      setAssignments((current) => current.filter((item) => item.classId !== assignment.classId || item.courseId !== assignment.courseId))
      setNotice(`${assignment.courseName} was removed from ${assignment.className}.`)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The class course assignment could not be removed.')
    } finally {
      setRemovingKey('')
    }
  }

  return (
    <section className="platform-course-assignments" aria-labelledby="platform-course-assignments-title">
      <header className="platform-course-assignments__page-heading">
        <p className="platform-admin__eyebrow">ACADEMIC MANAGEMENT</p>
        <h1 id="platform-course-assignments-title">Course assignments</h1>
        <p>Maintain the global course catalogue, then connect courses to classes across schools. Students inherit the courses assigned to their class.</p>
      </header>

      {error && <p className="platform-course-assignments__message is-error" role="alert">{error}</p>}
      {notice && <p className="platform-course-assignments__message" role="status">{notice}</p>}

      <div className="platform-course-assignments__layout">
        <section className="platform-course-assignments__card platform-course-assignments__card--catalogue" aria-labelledby="school-course-catalogue-title">
          <div className="platform-course-assignments__card-heading">
            <span className="platform-course-assignments__step">01</span>
            <div>
              <p className="platform-course-assignments__eyebrow">SCHOOL SETUP</p>
              <h2 id="school-course-catalogue-title">Global course catalogue</h2>
              <p>Courses are shared across all schools; select a school below only to manage its class assignments.</p>
            </div>
            <span className="platform-course-assignments__count">{courses.length} {courses.length === 1 ? 'course' : 'courses'}</span>
          </div>

          <div className="platform-course-assignments__school-picker">
            <label htmlFor="course-assignment-school">School</label>
            <select id="course-assignment-school" value={schoolId} onChange={(event) => {
              setSchoolId(event.target.value)
              setCourses([])
              setClasses([])
              setAssignments([])
              setCourseId('')
              setClassId('')
              setError('')
              setNotice('')
            }} disabled={loadingSchools || schools.length === 0}>
              <option value="">{loadingSchools ? 'Loading schools…' : 'Select an active school'}</option>
              {schools.map((school) => <option key={school.id} value={school.id}>{school.name}</option>)}
            </select>
          </div>

          <div className="platform-course-assignments__course-form">
            <div className="platform-course-assignments__section-intro">
              <h3>Add a course</h3>
              <p>Enter a course once in the shared platform catalogue.</p>
            </div>
            <label htmlFor="new-course-name">Course name</label>
            <input id="new-course-name" value={newCourseName} onChange={(event) => setNewCourseName(event.target.value)} maxLength={120} placeholder="e.g. Mathematics" disabled={!schoolId} />
            <label htmlFor="new-course-description">Course description <span>Optional</span></label>
            <textarea id="new-course-description" value={newCourseDescription} onChange={(event) => setNewCourseDescription(event.target.value)} maxLength={500} rows={3} placeholder="What will students learn in this course?" disabled={!schoolId} />
            <button className="platform-course-assignments__primary-button" type="button" onClick={() => void addCourseToSchool()} disabled={addingCourse || !schoolId || !newCourseName.trim()}>
              {addingCourse ? 'Adding course…' : 'Add to global catalogue'}
              <span aria-hidden="true">＋</span>
            </button>
          </div>

          <div className="platform-course-assignments__course-form">
            <div className="platform-course-assignments__section-intro">
              <h3>Add a global subject</h3>
              <p>Subjects belong to a shared course and are available across schools.</p>
            </div>
            <label htmlFor="subject-course">Course</label>
            <select id="subject-course" value={subjectCourseId} onChange={(event) => setSubjectCourseId(event.target.value)} disabled={!courses.length}>
              <option value="">Select a course</option>
              {courses.map((course) => <option key={course.id} value={course.id}>{course.name}</option>)}
            </select>
            <label htmlFor="new-subject-name">Subject name</label>
            <input id="new-subject-name" value={newSubjectName} onChange={(event) => setNewSubjectName(event.target.value)} maxLength={120} placeholder="e.g. Programming" disabled={!subjectCourseId} />
            <button className="platform-course-assignments__primary-button" type="button" onClick={() => void addSubject()} disabled={addingSubject || !subjectCourseId || !newSubjectName.trim()}>
              {addingSubject ? 'Adding subject…' : 'Add global subject'}
            </button>
          </div>

          <div className="platform-course-assignments__catalogue-list">
            <div className="platform-course-assignments__section-intro">
              <h3>Available courses</h3>
              <p>{courses.length ? 'Shared courses available to every school.' : 'The global course catalogue will appear here.'}</p>
            </div>
            {loadingRecords ? <p className="platform-course-assignments__empty">Loading school courses…</p> : courses.length ? (
              <div className="platform-course-assignments__course-grid">
                {courses.map((course) => (
                  <article className="platform-course-assignments__course-card" key={course.id}>
                    <span className="platform-course-assignments__course-icon" aria-hidden="true">▦</span>
                    <div className="platform-course-assignments__course-copy">
                      <span className="platform-course-assignments__course-label">COURSE</span>
                      <h4>{course.name}</h4>
                      {course.description && <p>{course.description}</p>}
                    </div>
                    <div className="platform-course-assignments__course-subjects">
                      <strong>Subjects</strong>
                      {subjects.filter((subject) => subject.courseId === course.id).length === 0
                        ? <p>No subjects in this course yet.</p>
                        : <ul>{subjects.filter((subject) => subject.courseId === course.id).map((subject) => (
                          <li key={subject.id}>{subject.name}</li>
                        ))}</ul>}
                    </div>
                    {course.courseCode && <span className="platform-course-assignments__course-code">{course.courseCode}</span>}
                  </article>
                ))}
              </div>
            ) : (
              <div className="platform-course-assignments__empty">
                <span aria-hidden="true">▤</span>
                <strong>{schoolId ? 'No global courses yet' : 'Choose a school to begin'}</strong>
                <p>{schoolId ? 'Add the first global course using the form above.' : 'Select an active school to manage its class assignments.'}</p>
              </div>
            )}
          </div>
        </section>

        <section className="platform-course-assignments__card platform-course-assignments__card--assign" aria-labelledby="assign-course-title">
          <div className="platform-course-assignments__card-heading">
            <span className="platform-course-assignments__step">02</span>
            <div>
              <p className="platform-course-assignments__eyebrow">CLASS DISTRIBUTION</p>
              <h2 id="assign-course-title">Assign courses to classes</h2>
              <p>Connect catalogue courses to classes. Enrolled students receive them automatically.</p>
            </div>
            <span className="platform-course-assignments__count platform-course-assignments__count--green">{assignments.length} assigned</span>
          </div>

          <form className="platform-course-assignments__assignment-form" onSubmit={(event) => void assignCourse(event)}>
            <div className="platform-course-assignments__field">
              <label htmlFor="assignment-course">Course</label>
              <select id="assignment-course" value={courseId} onChange={(event) => setCourseId(event.target.value)} required disabled={!courses.length || loadingRecords}>
                <option value="">Select a course</option>
                {courses.map((course) => <option key={course.id} value={course.id}>{course.name}{course.courseCode ? ` · ${course.courseCode}` : ''}</option>)}
              </select>
            </div>
            <div className="platform-course-assignments__field">
              <label htmlFor="assignment-class">Class</label>
              <select id="assignment-class" value={classId} onChange={(event) => setClassId(event.target.value)} required disabled={!classes.length || loadingRecords}>
                <option value="">Select a class</option>
                {classes.map((schoolClass) => (
                  <option key={schoolClass.id} value={schoolClass.id}>
                    {schoolClass.name} · {schoolClass.studentCount} student{schoolClass.studentCount === 1 ? '' : 's'}
                  </option>
                ))}
              </select>
            </div>
            <button className="platform-course-assignments__primary-button platform-course-assignments__primary-button--green" type="submit" disabled={busy || !schoolId || !courseId || !classId || loadingRecords}>
              {busy ? 'Assigning…' : 'Assign course to class'}
              <span aria-hidden="true">→</span>
            </button>
          </form>

          <div className="platform-course-assignments__assignment-list">
            <div className="platform-course-assignments__section-intro">
              <h3>Current class assignments</h3>
              <p>Review and manage the courses linked to each class.</p>
            </div>
            {loadingRecords ? <p className="platform-course-assignments__empty">Loading class assignments…</p> : assignments.length ? (
              <div className="platform-course-assignments__assignment-items">
                {assignments.map((assignment) => {
                  const key = `${assignment.classId}:${assignment.courseId}`
                  return (
                    <article className="platform-course-assignments__assignment-item" key={key}>
                      <span className="platform-course-assignments__assignment-icon" aria-hidden="true">✓</span>
                      <div className="platform-course-assignments__assignment-copy">
                        <strong>{assignment.courseName}</strong>
                        <span>{assignment.courseCode ? `${assignment.courseCode} · ` : ''}{assignment.className}</span>
                        <small>{assignment.studentCount} student{assignment.studentCount === 1 ? '' : 's'} receive this course</small>
                      </div>
                      <button type="button" className="platform-course-assignments__remove-button" onClick={() => void removeAssignment(assignment)} disabled={removingKey === key} aria-label={`Remove ${assignment.courseName} from ${assignment.className}`}>
                        {removingKey === key ? 'Removing…' : 'Remove'}
                      </button>
                    </article>
                  )
                })}
              </div>
            ) : (
              <div className="platform-course-assignments__empty">
                <span aria-hidden="true">↗</span>
                <strong>No class assignments yet</strong>
                <p>Choose a course and class above to create the first link.</p>
              </div>
            )}
          </div>
          {schoolId && !loadingRecords && classes.length === 0 && (
            <p className="platform-course-assignments__hint">No classes are available for this school yet. Create classes in the school's Academic Management page first.</p>
          )}
        </section>
      </div>
    </section>
  )
}

export default PlatformCourseAssignments
