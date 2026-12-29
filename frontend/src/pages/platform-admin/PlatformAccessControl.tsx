import { useEffect, useMemo, useState } from 'react'
import './PlatformAccessControl.css'

type UserRole = 'school_admin' | 'teacher' | 'student'
type AccessUser = {
  id: string
  firstName: string
  lastName: string
  username: string
  email: string | null
  role: UserRole
  permissions: Record<string, boolean>
}

const ROLE_OPTIONS: { value: UserRole; label: string }[] = [
  { value: 'school_admin', label: 'School Admin' },
  { value: 'teacher', label: 'Teacher' },
  { value: 'student', label: 'Student' },
]

const PERMISSION_GROUPS = [
  { title: 'Dashboard', items: [['dashboard.view', 'View dashboard']] },
  { title: 'Students', items: [
    ['students.view', 'View students'], ['students.create', 'Add students'],
    ['students.edit', 'Edit students'], ['students.delete', 'Delete students'],
    ['students.reset_password', 'Reset student passwords'],
  ] },
  { title: 'Teachers', items: [
    ['teachers.view', 'View teachers'], ['teachers.approve', 'Approve teachers'],
    ['teachers.reject', 'Reject teachers'],
  ] },
  { title: 'Academic management', items: [
    ['academics.view', 'View academic management'],
    ['academics.classes.create', 'Create classes'], ['academics.classes.edit', 'Edit classes'], ['academics.classes.delete', 'Delete classes'],
    ['academics.courses.create', 'Create courses'], ['academics.courses.edit', 'Edit courses'], ['academics.courses.delete', 'Delete courses'],
    ['academics.subjects.create', 'Create subjects'], ['academics.subjects.edit', 'Edit subjects'], ['academics.subjects.delete', 'Delete subjects'],
    ['academics.assign_students', 'Assign students to classes'],
    ['academics.assign_teachers', 'Assign teachers to subjects'],
  ] },
  { title: 'Timetable', items: [
    ['timetable.view', 'View timetable'], ['timetable.manage', 'Create, edit and publish timetable'],
  ] },
  { title: 'Exams and results', items: [
    ['exams.view', 'View examinations'], ['exams.manage', 'Manage examinations'],
    ['results.view', 'View results'],
  ] },
  { title: 'Settings and communication', items: [
    ['settings.view', 'View school settings'], ['settings.manage', 'Manage school settings'],
    ['messages.view', 'View messages'], ['messages.send', 'Send messages'], ['messages.manage', 'Archive and organise messages'],
    ['profile.view', 'View profile'], ['profile.edit', 'Edit profile'],
  ] },
  { title: 'Teacher workspace', items: [
    ['teacher.subjects.view', 'View assigned subjects'], ['teacher.class.view', 'View assigned class and students'],
  ] },
  { title: 'Student learning', items: [
    ['student.courses.view', 'View courses'], ['student.materials.view', 'View learning materials'],
    ['student.assignments.view', 'View assignments'], ['student.exams.view', 'View examinations'],
    ['student.results.view', 'View results'], ['student.timetable.view', 'View timetable'],
    ['student.notifications.view', 'View notifications'], ['student.settings.view', 'View account settings'], ['student.settings.edit', 'Edit account settings'],
  ] },
] as const

const permissionDefaults = (): Record<string, boolean> =>
  Object.fromEntries(PERMISSION_GROUPS.flatMap((group) => group.items.map(([key]) => [key, false] as const)))

const normalizePermissions = (value: Record<string, boolean>): Record<string, boolean> => {
  const allowed = permissionDefaults()
  for (const key of Object.keys(allowed)) {
    allowed[key] = value[key] === true
  }
  return allowed
}

const PlatformAccessControl = () => {
  const [role, setRole] = useState<UserRole>('school_admin')
  const [users, setUsers] = useState<AccessUser[]>([])
  const [selectedUserId, setSelectedUserId] = useState('')
  const [permissions, setPermissions] = useState<Record<string, boolean>>(permissionDefaults())
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const token = sessionStorage.getItem('kidstech.platform.session')
  const selectedUser = useMemo(() => users.find((user) => user.id === selectedUserId) ?? null, [users, selectedUserId])

  useEffect(() => {
    const controller = new AbortController()
    const loadUsers = async () => {
      setLoading(true)
      setError('')
      setNotice('')
      setSelectedUserId('')
      setPermissions(permissionDefaults())
      try {
        const response = await fetch(`/api/platform/access-control/users?role=${role}`, {
          headers: { Accept: 'application/json', Authorization: `Bearer ${token ?? ''}` },
          cache: 'no-store',
          signal: controller.signal,
        })
        const data = await response.json().catch(() => null) as { users?: unknown; message?: string } | null
        if (!response.ok) {
          throw new Error(data?.message ?? (response.status === 403
            ? 'Super Admin access is required.'
            : `Users could not be loaded (HTTP ${response.status}).`))
        }
        if (!data || !Array.isArray(data.users)) {
          throw new Error('The server returned an invalid user list. Check the backend response.')
        }
        setUsers(data.users as AccessUser[])
      } catch (cause) {
        if (cause instanceof Error && cause.name === 'AbortError') return
        setError(cause instanceof Error ? cause.message : 'Users could not be loaded.')
        setUsers([])
      } finally {
        if (!controller.signal.aborted) setLoading(false)
      }
    }
    void loadUsers()
    return () => controller.abort()
  }, [role, token])

  const savePermissions = async () => {
    if (!selectedUser) return
    setSaving(true)
    setError('')
    setNotice('')
    try {
      const response = await fetch(`/api/platform/access-control/users/${selectedUser.id}`, {
        method: 'PUT',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token ?? ''}`,
        },
        body: JSON.stringify({ role, permissions }),
      })
      const result = await response.json().catch(() => null) as { message?: string } | null
      if (!response.ok) {
        throw new Error(result?.message ?? `Permissions could not be saved (HTTP ${response.status}).`)
      }
      setUsers((current) => current.map((user) => user.id === selectedUser.id ? { ...user, permissions: { ...permissions } } : user))
      setNotice('Permissions saved. Changes apply to the user’s next protected request.')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Permissions could not be saved.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="platform-access" aria-labelledby="platform-access-title">
      <header className="platform-access__header">
        <div>
          <p className="platform-access__eyebrow">SUPER ADMIN CONTROL</p>
          <h1 id="platform-access-title">User access permissions</h1>
          <p>Grant access per user. Anything not selected remains denied.</p>
        </div>
      </header>

      <div className="platform-access__selectors">
        <label>
          User role
          <select value={role} onChange={(event) => setRole(event.target.value as UserRole)}>
            {ROLE_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </label>
        <label>
          Select user
          <select
            value={selectedUserId}
            onChange={(event) => {
              const userId = event.target.value
              const user = users.find((item) => item.id === userId)
              setSelectedUserId(userId)
              setPermissions(user ? normalizePermissions(user.permissions) : permissionDefaults())
            }}
            disabled={loading || users.length === 0}
          >
            <option value="">Choose a user</option>
            {users.map((user) => (
              <option key={user.id} value={user.id}>
                {user.firstName} {user.lastName}
              </option>
            ))}
          </select>
        </label>
      </div>

      {loading && <p className="platform-access__status">Loading users…</p>}
      {!loading && users.length === 0 && !error && <p className="platform-access__status platform-access__status--empty">No users found for this role.</p>}
      {selectedUser && (
        <>
          <div className="platform-access__user">
            <strong>{selectedUser.firstName} {selectedUser.lastName}</strong>
            <span>{selectedUser.email ?? selectedUser.username}</span>
          </div>
          <div className="platform-access__groups">
            {PERMISSION_GROUPS.map((group) => (
              <fieldset className="platform-access__group" key={group.title}>
                <legend>{group.title}</legend>
                <div className="platform-access__checks">
                  {group.items.map(([key, label]) => (
                    <label className="platform-access__check" key={key}>
                      <input
                        type="checkbox"
                        checked={permissions[key] === true}
                        onChange={(event) => setPermissions((current) => ({ ...current, [key]: event.target.checked }))}
                      />
                      <span>{label}</span>
                    </label>
                  ))}
                </div>
              </fieldset>
            ))}
          </div>
          <div className="platform-access__footer">
            <button type="button" onClick={() => setPermissions(permissionDefaults())} disabled={saving}>Revoke all</button>
            <button type="button" onClick={() => void savePermissions()} disabled={saving}>
              {saving ? 'Saving…' : 'Save permissions'}
            </button>
          </div>
        </>
      )}
      {error && <p className="platform-access__error" role="alert">{error}</p>}
      {notice && <p className="platform-access__notice" role="status">{notice}</p>}
    </section>
  )
}

export default PlatformAccessControl
