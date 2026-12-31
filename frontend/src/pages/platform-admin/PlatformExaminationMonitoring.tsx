import { useEffect, useMemo, useState } from 'react'
import '../../components/dashboard/ExaminationWorkspace.css'

type SchoolRow = {
  schoolId: string
  schoolName: string
  examinationCount: number
  activeExaminations: number
  attemptCount: number
  submittedAttempts: number
}

const numberValue = (value: number) => Number.isFinite(value) ? value.toLocaleString() : '0'

export default function PlatformExaminationMonitoring() {
  const [rows, setRows] = useState<SchoolRow[]>([])
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(() => Boolean(sessionStorage.getItem('kidstech.platform.session')))
  const [error, setError] = useState(() => sessionStorage.getItem('kidstech.platform.session') ? '' : 'Your platform session has expired. Sign in again.')
  const [reload, setReload] = useState(0)

  useEffect(() => {
    const token = sessionStorage.getItem('kidstech.platform.session')
    if (!token) return
    const controller = new AbortController()
    const load = async () => {
      setLoading(true)
      setError('')
      try {
        const response = await fetch('/api/platform/examinations/overview', {
          headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
          cache: 'no-store',
          signal: controller.signal,
        })
        const data: unknown = await response.json().catch(() => null)
        if (!response.ok) {
          const message = typeof data === 'object' && data !== null && 'message' in data && typeof data.message === 'string'
            ? data.message : 'Examination monitoring could not be loaded.'
          throw new Error(message)
        }
        if (typeof data !== 'object' || data === null || !('schools' in data) || !Array.isArray(data.schools)) {
          throw new Error('The monitoring response is invalid. Please refresh or contact support.')
        }
        setRows(data.schools as SchoolRow[])
      } catch (cause) {
        if (cause instanceof Error && cause.name === 'AbortError') return
        setError(cause instanceof Error ? cause.message : 'Examination monitoring could not be loaded.')
      } finally {
        if (!controller.signal.aborted) setLoading(false)
      }
    }
    void load()
    return () => controller.abort()
  }, [reload])

  const visibleRows = useMemo(() => {
    const term = query.trim().toLocaleLowerCase()
    return term ? rows.filter((row) => row.schoolName.toLocaleLowerCase().includes(term)) : rows
  }, [query, rows])

  const totals = useMemo(() => rows.reduce((sum, row) => ({
    examinations: sum.examinations + (Number(row.examinationCount) || 0),
    active: sum.active + (Number(row.activeExaminations) || 0),
    attempts: sum.attempts + (Number(row.attemptCount) || 0),
    submitted: sum.submitted + (Number(row.submittedAttempts) || 0),
  }), { examinations: 0, active: 0, attempts: 0, submitted: 0 }), [rows])

  return (
    <section className="ktg-exam-workspace ktg-platform-exam-monitoring" aria-labelledby="platform-exam-title">
      <header className="ktg-platform-exam-heading">
        <div>
          <p>PLATFORM OVERSIGHT</p>
          <h1 id="platform-exam-title">Examinations &amp; CBT monitoring</h1>
          <p>Read-only activity summaries across active schools. Examination content and student responses remain within each school.</p>
        </div>
        <button type="button" onClick={() => setReload((value) => value + 1)} disabled={loading}>
          {loading ? 'Refreshing…' : 'Refresh data'}
        </button>
      </header>

      {error && <div className="ktg-platform-exam-error" role="alert"><span>{error}</span><button type="button" onClick={() => setReload((value) => value + 1)} disabled={loading}>Try again</button></div>}

      <div className="ktg-platform-exam-metrics" aria-label="Platform examination totals">
        <article><span>Schools reporting</span><strong>{numberValue(rows.length)}</strong></article>
        <article><span>Total examinations</span><strong>{numberValue(totals.examinations)}</strong></article>
        <article><span>Active examinations</span><strong>{numberValue(totals.active)}</strong></article>
        <article><span>Student attempts</span><strong>{numberValue(totals.attempts)}</strong></article>
        <article><span>Submitted attempts</span><strong>{numberValue(totals.submitted)}</strong></article>
      </div>

      <div className="ktg-platform-exam-toolbar">
        <label htmlFor="platform-exam-school-search">Find a school</label>
        <input id="platform-exam-school-search" type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search school name…" />
        <span>{loading ? 'Loading records…' : `${visibleRows.length.toLocaleString()} of ${rows.length.toLocaleString()} schools`}</span>
      </div>

      <div className="ktg-platform-exam-table-wrap">
        <table>
          <thead><tr><th scope="col">School</th><th scope="col">Examinations</th><th scope="col">Active</th><th scope="col">Attempts</th><th scope="col">Submitted</th></tr></thead>
          <tbody>
            {loading ? <tr><td colSpan={5}>Loading school examination activity…</td></tr>
              : error ? <tr><td colSpan={5}>Monitoring data is currently unavailable.</td></tr>
              : visibleRows.length === 0 ? <tr><td colSpan={5}>{rows.length ? 'No schools match your search.' : 'No examination activity is available yet.'}</td></tr>
              : visibleRows.map((row) => <tr key={row.schoolId}>
                <td><strong>{row.schoolName || 'Unnamed school'}</strong></td>
                <td>{numberValue(row.examinationCount)}</td>
                <td><span className={row.activeExaminations > 0 ? 'ktg-platform-exam-active' : ''}>{numberValue(row.activeExaminations)}</span></td>
                <td>{numberValue(row.attemptCount)}</td>
                <td>{numberValue(row.submittedAttempts)}</td>
              </tr>)}
          </tbody>
        </table>
      </div>
      <p className="ktg-platform-exam-footnote">Platform oversight is aggregated and read-only. Use the school administration workspace for examination configuration and individual records.</p>
    </section>
  )
}
