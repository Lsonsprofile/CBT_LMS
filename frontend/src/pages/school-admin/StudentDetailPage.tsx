import { useEffect, useState } from 'react'
import { Link, Navigate, useParams } from 'react-router-dom'
import './SchoolAdminDashboard.css'

type StudentDetails = {
  id: string
  firstName: string
  middleName: string | null
  lastName: string
  username: string
  status: string
  createdAt: string
}

const StudentDetailPage = () => {
  const { id } = useParams<{ id: string }>()
  const [student, setStudent] = useState<StudentDetails | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [redirectToLogin, setRedirectToLogin] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    const loadStudent = async () => {
      if (!id) {
        setError('A student ID was not provided in the URL.')
        setLoading(false)
        return
      }
      const token = sessionStorage.getItem('kidstech.school.session')
      if (!token) {
        setRedirectToLogin(true)
        setLoading(false)
        return
      }

      try {
        const response = await fetch('/api/school-admin/students/' + encodeURIComponent(id), {
          headers: { Accept: 'application/json', Authorization: 'Bearer ' + token },
          signal: controller.signal,
        })
        if (response.status === 401 || response.status === 403) {
          setRedirectToLogin(true)
          return
        }
        const data: unknown = await response.json()
        if (!response.ok) {
          const message = typeof data === 'object' && data !== null && 'message' in data && typeof data.message === 'string'
            ? data.message
            : 'Student details could not be loaded.'
          throw new Error(message)
        }
        if (typeof data !== 'object' || data === null || !('student' in data)
          || typeof data.student !== 'object' || data.student === null
          || !('id' in data.student) || typeof data.student.id !== 'string'
          || !('firstName' in data.student) || typeof data.student.firstName !== 'string'
          || !('lastName' in data.student) || typeof data.student.lastName !== 'string'
          || !('username' in data.student) || typeof data.student.username !== 'string'
          || !('status' in data.student) || typeof data.student.status !== 'string'
          || !('createdAt' in data.student) || typeof data.student.createdAt !== 'string'
          || !('middleName' in data.student) || (typeof data.student.middleName !== 'string' && data.student.middleName !== null)) {
          throw new Error('The student details response is invalid.')
        }
        setStudent(data.student as StudentDetails)
      } catch (loadError) {
        if (loadError instanceof Error && loadError.name === 'AbortError') return
        setError(loadError instanceof Error ? loadError.message : 'Student details could not be loaded.')
      } finally {
        if (!controller.signal.aborted) setLoading(false)
      }
    }
    void loadStudent()
    return () => controller.abort()
  }, [id])

  if (redirectToLogin) return <Navigate to="/login" replace />

  const fullName = student
    ? [student.firstName, student.middleName, student.lastName].filter(Boolean).join(' ')
    : 'Student details'

  return (
    <main className="student-detail-page">
      <div className="student-detail-page__container">
        <Link className="student-detail-page__back" to="/school-admin">← Back to school portal</Link>
        <p className="student-detail-page__eyebrow">School management / Students</p>
        <h1>Student profile</h1>
        <p className="student-detail-page__intro">View the account information for an individual student.</p>

        {loading ? (
          <div className="student-detail-page__state" role="status" aria-live="polite">Loading student details…</div>
        ) : error ? (
          <div className="student-detail-page__state student-detail-page__state--error" role="alert">{error}</div>
        ) : student ? (
          <section className="student-detail-page__card" aria-labelledby="student-detail-name">
            <header className="student-detail-page__card-heading">
              <span className="student-detail-page__avatar" aria-hidden="true">
                {(student.firstName.charAt(0) + student.lastName.charAt(0)).toUpperCase()}
              </span>
              <div>
                <h2 id="student-detail-name">{fullName}</h2>
                <p>Student account</p>
              </div>
            </header>
            <dl className="student-detail-page__fields">
              <div className="student-detail-page__field"><dt>Student ID</dt><dd>{student.id}</dd></div>
              <div className="student-detail-page__field"><dt>Username</dt><dd>{student.username}</dd></div>
              <div className="student-detail-page__field"><dt>First name</dt><dd>{student.firstName}</dd></div>
              <div className="student-detail-page__field"><dt>Middle name</dt><dd>{student.middleName || '—'}</dd></div>
              <div className="student-detail-page__field"><dt>Last name</dt><dd>{student.lastName}</dd></div>
              <div className="student-detail-page__field"><dt>Account status</dt><dd><span className="student-detail-page__status">{student.status.replaceAll('_', ' ')}</span></dd></div>
              <div className="student-detail-page__field"><dt>Registration date</dt><dd>{new Date(student.createdAt).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' })}</dd></div>
            </dl>
          </section>
        ) : null}
      </div>
    </main>
  )
}

export default StudentDetailPage
