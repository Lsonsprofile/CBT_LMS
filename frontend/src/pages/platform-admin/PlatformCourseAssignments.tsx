import { useEffect, useState, type FormEvent } from 'react'
import './PlatformCourseAssignments.css'

type School = { id: string; name: string }
type Course = { id: string; name: string; courseCode: string }
type Student = { id: string; firstName: string; lastName: string; username: string }

const PlatformCourseAssignments = () => {
  const [schools, setSchools] = useState<School[]>([])
  const [schoolId, setSchoolId] = useState('')
  const [courses, setCourses] = useState<Course[]>([])
  const [students, setStudents] = useState<Student[]>([])
  const [courseId, setCourseId] = useState('')
  const [studentId, setStudentId] = useState('')
  const [newCourseName, setNewCourseName] = useState('')
  const [newCourseDescription, setNewCourseDescription] = useState('')
  const [addingCourse, setAddingCourse] = useState(false)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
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
          cache: 'no-store', signal: controller.signal,
        })
        if (!response.ok) throw new Error('Active schools could not be loaded.')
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
        if (!controller.signal.aborted) setLoading(false)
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
      setLoading(true)
      setError('')
      try {
        const headers = { Accept: 'application/json', Authorization: `Bearer ${session}` }
        const [courseResponse, studentResponse] = await Promise.all([
          fetch(`/api/platform/academic/schools/${schoolId}/courses`, { headers, cache: 'no-store', signal: controller.signal }),
          fetch(`/api/platform/academic/schools/${schoolId}/students`, { headers, cache: 'no-store', signal: controller.signal }),
        ])
        if (!courseResponse.ok || !studentResponse.ok) throw new Error('Courses or students could not be loaded for this school.')
        const [courseData, studentData]: [unknown, unknown] = await Promise.all([courseResponse.json(), studentResponse.json()])
        if (typeof courseData !== 'object' || courseData === null || !('courses' in courseData) || !Array.isArray(courseData.courses)
          || typeof studentData !== 'object' || studentData === null || !('students' in studentData) || !Array.isArray(studentData.students)) {
          throw new Error('The academic records response is invalid.')
        }
        setCourses(courseData.courses as Course[])
        setStudents(studentData.students as Student[])
        setCourseId('')
        setStudentId('')
      } catch (cause) {
        if (cause instanceof Error && cause.name !== 'AbortError') setError(cause.message)
      } finally {
        if (!controller.signal.aborted) setLoading(false)
      }
    }
    void loadSchoolRecords()
    return () => controller.abort()
  }, [schoolId])

  const addCourseToSchool = async () => {
    const session = token()
    if (!session) { window.location.assign('/platform-admin/login'); return }
    if (!schoolId || !newCourseName.trim()) return
    setAddingCourse(true); setError(''); setNotice('')
    try {
      const response = await fetch(`/api/platform/academic/schools/${schoolId}/courses`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: `Bearer ${session}` },
        body: JSON.stringify({ name: newCourseName.trim(), description: newCourseDescription.trim() }),
      })
      const result: unknown = await response.json()
      if (!response.ok) {
        const message = typeof result === 'object' && result !== null && 'message' in result && typeof result.message === 'string'
          ? result.message : 'The course could not be added to this school.'
        throw new Error(message)
      }
      if (typeof result !== 'object' || result === null || !('course' in result)) {
        throw new Error('The course was created, but the response was invalid.')
      }
      const created = result.course as Course
      setCourses((existing) => [...existing, created].sort((a, b) => a.name.localeCompare(b.name)))
      setNewCourseName('')
      setNewCourseDescription('')
      setNotice(`${created.name} is now available in this school's course catalogue. Assign it to students below.`)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The course could not be added to this school.')
    } finally { setAddingCourse(false) }
  }

  const assignCourse = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const session = token()
    if (!session) { window.location.assign('/platform-admin/login'); return }
    setBusy(true); setError(''); setNotice('')
    try {
      const response = await fetch('/api/platform/academic/assignments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: `Bearer ${session}` },
        body: JSON.stringify({ schoolId, courseId, studentId }),
      })
      const result: unknown = await response.json()
      if (!response.ok) {
        const message = typeof result === 'object' && result !== null && 'message' in result && typeof result.message === 'string'
          ? result.message : 'The course could not be assigned.'
        throw new Error(message)
      }
      setNotice('Course successfully assigned to the student dashboard.')
      setCourseId(''); setStudentId('')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The course could not be assigned.')
    } finally { setBusy(false) }
  }

  return (
    <section className="platform-course-assignments" aria-labelledby="platform-course-assignments-title">
      <header>
        <p className="platform-admin__eyebrow">ACADEMIC MANAGEMENT</p>
        <h1 id="platform-course-assignments-title">Course assignments</h1>
        <p>Build each school's course catalogue first, then control which courses each student receives.</p>
      </header>
      {error && <p className="platform-course-assignments__message is-error" role="alert">{error}</p>}
      {notice && <p className="platform-course-assignments__message" role="status">{notice}</p>}
      {loading ? <p role="status">Loading academic records…</p> : (
        <form className="platform-course-assignments__form" onSubmit={(event) => void assignCourse(event)}>
          <label>School
            <select value={schoolId} onChange={(event) => {
              setSchoolId(event.target.value)
              setCourses([])
              setStudents([])
              setCourseId('')
              setStudentId('')
            }} required>
              <option value="">Select an active school</option>
              {schools.map((school) => <option key={school.id} value={school.id}>{school.name}</option>)}
            </select>
          </label>
          <section className="platform-course-assignments__catalogue" aria-labelledby="school-course-catalogue-title">
            <div>
              <h2 id="school-course-catalogue-title">1. School course catalogue</h2>
              <p>Add courses to this school's catalogue before assigning them to students.</p>
            </div>
            <label>New course name
              <input value={newCourseName} onChange={(event) => setNewCourseName(event.target.value)} maxLength={120} placeholder="e.g. Mathematics" />
            </label>
            <label>Course description
              <textarea value={newCourseDescription} onChange={(event) => setNewCourseDescription(event.target.value)} maxLength={500} rows={3} placeholder="Optional course description" />
            </label>
            <button type="button" onClick={() => void addCourseToSchool()} disabled={addingCourse || !schoolId || !newCourseName.trim()}>
              {addingCourse ? 'Adding course…' : 'Add course to school'}
            </button>
            <p>{courses.length} course{courses.length === 1 ? '' : 's'} currently available to this school.</p>
          </section>
          <div className="platform-course-assignments__step-heading">
            <h2>2. Assign a course to a student</h2>
            <p>Only courses in the selected school's catalogue can be assigned.</p>
          </div>
          <label>Course
            <select value={courseId} onChange={(event) => setCourseId(event.target.value)} required disabled={!courses.length}>
              <option value="">Select a course</option>
              {courses.map((course) => <option key={course.id} value={course.id}>{course.name} ({course.courseCode})</option>)}
            </select>
          </label>
          <label>Student
            <select value={studentId} onChange={(event) => setStudentId(event.target.value)} required disabled={!students.length}>
              <option value="">Select a student</option>
              {students.map((student) => <option key={student.id} value={student.id}>{student.firstName} {student.lastName} · {student.username}</option>)}
            </select>
          </label>
          <button type="submit" disabled={busy || !schoolId || !courseId || !studentId}>{busy ? 'Assigning…' : 'Assign course'}</button>
          {schoolId && !loading && courses.length === 0 && <p>No courses are available for this school yet.</p>}
          {schoolId && !loading && students.length === 0 && <p>No active student accounts are available for this school.</p>}
        </form>
      )}
    </section>
  )
}

export default PlatformCourseAssignments
