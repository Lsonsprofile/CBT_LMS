import { useCallback, useEffect, useState } from 'react'
import './PlatformAuditLogs.css'

type AuditLog = {
  id: string
  schoolId: string | null
  actorUserId: string | null
  actorType: string
  action: string
  resourceType: string
  resourceId: string | null
  beforeData: unknown
  afterData: unknown
  ipAddress: string | null
  createdAt: string
}

export default function PlatformAuditLogs() {
  const [logs, setLogs] = useState<AuditLog[]>([])
  const [query, setQuery] = useState('')
  const [actorType, setActorType] = useState('')
  const [offset, setOffset] = useState(0)
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  const limit = 50

  const load = useCallback(async () => {
    const token = sessionStorage.getItem('kidstech.platform.session')
    if (!token) {
      setError('Your platform session has expired. Sign in again.')
      setLoading(false)
      return
    }
    setLoading(true)
    setError('')
    try {
      const params = new URLSearchParams({ limit: String(limit), offset: String(offset) })
      if (query.trim()) params.set('q', query.trim())
      if (actorType) params.set('actorType', actorType)
      const response = await fetch(`/api/platform/audit-logs?${params}`, {
        headers: { Authorization: `Bearer ${token}` },
        cache: 'no-store',
      })
      const payload = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(payload.message || 'Audit logs could not be loaded.')
      setLogs(Array.isArray(payload.logs) ? payload.logs : [])
      setTotal(Number(payload.total) || 0)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Audit logs could not be loaded.')
    } finally {
      setLoading(false)
    }
  }, [actorType, offset, query])

  useEffect(() => {
    // Defer the async loader so its state updates happen outside the effect's synchronous phase.
    void Promise.resolve().then(load)
  }, [load, reload])

  const formatData = (value: unknown) => {
    if (value === null || value === undefined) return '—'
    try { return JSON.stringify(value, null, 2) } catch { return String(value) }
  }

  return (
    <section className="platform-audit" aria-labelledby="platform-audit-title">
      <header className="platform-audit__heading">
        <div>
          <p className="platform-admin__eyebrow">MONITORING &amp; REPORTS</p>
          <h1 id="platform-audit-title">Platform audit logs</h1>
          <p>Review recorded administrative and system activity. Records are read-only.</p>
        </div>
        <button type="button" onClick={() => setReload((value) => value + 1)} disabled={loading}>Refresh logs</button>
      </header>
      <div className="platform-audit__filters">
        <label>Search activity
          <input value={query} onChange={(event) => { setQuery(event.target.value); setOffset(0) }} placeholder="Action, resource, actor or school ID" />
        </label>
        <label>Actor type
          <select value={actorType} onChange={(event) => { setActorType(event.target.value); setOffset(0) }}>
            <option value="">All actors</option>
            <option value="platform_admin">Platform Admin</option>
            <option value="school_admin">School Admin</option>
            <option value="teacher">Teacher</option>
            <option value="student">Student</option>
            <option value="system">System</option>
          </select>
        </label>
      </div>
      {error && <p className="platform-audit__error" role="alert">{error}</p>}
      <div className="platform-audit__table-wrap">
        <table>
          <thead><tr><th>Time</th><th>Actor</th><th>Action</th><th>Resource</th><th>School / actor ID</th><th>Details</th></tr></thead>
          <tbody>
            {loading ? <tr><td colSpan={6}>Loading audit records…</td></tr> : logs.length === 0 ? <tr><td colSpan={6}>No audit records match these filters.</td></tr> : logs.map((log) => (
              <tr key={log.id}>
                <td><time dateTime={log.createdAt}>{new Date(log.createdAt).toLocaleString()}</time></td>
                <td><span className="platform-audit__actor">{log.actorType.replaceAll('_', ' ')}</span><small>{log.actorUserId || 'System generated'}</small></td>
                <td><strong>{log.action}</strong></td>
                <td>{log.resourceType}<small>{log.resourceId || 'No resource ID'}</small></td>
                <td><small>School: {log.schoolId || 'Platform-wide'}</small><small>IP: {log.ipAddress || 'Not recorded'}</small></td>
                <td>
                  <details><summary>View change data</summary>
                    <div className="platform-audit__data"><strong>Before</strong><pre>{formatData(log.beforeData)}</pre><strong>After</strong><pre>{formatData(log.afterData)}</pre></div>
                  </details>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <footer className="platform-audit__pagination">
        <span>{total.toLocaleString()} matching records</span>
        <div>
          <button type="button" onClick={() => setOffset(Math.max(0, offset - limit))} disabled={loading || offset === 0}>Previous</button>
          <span>Page {Math.floor(offset / limit) + 1} of {Math.max(1, Math.ceil(total / limit))}</span>
          <button type="button" onClick={() => setOffset(offset + limit)} disabled={loading || offset + limit >= total}>Next</button>
        </div>
      </footer>
    </section>
  )
}
