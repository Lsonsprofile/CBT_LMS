import { useEffect, useState } from 'react'
import { Navigate } from 'react-router-dom'
import './TeacherDashboard.css'

type TeacherProfile = { id: string; role: 'teacher'; firstName: string; lastName: string; email: string; schoolId: string | null; isClassTeacher: boolean; classId: string | null }

const TeacherDashboard = () => {
  const [teacher, setTeacher] = useState<TeacherProfile | null>(null)
  const [loading, setLoading] = useState(true)
  const [redirect, setRedirect] = useState(false)
  const [error, setError] = useState('')
  const token = sessionStorage.getItem('kidstech.teacher.session')

  useEffect(() => {
    if (!token) { setRedirect(true); setLoading(false); return }
    let active = true
    void fetch('/api/platform/teachers/me', { headers: { Accept: 'application/json', Authorization: `Bearer ${token}` }, cache: 'no-store' })
      .then(async (response) => {
        const data = await response.json()
        if (response.status === 401 || response.status === 403) { sessionStorage.removeItem('kidstech.teacher.session'); sessionStorage.removeItem('kidstech.teacher.session.expiresAt'); setRedirect(true); return }
        if (!response.ok || !data.user) throw new Error(data.message ?? 'Teacher profile could not be loaded.')
        if (active) setTeacher(data.user)
      })
      .catch((cause) => { if (active) setError(cause instanceof Error ? cause.message : 'Unable to load your profile.') })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [token])

  const signOut = async () => {
    try { if (token) await fetch('/api/platform/teachers/logout', { method: 'POST', headers: { Authorization: `Bearer ${token}` } }) }
    finally { sessionStorage.removeItem('kidstech.teacher.session'); sessionStorage.removeItem('kidstech.teacher.session.expiresAt'); window.location.replace('/login') }
  }

  if (redirect) return <Navigate to="/login" replace />
  if (loading) return <main className="teacher-dashboard"><p>Verifying teacher session…</p></main>
  if (error || !teacher) return <main className="teacher-dashboard"><p role="alert">{error || 'Teacher profile unavailable.'}</p><a href="/login">Return to login</a></main>

  return <main className="teacher-dashboard">
    <header><strong>KIDS TECH GLOBAL</strong><button type="button" onClick={() => void signOut()}>Sign out</button></header>
    <section><p className="teacher-dashboard__eyebrow">TEACHER PORTAL</p><h1>Welcome, {teacher.firstName} {teacher.lastName}</h1><p>{teacher.email}</p>
      <div className="teacher-dashboard__status"><span>Account status</span><strong>Active</strong></div>
      <div className="teacher-dashboard__status"><span>School assignment</span><strong>{teacher.schoolId ? 'Assigned' : 'Unassigned'}</strong></div>
      {teacher.schoolId ? <p>Your school assignment is active. School resources will be made available as the teacher workspace is connected.</p> : <p>Your account is active, but you have not yet been assigned to a school. The Platform Admin will assign your school and any class responsibilities later.</p>}
      {teacher.isClassTeacher && <div className="teacher-dashboard__status"><span>Class responsibility</span><strong>Class Teacher</strong></div>}
    </section>
  </main>
}

export default TeacherDashboard
