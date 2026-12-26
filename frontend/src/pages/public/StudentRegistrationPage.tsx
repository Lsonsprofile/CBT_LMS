import { useEffect, useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import { Link } from 'react-router-dom'
import './StudentRegistrationPage.css'

type SchoolOption = {
  id: string
  name: string
}

const KIDSTECH_SCHOOL: SchoolOption = {
  id: 'kidstech-global',
  name: 'Kids Tech Global',
}

const StudentRegistrationPage = () => {
  const [showPassword, setShowPassword] = useState(false)
  const [showConfirmPassword, setShowConfirmPassword] = useState(false)
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [notice, setNotice] = useState('')
  const [issuedStudentPin, setIssuedStudentPin] = useState('')
  const [schools, setSchools] = useState<SchoolOption[]>([KIDSTECH_SCHOOL])
  const [schoolsLoading, setSchoolsLoading] = useState(true)
  const [schoolsError, setSchoolsError] = useState('')

  useEffect(() => {
    const controller = new AbortController()

    const loadSchools = async () => {
      try {
        const response = await fetch('/api/schools/registration-options', {
          headers: { Accept: 'application/json' },
          signal: controller.signal,
        })

        if (!response.ok) {
          throw new Error('School list is temporarily unavailable.')
        }

        const data: unknown = await response.json()
        if (
          typeof data !== 'object' ||
          data === null ||
          !('schools' in data) ||
          !Array.isArray(data.schools)
        ) {
          throw new Error('The school list response is invalid.')
        }

        const registeredSchools = data.schools
          .filter(
            (school): school is { id: string; name: string } =>
              typeof school === 'object' &&
              school !== null &&
              'id' in school &&
              'name' in school &&
              typeof school.id === 'string' &&
              typeof school.name === 'string' &&
              school.id.trim().length > 0 &&
              school.name.trim().length > 0,
          )
          .map((school) => ({ id: school.id, name: school.name.trim() }))
          .filter(
            (school) =>
              school.name.toLowerCase() !== KIDSTECH_SCHOOL.name.toLowerCase(),
          )

        setSchools([KIDSTECH_SCHOOL, ...registeredSchools])
        setSchoolsError('')
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') return
        setSchoolsError('Registered schools could not be loaded. You can still select Kids Tech Global.')
      } finally {
        if (!controller.signal.aborted) setSchoolsLoading(false)
      }
    }

    void loadSchools()
    return () => controller.abort()
  }, [])

  const passwordStrength = useMemo(() => {
    if (!password) return 0
    let score = 0
    if (password.length >= 10) score += 1
    if (/[a-z]/.test(password) && /[A-Z]/.test(password)) score += 1
    if (/[0-9]/.test(password) && /[^a-zA-Z0-9]/.test(password)) score += 1
    return score
  }, [password])

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setNotice('')

    const form = event.currentTarget
    const formData = new FormData(form)
    const fullName = String(formData.get('fullName') ?? '').trim().replace(/\\s+/g, ' ')
    const username = String(formData.get('username') ?? '').trim()
    const invitationCode = String(formData.get('invitationCode') ?? '').trim()
    const gradeLevel = String(formData.get('gradeLevel') ?? '')
    const schoolId = String(formData.get('schoolId') ?? '')
    const allowedGrades = [
      'Primary / Elementary',
      'JSS 1 / Grade 7',
      'JSS 2 / Grade 8',
      'JSS 3 / Grade 9',
      'SSS 1 / Grade 10',
      'SSS 2 / Grade 11',
      'SSS 3 / Grade 12',
    ]
    const allowedSchoolIds = new Set(schools.map((school) => school.id))
    const isEmail = /^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(username)
    const isUsername = /^[A-Za-z0-9._-]{3,64}$/.test(username)

    if (fullName.length < 2 || fullName.length > 120 || /[\\u0000-\\u001F\\u007F]/.test(fullName)) {
      setNotice('Enter a valid name between 2 and 120 characters.')
      return
    }
    if (username.length > 254 || (!isEmail && !isUsername)) {
      setNotice('Enter a valid school email address or username.')
      return
    }
    if (invitationCode.length < 4 || invitationCode.length > 100) {
      setNotice('Enter a valid school invitation code.')
      return
    }
    if (!allowedGrades.includes(gradeLevel) || !allowedSchoolIds.has(schoolId)) {
      setNotice('Select a valid grade and a school from the available options.')
      return
    }
    if (password.length < 10 || password.length > 128 || password !== confirmPassword) {
      setNotice('Check your password. It must be 10–128 characters and both entries must match.')
      return
    }
    if (!formData.has('agreeTerms')) {
      setNotice('You must agree to the student terms before continuing.')
      return
    }

    try {
      const response = await fetch('/api/students', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          fullName,
          username,
          invitationCode,
          gradeLevel,
          schoolId,
          password,
          confirmPassword,
          agreeTerms: true,
        }),
      })
      const result: unknown = await response.json()
      if (!response.ok) {
        const message =
          typeof result === 'object' && result !== null && 'message' in result &&
          typeof result.message === 'string'
            ? result.message
            : 'Registration could not be completed. Check your details and try again.'
        setNotice(message)
        return
      }
      const successMessage =
        typeof result === 'object' && result !== null && 'message' in result &&
        typeof result.message === 'string'
          ? result.message
          : 'Registration received. Account activation is required.'
      setNotice(successMessage)
      if (typeof result === 'object' && result !== null && 'studentPin' in result && typeof result.studentPin === 'string') {
        setIssuedStudentPin(result.studentPin)
      }
      form.reset()
      setPassword('')
      setConfirmPassword('')
    } catch {
      setNotice('The registration service is unavailable. Please try again later.')
    }
  }

  const strengthLabel = ['Use at least 10 characters', 'Weak', 'Fair', 'Strong']

  return (
    <main className="student-auth">
      <section className="student-auth__brand" aria-labelledby="student-brand-heading">
        <Link className="student-auth__brand-link" to="/" aria-label="Kids Tech Global home">
          <svg
            className="student-auth__brand-logo"
            viewBox="0 0 170 56"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
            role="img"
            aria-label="Kids Tech Global"
          >
            <text x="0" y="27" fontFamily="'Plus Jakarta Sans', sans-serif" fontWeight="800" fontSize="22" letterSpacing="0.5">
              <tspan fill="#EF4444">K</tspan>
              <tspan fill="#FACC15">I</tspan>
              <tspan fill="#22C55E">D</tspan>
              <tspan fill="#38BDF8">S</tspan>
              <tspan fill="#64748B" dx="4">TECH</tspan>
            </text>
            <text x="16" y="48" fontFamily="'Plus Jakarta Sans', sans-serif" fontWeight="800" fontSize="21" letterSpacing="1.2" fill="#FFFFFF">
              GLOBAL
            </text>
          </svg>
        </Link>

        <div className="student-auth__intro">
          <p className="student-auth__eyebrow">Learning starts here</p>
          <h1 id="student-brand-heading">Create your student account</h1>
          <p>
            Register with your school invitation to access your classes, interactive
            lessons, coding activities and learning progress.
          </p>
        </div>

        <p className="student-auth__footnote">
          Student accounts are connected to the school that issued the invitation.
        </p>
      </section>

      <section className="student-auth__form-panel" aria-labelledby="register-heading">
        <div className="student-auth__form-container">
          <header className="student-auth__form-header">
            <p className="student-auth__eyebrow student-auth__eyebrow--dark">Student registration</p>
            <h2 id="register-heading">Create account</h2>
            <p>Enter the details supplied by your school.</p>
          </header>

          <form className="student-register-form" onSubmit={handleSubmit}>
            <div className="student-field">
              <label htmlFor="student-full-name">Full name</label>
              <input
                id="student-full-name"
                name="fullName"
                type="text"
                autoComplete="name"
                placeholder="e.g. Amara Okafor"
                minLength={2}
                maxLength={120}
                required
              />
            </div>

            <div className="student-field">
              <label htmlFor="student-username">School email or username</label>
              <input
                id="student-username"
                name="username"
                type="text"
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                placeholder="Enter your school email or username"
                maxLength={254}
                required
              />
            </div>

            <div className="student-field">
              <label htmlFor="student-invitation">School invitation code</label>
              <input
                id="student-invitation"
                name="invitationCode"
                type="text"
                autoComplete="off"
                placeholder="Enter the code provided by your school"
                maxLength={100}
                required
              />
              <small>Your school uses this code to connect your account to the correct school.</small>
            </div>

            <div className="student-field-row">
              <div className="student-field">
                <label htmlFor="student-grade">Grade / Class</label>
                <select id="student-grade" name="gradeLevel" defaultValue="" required>
                  <option value="" disabled>Select grade</option>
                  <option value="Primary / Elementary">Primary / Elementary</option>
                  <option value="JSS 1 / Grade 7">JSS 1 / Grade 7</option>
                  <option value="JSS 2 / Grade 8">JSS 2 / Grade 8</option>
                  <option value="JSS 3 / Grade 9">JSS 3 / Grade 9</option>
                  <option value="SSS 1 / Grade 10">SSS 1 / Grade 10</option>
                  <option value="SSS 2 / Grade 11">SSS 2 / Grade 11</option>
                  <option value="SSS 3 / Grade 12">SSS 3 / Grade 12</option>
                </select>
              </div>
              <div className="student-field">
                <label htmlFor="student-school">School name</label>
                <select
                  id="student-school"
                  name="schoolId"
                  defaultValue={KIDSTECH_SCHOOL.id}
                  required
                  aria-describedby="student-school-help"
                >
                  <option value={KIDSTECH_SCHOOL.id}>{KIDSTECH_SCHOOL.name}</option>
                  {schools
                    .filter((school) => school.id !== KIDSTECH_SCHOOL.id)
                    .map((school) => (
                      <option key={school.id} value={school.id}>
                        {school.name}
                      </option>
                    ))}
                </select>
                <small id="student-school-help" role="status">
                  {schoolsLoading
                    ? 'Loading registered schools…'
                    : schoolsError || 'Choose the school connected to your student account.'}
                </small>
              </div>
            </div>

            <div className="student-field">
              <label htmlFor="student-password">Password</label>
              <div className="student-password-wrap">
                <input
                  id="student-password"
                  name="password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  placeholder="Create a password"
                  minLength={10}
                  maxLength={128}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  required
                />
                <button type="button" onClick={() => setShowPassword((visible) => !visible)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  aria-pressed={showPassword}>
                  {showPassword ? 'Hide' : 'Show'}
                </button>
              </div>
              <div className="student-strength" aria-live="polite">
                <div className="student-strength__bars" data-level={passwordStrength} aria-hidden="true">
                  <span /><span /><span />
                </div>
                <span>{strengthLabel[passwordStrength]}</span>
              </div>
              <small>Use at least 10 characters. Avoid common or reused passwords.</small>
            </div>

            <div className="student-field">
              <label htmlFor="student-confirm-password">Confirm password</label>
              <div className="student-password-wrap">
                <input
                  id="student-confirm-password"
                  name="confirmPassword"
                  type={showConfirmPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  placeholder="Enter your password again"
                  minLength={10}
                  maxLength={128}
                  value={confirmPassword}
                  onChange={(event) => setConfirmPassword(event.target.value)}
                  required
                />
                <button type="button"
                  onClick={() => setShowConfirmPassword((visible) => !visible)}
                  aria-label={showConfirmPassword ? 'Hide confirm password' : 'Show confirm password'}
                  aria-pressed={showConfirmPassword}>
                  {showConfirmPassword ? 'Hide' : 'Show'}
                </button>
              </div>
              {confirmPassword && (
                <small className={password === confirmPassword ? 'student-match' : 'student-mismatch'}>
                  {password === confirmPassword ? 'Passwords match.' : 'Passwords do not match.'}
                </small>
              )}
            </div>

            <label className="student-terms">
              <input type="checkbox" name="agreeTerms" required />
              <span>I agree to my school's student terms and acceptable use policy.</span>
            </label>

            {notice && <p className="student-form-notice" role="alert">{notice}</p>}
            {issuedStudentPin && (
              <div className="student-info-note" role="status" aria-live="polite">
                <strong>Your Student PIN: {issuedStudentPin}</strong>
                <p>Keep this PIN private and save it somewhere secure. It is required when you sign in from a new or unrecognised device. This PIN is shown only once.</p>
              </div>
            )}

            <button className="student-submit" type="submit"
              disabled={!password || password !== confirmPassword || password.length < 10}>
              Create student account
            </button>
          </form>

          <aside className="student-info-note">
            Your school invitation must be valid before an account can be created. Never
            share your password with another person.
          </aside>

          <p className="student-signin">
            Already have an account? <Link to="/login">Sign in</Link>
          </p>
          <p className="student-back-home"><Link to="/">Back to Kids Tech Global</Link></p>
        </div>
      </section>
    </main>
  )
}

export default StudentRegistrationPage
