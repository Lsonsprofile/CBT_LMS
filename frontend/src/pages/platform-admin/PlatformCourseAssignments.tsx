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
        <p>Assign a school's course directly to a student. Students cannot enrol themselves.</p>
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
