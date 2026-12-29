import { useCallback, useEffect, useState } from 'react'
import './SchoolTeacherManagement.css'

type TeacherApplication = {
  id: string
  firstName: string
  middleName: string | null
  lastName: string
  email: string | null
  phoneNumber: string | null
  submittedAt: string
}

const SchoolTeacherManagement = ({ permissions }: { permissions: Record<string, boolean> }) => {
  const [applications, setApplications] = useState<TeacherApplication[]>([])
  const [loading, setLoading] = useState(true)
  const [busyId, setBusyId] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const canView = permissions['teachers.view'] === true
  const canApprove = permissions['teachers.approve'] === true
  const canReject = permissions['teachers.reject'] === true

  const load = useCallback(async (signal?: AbortSignal) => {
    const token = sessionStorage.getItem('kidstech.school.session')
    if (!token) { window.location.assign('/login'); return }
    const response = await fetch('/api/school-admin/teachers/pending', {
      headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
      cache: 'no-store', signal,
    })
    if (response.status === 401) { window.location.assign('/login'); return }
    const result: unknown = await response.json()
    if (!response.ok) {
      const message = typeof result === 'object' && result !== null && 'message' in result && typeof result.message === 'string'
        ? result.message : 'Teacher applications could not be loaded.'
      throw new Error(message)
    }
    if (typeof result !== 'object' || result === null || !('applications' in result) || !Array.isArray(result.applications)) {
      throw new Error('The teacher application response is invalid.')
    }
    setApplications(result.applications as TeacherApplication[])
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    void Promise.resolve().then(() => load(controller.signal)).catch((cause: unknown) => {
      if (!(cause instanceof Error && cause.name === 'AbortError') && !controller.signal.aborted) {
        setError(cause instanceof Error ? cause.message : 'Teacher applications could not be loaded.')
      }
    }).finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [load])

  const review = async (teacher: TeacherApplication, action: 'approve' | 'reject') => {
    if (action === 'approve' && !canApprove) return
    if (action === 'reject' && !canReject) return
    const reason = action === 'reject' ? window.prompt('Reason for rejecting this teacher application (optional):') : null
    if (action === 'reject' && reason === null) return
    const token = sessionStorage.getItem('kidstech.school.session')
    if (!token) { window.location.assign('/login'); return }
    setBusyId(teacher.id); setError(''); setNotice('')
    try {
      const response = await fetch(`/api/school-admin/teachers/${teacher.id}/${action}`, {
        method: 'POST',
        headers: { Accept: 'application/json', Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: action === 'reject' ? JSON.stringify({ reason: reason?.trim() ?? '' }) : undefined,
      })
      const result: unknown = await response.json()
      if (!response.ok) {
        const message = typeof result === 'object' && result !== null && 'message' in result && typeof result.message === 'string'
          ? result.message : 'The teacher application could not be reviewed.'
        throw new Error(message)
      }
      setApplications((current) => current.filter((item) => item.id !== teacher.id))
      setNotice(action === 'approve' ? 'Teacher approved. They can now sign in.' : 'Teacher application rejected.')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The teacher application could not be reviewed.')
    } finally { setBusyId('') }
  }

  return (
    <section className="school-teachers" aria-labelledby="school-teachers-title">
      <header className="school-teachers__header">
        <div><p className="school-teachers__eyebrow">SCHOOL MANAGEMENT</p><h1 id="school-teachers-title">Teacher management</h1><p>Review teacher applications submitted to your school and approve or reject access.</p></div>
        <button type="button" onClick={() => { setLoading(true); setError(''); void load().catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Unable to refresh applications.')).finally(() => setLoading(false)) }} disabled={loading || Boolean(busyId)}>Refresh</button>
      </header>
      {!canView && <p className="school-teachers__message" role="alert">You do not have permission to view teacher applications.</p>}
      {canView && error && <p className="school-teachers__message school-teachers__message--error" role="alert">{error}</p>}
      {notice && <p className="school-teachers__message school-teachers__message--success" role="status">{notice}</p>}
      {canView && <section className="school-teachers__panel">
        <div className="school-teachers__panel-heading"><div><h2>Pending applications</h2><p>{applications.length} application{applications.length === 1 ? '' : 's'} awaiting review</p></div><span>{applications.length}</span></div>
        {loading ? <p className="school-teachers__empty" role="status">Loading teacher applications…</p> : applications.length === 0 ? <p className="school-teachers__empty">There are no pending teacher applications for this school.</p> : (
          <div className="school-teachers__table-wrap"><table><thead><tr><th>Applicant</th><th>Email</th><th>Phone</th><th>Submitted</th><th>Review</th></tr></thead><tbody>
            {applications.map((teacher) => <tr key={teacher.id}>
              <td><strong>{[teacher.firstName, teacher.middleName, teacher.lastName].filter(Boolean).join(' ')}</strong></td>
              <td>{teacher.email || '—'}</td><td>{teacher.phoneNumber || '—'}</td>
              <td>{new Date(teacher.submittedAt).toLocaleDateString()}</td>
              <td><div className="school-teachers__actions">
                {canApprove && <button type="button" onClick={() => void review(teacher, 'approve')} disabled={Boolean(busyId)}>{busyId === teacher.id ? 'Processing…' : 'Approve'}</button>}
                {canReject && <button className="is-reject" type="button" onClick={() => void review(teacher, 'reject')} disabled={Boolean(busyId)}>Reject</button>}
                {!canApprove && !canReject && <span>View only</span>}
              </div></td>
            </tr>)}
          </tbody></table></div>
        )}
      </section>}
    </section>
  )
}

export default SchoolTeacherManagement
