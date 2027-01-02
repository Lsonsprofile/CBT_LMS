import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { Link } from 'react-router-dom'
import './TeacherManagement.css'

type School = { id: string; name: string; status: string }
type Teacher = {
  id: string; first_name: string; last_name: string; email: string
  school_id: string | null; school_name: string | null
  is_class_teacher: boolean; class_id: string | null; class_name: string | null
}
type Invitation = {
  id: string; first_name: string; last_name: string; email: string
  created_at: string; expires_at: string; accepted_at: string | null; revoked_at: string | null
}
type ClassOption = { id: string; name: string; studentCount?: number }
type Assignment = { schoolId: string; isClassTeacher: boolean; classId: string }

const token = () => sessionStorage.getItem('kidstech.platform.session') ?? ''
const headers = () => ({ Authorization: `Bearer ${token()}`, Accept: 'application/json', 'Content-Type': 'application/json' })

const TeacherManagement = () => {
  const [teachers, setTeachers] = useState<Teacher[]>([])
  const [invitations, setInvitations] = useState<Invitation[]>([])
  const [schools, setSchools] = useState<School[]>([])
  const [assignments, setAssignments] = useState<Record<string, Assignment>>({})
  const [classes, setClasses] = useState<Record<string, ClassOption[]>>({})
  const [loadingClasses, setLoadingClasses] = useState(false)
  const [classSchoolId, setClassSchoolId] = useState('')
  const [className, setClassName] = useState('')
  const [creatingClass, setCreatingClass] = useState(false)
  const [loading, setLoading] = useState(true)
  const [currentTime, setCurrentTime] = useState<number | null>(null)
  const [savingId, setSavingId] = useState('')
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')

  const load = async () => {
    try {
      const [teacherResponse, invitationResponse, schoolResponse] = await Promise.all([
        fetch('/api/platform/teachers', { headers: headers(), cache: 'no-store' }),
        fetch('/api/platform/teachers/invitations', { headers: headers(), cache: 'no-store' }),
        fetch('/api/platform/schools?limit=100&offset=0&status=active', { headers: headers(), cache: 'no-store' }),
      ])
      setError('')
      if ([teacherResponse, invitationResponse, schoolResponse].some((r) => r.status === 401 || r.status === 403)) {
        sessionStorage.removeItem('kidstech.platform.session')
        sessionStorage.removeItem('kidstech.platform.session.expiresAt')
        window.location.assign('/ktg-control-room')
        return
      }
      if (!teacherResponse.ok || !invitationResponse.ok || !schoolResponse.ok) throw new Error('Teacher management data could not be loaded.')
      const [teacherData, invitationData, schoolData] = await Promise.all([teacherResponse.json(), invitationResponse.json(), schoolResponse.json()])
      setTeachers(teacherData.teachers ?? [])
      setInvitations(invitationData.invitations ?? [])
      setSchools(schoolData.schools ?? [])
      setAssignments(Object.fromEntries((teacherData.teachers as Teacher[]).map((teacher) => [teacher.id, {
        schoolId: teacher.school_id ?? '', isClassTeacher: teacher.is_class_teacher, classId: teacher.class_id ?? '',
      }])))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to load teacher records.')
    } finally { setLoading(false) }
  }

  useEffect(() => {
    let active = true
    void Promise.resolve().then(() => {
      if (active) return load()
    })
    return () => { active = false }
  }, [])

  useEffect(() => {
    const timer = window.setInterval(() => setCurrentTime(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])

  const updateAssignment = (id: string, update: Partial<Assignment>) => {
    setAssignments((current) => ({ ...current, [id]: { ...(current[id] ?? { schoolId: '', isClassTeacher: false, classId: '' }), ...update } }))
  }

  const loadClasses = async (schoolId: string, force = false) => {
    if (!schoolId || (!force && classes[schoolId])) return
    setLoadingClasses(true)
    try {
      const response = await fetch(`/api/platform/teachers/schools/${schoolId}/classes`, { headers: headers(), cache: 'no-store' })
      const data = await response.json()
      if (!response.ok) throw new Error(data.message ?? 'Classes could not be loaded.')
      setClasses((current) => ({ ...current, [schoolId]: Array.isArray(data.classes) ? data.classes : [] }))
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to load classes.') }
    finally { setLoadingClasses(false) }
  }

  const createClass = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); setCreatingClass(true); setError(''); setNotice('')
    try {
      const response = await fetch(`/api/platform/teachers/schools/${classSchoolId}/classes`, {
        method: 'POST', headers: headers(), body: JSON.stringify({ name: className }),
      })
      const data = await response.json()
      if (!response.ok) throw new Error(data.message ?? 'Class could not be created.')
      setNotice(data.message ?? 'Class created.')
      setClassName('')
      await loadClasses(classSchoolId, true)
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Class could not be created.') }
    finally { setCreatingClass(false) }
  }

  const saveAssignment = async (teacher: Teacher) => {
    const value = assignments[teacher.id] ?? { schoolId: '', isClassTeacher: false, classId: '' }
    setSavingId(teacher.id); setError(''); setNotice('')
    try {
      const response = await fetch(`/api/platform/teachers/${teacher.id}/assignment`, {
        method: 'PATCH', headers: headers(),
        body: JSON.stringify({ schoolId: value.schoolId || null, isClassTeacher: value.isClassTeacher, classId: value.isClassTeacher ? value.classId || null : null }),
      })
      const data = await response.json()
      if (!response.ok) throw new Error(data.message ?? 'Assignment could not be saved.')
      setNotice(data.message); await load()
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Assignment could not be saved.') }
    finally { setSavingId('') }
  }

  const revokeInvitation = async (id: string) => {
    setError(''); setNotice('')
    try {
      const response = await fetch(`/api/platform/teachers/invitations/${id}/revoke`, { method: 'POST', headers: headers() })
      const data = await response.json()
      if (!response.ok) throw new Error(data.message ?? 'Invitation could not be revoked.')
      setNotice(data.message); await load()
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Invitation could not be revoked.') }
  }

  return (
    <section className="teacher-management">
      <header className="teacher-management__heading">
        <div><p className="platform-admin__eyebrow">USER MANAGEMENT</p><h1>Teacher Management</h1><p>Invite teachers independently, then assign them to schools and classes when ready.</p></div>
        <div className="teacher-management__heading-actions"><Link className="teacher-management__registration-link" to="/ktg-control-room/teacher-registration">Register teacher</Link><button type="button" onClick={() => { void load(); if (classSchoolId) void loadClasses(classSchoolId, true) }} disabled={loading}>Refresh</button></div>
      </header>

      {notice && <p className="teacher-management__notice" role="status">{notice}</p>}
      {error && <p className="teacher-management__error" role="alert">{error}</p>}

      <section className="platform-admin__panel teacher-management__invite">
        <div><h2>Create a class</h2><p>Create the school's class record before assigning a teacher as its Class Teacher.</p></div>
        <form onSubmit={(event) => void createClass(event)}>
          <label>School<select value={classSchoolId} onChange={(event) => { setClassSchoolId(event.target.value); setError(''); if (event.target.value) void loadClasses(event.target.value) }} required><option value="">Select an active school</option>{schools.map((school) => <option key={school.id} value={school.id}>{school.name}</option>)}</select></label>
          <label>Class name<input value={className} onChange={(event) => setClassName(event.target.value)} maxLength={100} placeholder="e.g. Primary 4 Blue" required /></label>
          <button type="submit" disabled={creatingClass || !classSchoolId}>{creatingClass ? 'Creating…' : 'Create class'}</button>
        </form>
      </section>

      <section className="platform-admin__panel teacher-management__classes" aria-live="polite">
        <div className="teacher-management__section-title">
          <div><h2>Classes</h2><p>{classSchoolId ? 'Classes registered in the selected school.' : 'Select a school above to view its classes.'}</p></div>
          {classSchoolId && <button type="button" className="teacher-management__refresh-classes" onClick={() => void loadClasses(classSchoolId, true)} disabled={loadingClasses}>{loadingClasses ? 'Loading…' : 'Refresh classes'}</button>}
        </div>
        {!classSchoolId ? <p className="teacher-management__empty">No school selected.</p>
          : loadingClasses && !classes[classSchoolId] ? <p className="teacher-management__empty">Loading classes…</p>
          : (classes[classSchoolId] ?? []).length === 0 ? <p className="teacher-management__empty">No classes have been created for this school yet.</p>
          : <div className="teacher-management__class-list">
              {(classes[classSchoolId] ?? []).map((item) => <div className="teacher-management__class-item" key={item.id}>
                <div><strong>{item.name}</strong><small>Class</small></div>
                {(item.studentCount ?? 0) > 0
                  ? <Link className="teacher-management__student-count" to={`/ktg-control-room/schools/${classSchoolId}/classes/${item.id}/students`}>{item.studentCount} students <span aria-hidden="true">→</span></Link>
                  : <span className="teacher-management__student-count-empty">0 students</span>}
              </div>)}
            </div>}
      </section>

      <section className="platform-admin__panel">
        <div className="teacher-management__section-title"><div><h2>Teacher accounts</h2><p>Unassigned teachers can sign in but cannot access school resources until assigned.</p></div><strong>{teachers.length}</strong></div>
        {loading ? <p className="teacher-management__empty">Loading teachers…</p> : teachers.length === 0 ? <p className="teacher-management__empty">No teacher accounts have accepted an invitation yet.</p> : (
          <div className="teacher-management__table-wrap"><table><thead><tr><th>Teacher</th><th>School assignment</th><th>Class Teacher</th><th>Class</th><th>Action</th></tr></thead><tbody>
            {teachers.map((teacher) => {
              const value = assignments[teacher.id] ?? { schoolId: '', isClassTeacher: false, classId: '' }
              return <tr key={teacher.id}>
                <td><strong>{teacher.first_name} {teacher.last_name}</strong><small>{teacher.email}</small></td>
                <td><select value={value.schoolId} onChange={(event) => { updateAssignment(teacher.id, { schoolId: event.target.value, classId: '', ...(event.target.value ? {} : { isClassTeacher: false }) }); void loadClasses(event.target.value) }}><option value="">Unassigned</option>{schools.map((school) => <option key={school.id} value={school.id}>{school.name}</option>)}</select></td>
                <td><label className="teacher-management__check"><input type="checkbox" checked={value.isClassTeacher} disabled={!value.schoolId} onChange={(event) => updateAssignment(teacher.id, { isClassTeacher: event.target.checked, classId: '' })} /> Yes</label></td>
                <td><select value={value.classId} disabled={!value.isClassTeacher || !value.schoolId} onFocus={() => void loadClasses(value.schoolId)} onChange={(event) => updateAssignment(teacher.id, { classId: event.target.value })}><option value="">Select class</option>{(classes[value.schoolId] ?? []).map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></td>
                <td><button type="button" onClick={() => void saveAssignment(teacher)} disabled={savingId === teacher.id}>{savingId === teacher.id ? 'Saving…' : 'Save assignment'}</button></td>
              </tr>
            })}
          </tbody></table></div>
        )}
      </section>

      <section className="platform-admin__panel">
        <div className="teacher-management__section-title"><div><h2>Teacher invitations</h2><p>Track invitations and revoke outstanding links.</p></div><strong>{invitations.filter((item) => !item.accepted_at && !item.revoked_at && currentTime !== null && Date.parse(item.expires_at) > currentTime).length} active</strong></div>
        <div className="teacher-management__table-wrap"><table><thead><tr><th>Invitee</th><th>Email</th><th>Created</th><th>Expires</th><th>Status</th><th>Action</th></tr></thead><tbody>
          {invitations.length === 0 ? <tr><td colSpan={6} className="teacher-management__empty">No invitations have been sent.</td></tr> : invitations.map((item) => {
            const status = item.accepted_at ? 'Accepted' : item.revoked_at ? 'Revoked' : currentTime !== null && Date.parse(item.expires_at) <= currentTime ? 'Expired' : 'Pending'
            return <tr key={item.id}><td>{item.first_name} {item.last_name}</td><td>{item.email}</td><td>{new Date(item.created_at).toLocaleDateString()}</td><td>{new Date(item.expires_at).toLocaleDateString()}</td><td>{status}</td><td>{status === 'Pending' ? <button type="button" className="is-secondary" onClick={() => void revokeInvitation(item.id)}>Revoke</button> : '—'}</td></tr>
          })}
        </tbody></table></div>
      </section>
    </section>
  )
}

export default TeacherManagement
