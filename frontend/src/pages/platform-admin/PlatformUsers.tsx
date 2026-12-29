import { useEffect, useMemo, useState } from 'react'
import './PlatformUsers.css'

type UserRole = 'school_admin' | 'teacher' | 'student'
type PlatformUser = {
  id: string
  firstName: string
  lastName: string
  username: string
  email: string | null
  role: UserRole
  permissions: Record<string, boolean>
}

const roles: { value: UserRole; label: string }[] = [
  { value: 'school_admin', label: 'School Admins' },
  { value: 'teacher', label: 'Teachers' },
  { value: 'student', label: 'Students' },
]

const PlatformUsers = () => {
  const [role, setRole] = useState<UserRole>('school_admin')
  const [users, setUsers] = useState<PlatformUser[]>([])
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    const load = async () => {
      setLoading(true)
      setError('')
      const token = sessionStorage.getItem('kidstech.platform.session')
      if (!token) {
        window.location.assign('/platform-admin/login')
        return
      }
      try {
        const response = await fetch(`/api/platform/access-control/users?role=${role}`, {
          headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
          cache: 'no-store',
          signal: controller.signal,
        })
        const result: unknown = await response.json().catch(() => null)
        if (!response.ok) {
          const message = typeof result === 'object' && result !== null && 'message' in result && typeof result.message === 'string'
            ? result.message
            : response.status === 403 ? 'Super Admin access is required to view the platform-wide user directory.' : 'Users could not be loaded.'
          throw new Error(message)
        }
        if (typeof result !== 'object' || result === null || !('users' in result) || !Array.isArray(result.users)) {
          throw new Error('The server returned an invalid user directory response.')
        }
        setUsers(result.users as PlatformUser[])
      } catch (cause) {
        if (cause instanceof Error && cause.name === 'AbortError') return
        setUsers([])
        setError(cause instanceof Error ? cause.message : 'Users could not be loaded.')
      } finally {
        if (!controller.signal.aborted) setLoading(false)
      }
    }
    void load()
    return () => controller.abort()
  }, [role, reload])

  const visibleUsers = useMemo(() => {
    const term = query.trim().toLocaleLowerCase()
    if (!term) return users
    return users.filter((user) =>
      [user.firstName, user.lastName, user.username, user.email ?? '', user.id]
        .some((value) => value.toLocaleLowerCase().includes(term)),
    )
  }, [query, users])

  return (
    <section className="platform-users" aria-labelledby="platform-users-title">
      <header className="platform-users__header">
        <div>
          <p className="platform-users__eyebrow">USER MANAGEMENT</p>
          <h1 id="platform-users-title">Platform Users</h1>
          <p>Browse existing school administrators, teachers and students registered on the platform.</p>
        </div>
        <div className="platform-users__count">
          <span>{loading ? 'Loading users' : 'Matching users'}</span>
          <strong>{visibleUsers.length.toLocaleString()}</strong>
        </div>
      </header>

      <div className="platform-users__toolbar">
        <label>
          <span>Account type</span>
          <select value={role} onChange={(event) => setRole(event.target.value as UserRole)}>
            {roles.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
          </select>
        </label>
        <label className="platform-users__search">
          <span>Search users</span>
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Name, email, username or ID" />
        </label>
        <button type="button" onClick={() => setReload((value) => value + 1)} disabled={loading}>Refresh</button>
      </div>

      {error && (
        <div className="platform-users__error" role="alert">
          <p>{error}</p>
          <button type="button" onClick={() => setReload((value) => value + 1)}>Try again</button>
        </div>
      )}

      <div className="platform-users__table-wrap">
        <table>
          <thead>
            <tr><th scope="col">User</th><th scope="col">Username</th><th scope="col">Email</th><th scope="col">Enabled permissions</th><th scope="col">Account ID</th></tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={5} className="platform-users__empty">Loading platform users…</td></tr>
            ) : error ? (
              <tr><td colSpan={5} className="platform-users__empty">The user directory is unavailable.</td></tr>
            ) : visibleUsers.length === 0 ? (
              <tr><td colSpan={5} className="platform-users__empty platform-users__empty--no-users">No matching {roles.find((item) => item.value === role)?.label.toLowerCase()} found.</td></tr>
            ) : visibleUsers.map((user) => (
              <tr key={user.id}>
                <td><strong>{user.firstName} {user.lastName}</strong><small>{roles.find((item) => item.value === user.role)?.label.slice(0, -1) ?? user.role}</small></td>
                <td>{user.username || '—'}</td>
                <td>{user.email || '—'}</td>
                <td>{Object.values(user.permissions ?? {}).filter(Boolean).length}</td>
                <td><code>{user.id}</code></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="platform-users__footnote">This directory is read-only. Permission changes remain in the Access Control workspace and require Super Admin authorization.</p>
    </section>
  )
}

export default PlatformUsers
