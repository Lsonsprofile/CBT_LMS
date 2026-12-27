import { useCallback, useEffect, useState, type FormEvent } from 'react'
import './TimetableManagement.css'

type TimetableClass = { id: string; name: string }
type TimetableSubject = { id: string; name: string; courseId: string }
type TimetableTeacher = { id: string; firstName: string; lastName: string }
type TimetableEntry = {
  id: string; classId: string; className: string; subjectId: string; subjectName: string
  teacherId: string; teacherName: string; dayOfWeek: number; startTime: string; endTime: string
  room: string | null; status: 'draft' | 'published'
}
type TimetableData = {
  entries: TimetableEntry[]; classes: TimetableClass[]; subjects: TimetableSubject[]; teachers: TimetableTeacher[]
  classCourses: { classId: string; courseId: string }[]
}
type EntryForm = {
  classId: string; subjectId: string; teacherId: string; dayOfWeek: string
  startTime: string; endTime: string; room: string
}
const days = [
  { value: '1', label: 'Monday' }, { value: '2', label: 'Tuesday' },
  { value: '3', label: 'Wednesday' }, { value: '4', label: 'Thursday' },
  { value: '5', label: 'Friday' }, { value: '6', label: 'Saturday' },
  { value: '7', label: 'Sunday' },
]
const emptyForm: EntryForm = {
  classId: '', subjectId: '', teacherId: '', dayOfWeek: '1',
  startTime: '08:00', endTime: '09:00', room: '',
}
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null
const isTimetableData = (value: unknown): value is TimetableData => {
  if (!isRecord(value)) return false
  return Array.isArray(value.entries) && value.entries.every((item) =>
    isRecord(item) && typeof item.id === 'string' && typeof item.classId === 'string'
    && typeof item.className === 'string' && typeof item.subjectId === 'string'
    && typeof item.subjectName === 'string' && typeof item.teacherId === 'string'
    && typeof item.teacherName === 'string' && typeof item.dayOfWeek === 'number'
    && typeof item.startTime === 'string' && typeof item.endTime === 'string'
    && (item.room === null || typeof item.room === 'string')
    && (item.status === 'draft' || item.status === 'published'),
  ) && Array.isArray(value.classes) && value.classes.every((item) =>
    isRecord(item) && typeof item.id === 'string' && typeof item.name === 'string',
  ) && Array.isArray(value.subjects) && value.subjects.every((item) =>
    isRecord(item) && typeof item.id === 'string' && typeof item.name === 'string' && typeof item.courseId === 'string',
  ) && Array.isArray(value.classCourses) && value.classCourses.every((item) =>
    isRecord(item) && typeof item.classId === 'string' && typeof item.courseId === 'string',
  ) && Array.isArray(value.teachers) && value.teachers.every((item) =>
    isRecord(item) && typeof item.id === 'string'
    && typeof item.firstName === 'string' && typeof item.lastName === 'string',
  )
}
const readMessage = (value: unknown, fallback: string) =>
  isRecord(value) && typeof value.message === 'string' ? value.message : fallback

const TimetableManagement = ({ permissions }: { permissions: Record<string, boolean> }) => {
  const [data, setData] = useState<TimetableData | null>(null)
  const [form, setForm] = useState<EntryForm>(emptyForm)
  const [editingId, setEditingId] = useState('')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const canManage = permissions['timetable.manage'] === true

  const loadData = useCallback(async (signal?: AbortSignal) => {
    const token = sessionStorage.getItem('kidstech.school.session')
    if (!token) { window.location.assign('/login'); return }
    const response = await fetch('/api/school-admin/timetable', {
      headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
      signal, cache: 'no-store',
    })
    if (response.status === 401) { window.location.assign('/login'); return }
    const result: unknown = await response.json()
    if (!response.ok) throw new Error(readMessage(result, 'The timetable could not be loaded.'))
    if (!isTimetableData(result)) throw new Error('The timetable service returned an invalid response.')
    return result
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    void loadData(controller.signal)
      .then((result) => { if (result && !controller.signal.aborted) setData(result) })
      .catch((reason: unknown) => {
        if (reason instanceof Error && reason.name === 'AbortError') return
        if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : 'The timetable could not be loaded.')
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [loadData])

  const sendRequest = async (path: string, method: 'POST' | 'PATCH' | 'DELETE', body?: unknown) => {
    const token = sessionStorage.getItem('kidstech.school.session')
    if (!token) { window.location.assign('/login'); return }
    const response = await fetch(`/api/school-admin/timetable${path}`, {
      method,
      headers: {
        Accept: 'application/json', Authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    if (response.status === 401) { window.location.assign('/login'); return }
    if (!response.ok) {
      const result: unknown = await response.json()
      throw new Error(readMessage(result, 'The timetable action could not be completed.'))
    }
  }

  const runAction = async (action: () => Promise<void>, successMessage: string) => {
    if (busy) return
    setBusy(true); setError(''); setNotice('')
    try {
      await action()
      const refreshed = await loadData()
      if (refreshed) setData(refreshed)
      setEditingId(''); setForm(emptyForm); setNotice(successMessage)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The timetable action could not be completed.')
    } finally { setBusy(false) }
  }

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!canManage) return
    const body = {
      classId: form.classId, subjectId: form.subjectId, teacherId: form.teacherId,
      dayOfWeek: Number(form.dayOfWeek), startTime: form.startTime,
      endTime: form.endTime, room: form.room.trim() || null,
    }
    void runAction(
      () => sendRequest(editingId ? `/${editingId}` : '', editingId ? 'PATCH' : 'POST', body),
      editingId ? 'Timetable entry updated.' : 'Timetable entry saved as a draft.',
    )
  }

  const startEdit = (entry: TimetableEntry) => {
    if (!canManage) return
    setEditingId(entry.id)
    setForm({
      classId: entry.classId, subjectId: entry.subjectId, teacherId: entry.teacherId,
      dayOfWeek: String(entry.dayOfWeek), startTime: entry.startTime,
      endTime: entry.endTime, room: entry.room ?? '',
    })
    setError(''); setNotice('')
  }

  const updateStatus = (entry: TimetableEntry) => {
    if (!canManage) return
    const status = entry.status === 'published' ? 'draft' : 'published'
    void runAction(
      () => sendRequest(`/${entry.id}/status`, 'PATCH', { status }),
      status === 'published' ? 'Timetable entry published.' : 'Timetable entry returned to draft.',
    )
  }

  const deleteEntry = (entry: TimetableEntry) => {
    if (!canManage || !window.confirm(`Delete the ${entry.subjectName} timetable entry for ${entry.className}?`)) return
    void runAction(() => sendRequest(`/${entry.id}`, 'DELETE'), 'Timetable entry deleted.')
  }

  const entries = data?.entries ?? []
  const availableSubjects = data
    ? data.subjects.filter((subject) => data.classCourses.some((link) =>
      link.classId === form.classId && link.courseId === subject.courseId,
    ))
    : []
  return (
    <section className="school-timetable" aria-labelledby="timetable-title">
      <header className="school-timetable__header">
        <div>
          <p className="school-timetable__eyebrow">SCHOOL MANAGEMENT</p>
          <h1 id="timetable-title">Timetable management</h1>
          <p>Create class schedules, assign approved subject teachers and publish timetable entries.</p>
        </div>
        <span className="school-timetable__count">{entries.length} entr{entries.length === 1 ? 'y' : 'ies'}</span>
      </header>
      {error && <p className="school-timetable__message school-timetable__message--error" role="alert">{error}</p>}
      {notice && <p className="school-timetable__message school-timetable__message--success" role="status">{notice}</p>}
      {loading ? <p className="school-timetable__loading" role="status">Loading timetable and school assignments…</p> : data ? (
        <>
          {canManage && (
            <form className="school-timetable__form" onSubmit={handleSubmit}>
              <div className="school-timetable__form-heading">
                <div>
                  <h2>{editingId ? 'Edit timetable entry' : 'Add timetable entry'}</h2>
                  <p>Entries are saved as drafts until you publish them.</p>
                </div>
                {editingId && <button className="school-timetable__cancel" type="button" onClick={() => { setEditingId(''); setForm(emptyForm) }}>Cancel edit</button>}
              </div>
              <div className="school-timetable__form-grid">
                <label>Class<select required value={form.classId} onChange={(event) => setForm((current) => ({ ...current, classId: event.target.value, subjectId: '' }))}>
                  <option value="">Select class</option>{data.classes.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                </select></label>
                <label>Subject<select required value={form.subjectId} onChange={(event) => setForm((current) => ({ ...current, subjectId: event.target.value }))}>
                  <option value="">Select subject</option>{availableSubjects.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                </select></label>
                <label>Assigned teacher<select required value={form.teacherId} onChange={(event) => setForm((current) => ({ ...current, teacherId: event.target.value }))}>
                  <option value="">Select teacher</option>{data.teachers.map((item) => <option key={item.id} value={item.id}>{item.firstName} {item.lastName}</option>)}
                </select></label>
                <label>Day<select value={form.dayOfWeek} onChange={(event) => setForm((current) => ({ ...current, dayOfWeek: event.target.value }))}>
                  {days.map((day) => <option key={day.value} value={day.value}>{day.label}</option>)}
                </select></label>
                <label>Start time<input type="time" required value={form.startTime} onChange={(event) => setForm((current) => ({ ...current, startTime: event.target.value }))} /></label>
                <label>End time<input type="time" required value={form.endTime} onChange={(event) => setForm((current) => ({ ...current, endTime: event.target.value }))} /></label>
                <label>Room (optional)<input maxLength={80} value={form.room} onChange={(event) => setForm((current) => ({ ...current, room: event.target.value }))} placeholder="e.g. Room 12" /></label>
              </div>
              <div className="school-timetable__form-actions">
                <button type="submit" disabled={busy || !data.classes.length || !availableSubjects.length || !data.teachers.length}>
                  {busy ? 'Saving…' : editingId ? 'Save changes' : 'Add to timetable'}
                </button>
                {(!data.classes.length || !availableSubjects.length || !data.teachers.length) && <small>Assign a course to the class, add its subjects and assign a teacher in Academic Management first.</small>}
              </div>
            </form>
          )}
          <section className="school-timetable__list" aria-labelledby="timetable-list-title">
            <div className="school-timetable__list-heading">
              <div><h2 id="timetable-list-title">School timetable</h2><p>Draft entries are visible only to school administrators until published.</p></div>
            </div>
            {entries.length === 0 ? <p className="school-timetable__empty">No timetable entries have been created yet.</p> : (
              <div className="school-timetable__table-wrap">
                <table>
                  <thead><tr><th>Day</th><th>Time</th><th>Class</th><th>Subject</th><th>Teacher</th><th>Room</th><th>Status</th>{canManage && <th>Actions</th>}</tr></thead>
                  <tbody>{entries.map((entry) => (
                    <tr key={entry.id}>
                      <td>{days.find((day) => Number(day.value) === entry.dayOfWeek)?.label ?? '—'}</td>
                      <td>{entry.startTime}–{entry.endTime}</td><td>{entry.className}</td>
                      <td>{entry.subjectName}</td><td>{entry.teacherName}</td><td>{entry.room || '—'}</td>
                      <td><span className={`school-timetable__status school-timetable__status--${entry.status}`}>{entry.status}</span></td>
                      {canManage && <td><div className="school-timetable__row-actions">
                        <button type="button" onClick={() => startEdit(entry)} disabled={busy}>Edit</button>
                        <button type="button" onClick={() => updateStatus(entry)} disabled={busy}>{entry.status === 'published' ? 'Unpublish' : 'Publish'}</button>
                        <button className="school-timetable__delete" type="button" onClick={() => deleteEntry(entry)} disabled={busy}>Delete</button>
                      </div></td>}
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            )}
          </section>
        </>
      ) : null}
    </section>
  )
}
export default TimetableManagement
