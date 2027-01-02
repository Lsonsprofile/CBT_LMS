import { useEffect, useState } from 'react'
import { Link, Navigate, useParams } from 'react-router-dom'
import './PlatformClassStudentsPage.css'

type Student = {
  id: string
  firstName: string
  middleName: string | null
  lastName: string
  username: string
  status: string
  createdAt: string
}
type RosterResponse = { schoolName: string; className: string; students: Student[] }
type ProfileResponse = { schoolName: string; className: string; student: Student }

const token = () => sessionStorage.getItem('kidstech.platform.session') ?? ''
const authHeaders = () => ({ Accept: 'application/json', Authorization: `Bearer ${token()}` })
const messageFrom = (data: unknown, fallback: string) =>
  typeof data === 'object' && data !== null && 'message' in data && typeof data.message === 'string'
    ? data.message : fallback

const PlatformClassStudentsPage = () => {
  const { schoolId, classId, studentId } = useParams<{
    schoolId: string
    classId: string
    studentId?: string
  }>()
  const [roster, setRoster] = useState<RosterResponse | null>(null)
  const [profile, setProfile] = useState<ProfileResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [redirectToLogin, setRedirectToLogin] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    const load = async () => {
      if (!schoolId || !classId) {
        setError('The school or class identifier is missing from this page.')
        setLoading(false)
        return
      }
      if (!token()) {
        setRedirectToLogin(true)
        setLoading(false)
        return
      }
      setLoading(true)
      setError('')
      setRoster(null)
      setProfile(null)
      const base = `/api/platform/teachers/schools/${encodeURIComponent(schoolId)}/classes/${encodeURIComponent(classId)}/students`
      try {
        const response = await fetch(studentId ? `${base}/${encodeURIComponent(studentId)}` : base, {
          headers: authHeaders(), cache: 'no-store', signal: controller.signal,
        })
        const data: unknown = await response.json()
        if (response.status === 401 || response.status === 403) {
          setRedirectToLogin(true)
          return
        }
        if (!response.ok) throw new Error(messageFrom(data, 'Student records could not be loaded.'))
        if (studentId) {
          if (typeof data !== 'object' || data === null || !('student' in data) || !('className' in data)
            || !('schoolName' in data) || typeof data.student !== 'object' || data.student === null) {
            throw new Error('The student profile response is invalid.')
          }
          setProfile(data as ProfileResponse)
        } else {
          if (typeof data !== 'object' || data === null || !('students' in data) || !Array.isArray(data.students)
            || !('className' in data) || !('schoolName' in data)) {
            throw new Error('The class student list response is invalid.')
          }
          setRoster(data as RosterResponse)
        }
      } catch (cause) {
        if (cause instanceof Error && cause.name === 'AbortError') return
        setError(cause instanceof Error ? cause.message : 'Student records could not be loaded.')
      } finally {
        if (!controller.signal.aborted) setLoading(false)
      }
    }
    void load()
    return () => controller.abort()
  }, [schoolId, classId, studentId])

  if (redirectToLogin) return <Navigate to="/ktg-control-room" replace />

  const fullName = profile
    ? [profile.student.firstName, profile.student.middleName, profile.student.lastName].filter(Boolean).join(' ')
    : ''

  return (
    <main className="platform-class-students">
      <div className="platform-class-students__container">
        <Link className="platform-class-students__back" to={studentId
          ? `/ktg-control-room/schools/${schoolId}/classes/${classId}/students`
          : '/ktg-control-room/dashboard'}>
          ← {studentId ? 'Back to class students' : 'Back to Teacher Management'}
        </Link>
        <p className="platform-class-students__eyebrow">USER MANAGEMENT / STUDENTS</p>
        {loading ? <div className="platform-class-students__state" role="status">Loading student records…</div>
          : error ? <div className="platform-class-students__state platform-class-students__state--error" role="alert">{error}</div>
          : studentId && profile ? (
            <>
              <h1>Student profile</h1>
              <p className="platform-class-students__intro">{profile.schoolName} / {profile.className}</p>
              <section className="platform-class-students__profile">
                <header className="platform-class-students__profile-heading">
                  <span className="platform-class-students__avatar" aria-hidden="true">
                    {(profile.student.firstName.charAt(0) + profile.student.lastName.charAt(0)).toUpperCase()}
                  </span>
                  <div><h2>{fullName}</h2><p>Student account</p></div>
                </header>
                <dl className="platform-class-students__fields">
                  <div><dt>Student ID</dt><dd>{profile.student.id}</dd></div>
                  <div><dt>Username</dt><dd>{profile.student.username}</dd></div>
                  <div><dt>First name</dt><dd>{profile.student.firstName}</dd></div>
                  <div><dt>Middle name</dt><dd>{profile.student.middleName || '—'}</dd></div>
                  <div><dt>Last name</dt><dd>{profile.student.lastName}</dd></div>
                  <div><dt>School</dt><dd>{profile.schoolName}</dd></div>
                  <div><dt>Class</dt><dd>{profile.className}</dd></div>
                  <div><dt>Account status</dt><dd><span className="platform-class-students__status">{profile.student.status.replaceAll('_', ' ')}</span></dd></div>
                  <div><dt>Registration date</dt><dd>{new Date(profile.student.createdAt).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' })}</dd></div>
                </dl>
              </section>
            </>
          ) : roster ? (
            <>
              <h1>{roster.className} students</h1>
              <p className="platform-class-students__intro">{roster.schoolName} · {roster.students.length} enrolled students</p>
              {roster.students.length === 0 ? <section className="platform-class-students__state">No active students are enrolled in this class yet.</section> : (
                <section className="platform-class-students__list" aria-label="Students in this class">
                  {roster.students.map((student) => {
                    const name = [student.firstName, student.middleName, student.lastName].filter(Boolean).join(' ')
                    return <Link className="platform-class-students__student" key={student.id}
                      to={`/ktg-control-room/schools/${schoolId}/classes/${classId}/students/${student.id}`}>
                      <span className="platform-class-students__avatar" aria-hidden="true">{(student.firstName.charAt(0) + student.lastName.charAt(0)).toUpperCase()}</span>
                      <span className="platform-class-students__student-copy"><strong>{name}</strong><small>{student.username} · {student.status.replaceAll('_', ' ')}</small></span>
                      <span className="platform-class-students__arrow" aria-hidden="true">→</span>
                    </Link>
                  })}
                </section>
              )}
            </>
          ) : null}
      </div>
    </main>
  )
}

export default PlatformClassStudentsPage
