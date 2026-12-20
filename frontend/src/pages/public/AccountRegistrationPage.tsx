import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { Link } from 'react-router-dom'
import GoogleSignInButton from '../../components/GoogleSignInButton'
import './StudentRegistrationPage.css'

type SchoolOption = { id: string; name: string; registrationEnabled: boolean }
type AccountType = 'student' | 'school_admin'
type SchoolAdminAuthMethod = 'google' | 'kids_tech'

const AccountRegistrationPage = () => {
  const [accountType, setAccountType] = useState<AccountType>('student')
  const [schoolAdminAuthMethod, setSchoolAdminAuthMethod] = useState<SchoolAdminAuthMethod>('google')
  const [schools, setSchools] = useState<SchoolOption[]>([])
  const [schoolsLoading, setSchoolsLoading] = useState(true)
  const [schoolsError, setSchoolsError] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [notice, setNotice] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [showPassword, setShowPassword] = useState(false)
  const [googleCredential, setGoogleCredential] = useState('')
  const [googleEmail, setGoogleEmail] = useState('')

  const hasGoogleAccount = Boolean(googleCredential && googleEmail)

  // Display only: the backend independently verifies the signed Google credential.
  const getGoogleEmailForDisplay = (credential: string) => {
    try {
      const payload = credential.split('.')[1]
      if (!payload) return ''
      const base64 = payload.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - payload.length % 4) % 4)
      const decoded = JSON.parse(atob(base64)) as { email?: unknown }
      return typeof decoded.email === 'string' ? decoded.email.toLowerCase() : ''
    } catch {
      return ''
    }
  }

  useEffect(() => {
    const controller = new AbortController()
    const loadSchools = async () => {
      try {
        const response = await fetch('/api/schools/registration-options', {
          headers: { Accept: 'application/json' },
          signal: controller.signal,
        })
        if (!response.ok) throw new Error('Schools could not be loaded.')
        const data: unknown = await response.json()
        if (typeof data !== 'object' || data === null || !('schools' in data) || !Array.isArray(data.schools)) {
          throw new Error('Invalid school list.')
        }
        const options = data.schools.filter(
          (item): item is SchoolOption =>
            typeof item === 'object' && item !== null &&
            'id' in item && typeof item.id === 'string' &&
            'name' in item && typeof item.name === 'string' &&
            'registrationEnabled' in item && typeof item.registrationEnabled === 'boolean',
        )
        setSchools(options)
        setSchoolsError(options.length ? '' : 'No active schools are currently available.')
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') return
        setSchoolsError('The school list is unavailable. Please try again later.')
      } finally {
        if (!controller.signal.aborted) setSchoolsLoading(false)
      }
    }
    void loadSchools()
    return () => controller.abort()
  }, [])

  // The API returns active schools. Student registration additionally requires
  // registration_enabled; School Admin applications do not.
  const availableSchools = accountType === 'school_admin'
    ? schools
    : schools.filter((school) => school.registrationEnabled)

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setNotice('')
    const form = event.currentTarget
    const data = new FormData(form)
    const schoolId = String(data.get('schoolId') ?? '')
    if (!schoolId) {
      setNotice('Select an active school before continuing.')
      return
    }
    if (accountType === 'school_admin' && schoolAdminAuthMethod === 'google' && !googleCredential) {
      setNotice('Verify your Google account before submitting your School Admin application.')
      return
    }
    if (accountType === 'school_admin' && schoolAdminAuthMethod === 'kids_tech' && (password.length < 10 || password !== confirmPassword)) {
      setNotice('Use a password of 10–128 characters and make sure both password fields match.')
      return
    }
    if (accountType === 'student' && (password.length < 10 || password.length > 128 || password !== confirmPassword)) {
      setNotice('Use a password of 10–128 characters and make sure both password fields match.')
      return
    }

    const firstName = String(data.get('firstName') ?? '').trim()
    const middleName = String(data.get('middleName') ?? '').trim()
    const lastName = String(data.get('lastName') ?? '').trim()
    if ([firstName, middleName, lastName].some((name) => /[\s-]/.test(name))) {
      setNotice('Enter one word only in each name field. Do not include spaces.')
      return
    }

    const payload: Record<string, string | boolean> = {
      schoolId,
      firstName,
      middleName,
      lastName,
      agreeTerms: true,
    }

    let endpoint = '/api/students'

    if (accountType === 'school_admin') {
      endpoint = '/api/school-admins'
      payload.phoneNumber = String(data.get('phoneNumber') ?? '').trim()
      payload.authMethod = schoolAdminAuthMethod
      if (schoolAdminAuthMethod === 'google') {
        payload.googleCredential = googleCredential
      } else {
        payload.email = String(data.get('email') ?? '').trim().toLowerCase()
        payload.password = password
        payload.confirmPassword = confirmPassword
      }
    } else {
      const username = String(data.get('username') ?? '').trim()
      const confirmUsername = String(data.get('confirmUsername') ?? '').trim()
      if (username.toLowerCase() !== confirmUsername.toLowerCase()) {
        setNotice('Usernames do not match.')
        return
      }
      payload.username = username
      payload.confirmUsername = confirmUsername
      payload.password = password
      payload.confirmPassword = confirmPassword
    }

    setSubmitting(true)
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(payload),
      })
      const result: unknown = await response.json()
      const message = response.status >= 500
        ? 'We couldn’t submit your application. Please try again. If the problem continues, contact Kids Tech Global support.'
        : typeof result === 'object' && result !== null && 'message' in result && typeof result.message === 'string'
          ? result.message
          : response.ok ? 'Account created successfully.' : 'Registration could not be completed.'
      setNotice(message)
      if (response.ok) {
        form.reset()
        setPassword('')
        setConfirmPassword('')
        setGoogleCredential('')
        setGoogleEmail('')
      }
    } catch {
      setNotice('The registration service is unavailable. Please try again later.')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <main className="student-auth">
      <section className="student-auth__brand" aria-labelledby="register-brand-heading">
        <Link className="student-auth__brand-link" to="/" aria-label="Kids Tech Global home">
          <svg className="student-auth__brand-logo" viewBox="0 0 170 56" fill="none" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Kids Tech Global">
            <text x="0" y="27" fontFamily="'Plus Jakarta Sans', sans-serif" fontWeight="800" fontSize="22" letterSpacing="0.5">
              <tspan fill="#EF4444">K</tspan><tspan fill="#FACC15">I</tspan><tspan fill="#22C55E">D</tspan><tspan fill="#38BDF8">S</tspan><tspan fill="#64748B" dx="4">TECH</tspan>
            </text>
            <text x="16" y="48" fontFamily="'Plus Jakarta Sans', sans-serif" fontWeight="800" fontSize="21" letterSpacing="1.2" fill="#FFFFFF">GLOBAL</text>
          </svg>
        </Link>
        <div className="student-auth__intro">
          <p className="student-auth__eyebrow">CBT examination portal</p>
          <h1 id="register-brand-heading">One platform for learning, teaching and assessment.</h1>
          <p>Create a student account or apply to administer an existing school.</p>
        </div>
        <p className="student-auth__footnote">School Admin applications are reviewed by Kids Tech Global. Registration does not create a school.</p>
      </section>

      <section className="student-auth__form-panel" aria-labelledby="register-heading">
        <div className="student-auth__form-container">
          <header className="student-auth__form-header">
            <h2 id="register-heading">Create your account</h2>
            <p>Choose the account type that best describes you.</p>
          </header>

          <form className="student-register-form" onSubmit={handleSubmit}>
            <fieldset className="account-type-choice">
              <legend>Account type</legend>
              <label>
                <input
                  type="radio"
                  name="accountType"
                  value="student"
                  checked={accountType === 'student'}
                  onChange={() => {
                    setAccountType('student')
                    setGoogleCredential('')
                    setGoogleEmail('')
                    setNotice('')
                  }}
                />
                <span>Student</span>
              </label>
              <label>
                <input
                  type="radio"
                  name="accountType"
                  value="school_admin"
                  checked={accountType === 'school_admin'}
                  onChange={() => {
                    setAccountType('school_admin')
                    setPassword('')
                    setConfirmPassword('')
                    setNotice('')
                  }}
                />
                <span>School Admin</span>
              </label>
            </fieldset>

            <div className="student-field">
              <label htmlFor="register-school">School</label>
              <select
                id="register-school"
                name="schoolId"
                defaultValue=""
                required
                disabled={schoolsLoading || availableSchools.length === 0}
              >
                <option value="" disabled>
                  {schoolsLoading ? 'Loading schools…' : 'Select your school'}
                </option>
                {availableSchools.map((school) => (
                  <option key={school.id} value={school.id}>{school.name}</option>
                ))}
              </select>
              <small role="status">
                {schoolsError || (
                  accountType === 'school_admin'
                    ? 'Choose the active school you are applying to administer.'
                    : 'Choose your school. It must have student registration enabled.'
                )}
              </small>
            </div>

            <div className="student-field">
              <label htmlFor="register-first-name">First name</label>
              <input id="register-first-name" name="firstName" type="text" autoComplete="given-name" minLength={1} maxLength={80} pattern="[^\s-]+" title="Enter one word only." placeholder="Enter your first name" required />
            </div>
            <div className="student-field">
              <label htmlFor="register-middle-name">Middle name <span>(optional)</span></label>
              <input id="register-middle-name" name="middleName" type="text" autoComplete="additional-name" maxLength={80} pattern="[^\s-]+" title="Enter one word only." placeholder="Enter your middle name" />
            </div>
            <div className="student-field">
              <label htmlFor="register-last-name">Last name</label>
              <input id="register-last-name" name="lastName" type="text" autoComplete="family-name" minLength={1} maxLength={80} pattern="[^\s-]+" title="Enter one word only." placeholder="Enter your last name" required />
            </div>

            {accountType === 'student' ? (
              <>
                <div className="student-field">
                  <label htmlFor="register-username">Username</label>
                  <input id="register-username" name="username" type="text" autoComplete="username" autoCapitalize="none" spellCheck={false} minLength={3} maxLength={64} pattern="[A-Za-z0-9._-]+" placeholder="Choose a username" required />
                  <small>Use 3–64 letters, numbers, dots, underscores or hyphens. You do not need an email address or invitation code.</small>
                </div>
                <div className="student-field">
                  <label htmlFor="register-confirm-username">Confirm username</label>
                  <input id="register-confirm-username" name="confirmUsername" type="text" autoCapitalize="none" spellCheck={false} minLength={3} maxLength={64} pattern="[A-Za-z0-9._-]+" placeholder="Enter your username again" required />
                </div>
              </>
            ) : (
              <div className="student-field">
                <label htmlFor="register-phone">Phone number</label>
                <input id="register-phone" name="phoneNumber" type="tel" autoComplete="tel" minLength={7} maxLength={32} pattern="\+?[0-9 ()-]{7,32}" placeholder="e.g. +234 800 000 0000" required />
              </div>
            )}

            {accountType === 'school_admin' && (
              <>
              <fieldset className="account-type-choice">
                <legend>Registration method</legend>
                <label>
                  <input type="radio" name="schoolAdminAuthMethod" value="google" checked={schoolAdminAuthMethod === 'google'} onChange={() => {
                    setSchoolAdminAuthMethod('google')
                    setPassword('')
                    setConfirmPassword('')
                    setNotice('')
                  }} />
                  <span>Continue with Google</span>
                </label>
                <label>
                  <input type="radio" name="schoolAdminAuthMethod" value="kids_tech" checked={schoolAdminAuthMethod === 'kids_tech'} onChange={() => {
                    setSchoolAdminAuthMethod('kids_tech')
                    setGoogleCredential('')
                    setGoogleEmail('')
                    setNotice('')
                  }} />
                  <span>Use Kids Tech account</span>
                </label>
              </fieldset>

              {schoolAdminAuthMethod === 'google' ? (
                <section className="google-verification" aria-labelledby="google-verification-heading">
                  <div className="google-verification__heading">
                    <span className="google-verification__step">Step 2</span>
                    <div>
                      <h3 id="google-verification-heading">Connect your Google account</h3>
                      <p>Use the Google account you want associated with your School Admin profile.</p>
                    </div>
                  </div>
                  <GoogleSignInButton onCredential={(credential) => {
                    const selectedEmail = getGoogleEmailForDisplay(credential)
                    setGoogleCredential(credential)
                    setGoogleEmail(selectedEmail)
                    setNotice('')
                  }} />
                  {googleEmail ? (
                    <div className="google-verification__result is-matched" role="status" aria-live="polite">
                      <span className="google-verification__result-icon" aria-hidden="true">✓</span>
                      <span><strong>{googleEmail}</strong>{' will be used for your application.'}</span>
                    </div>
                  ) : (
                    <p className="google-verification__waiting" role="status">Verify your existing Google account to continue.</p>
                  )}
                </section>
              ) : (
                <>
                  <div className="student-field">
                    <label htmlFor="register-admin-email">Email address</label>
                    <input id="register-admin-email" name="email" type="email" autoComplete="email" maxLength={254} placeholder="name@example.com" required />
                  </div>
                  <div className="student-field">
                    <label htmlFor="register-admin-password">Password</label>
                    <input id="register-admin-password" type="password" autoComplete="new-password" minLength={10} maxLength={128} value={password} onChange={(event) => setPassword(event.target.value)} placeholder="Create a password" required />
                    <small>Use at least 10 characters.</small>
                  </div>
                  <div className="student-field">
                    <label htmlFor="register-admin-confirm-password">Confirm password</label>
                    <input id="register-admin-confirm-password" type="password" autoComplete="new-password" minLength={10} maxLength={128} value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} placeholder="Enter your password again" required />
                  </div>
                </>
              )}
              </>
            )}

            {accountType === 'student' && (
              <>
                <div className="student-field">
                  <label htmlFor="register-password">Password</label>
                  <div className="student-password-wrap">
                    <input id="register-password" name="password" type={showPassword ? 'text' : 'password'} autoComplete="new-password" minLength={10} maxLength={128} value={password} onChange={(event) => setPassword(event.target.value)} placeholder="Create a password" required />
                    <button type="button" onClick={() => setShowPassword((visible) => !visible)} aria-label={showPassword ? 'Hide password' : 'Show password'} aria-pressed={showPassword}>{showPassword ? 'Hide' : 'Show'}</button>
                  </div>
                  <small>Use at least 10 characters. Avoid common or reused passwords.</small>
                </div>

                <div className="student-field">
                  <label htmlFor="register-confirm-password">Confirm password</label>
                  <input id="register-confirm-password" name="confirmPassword" type="password" autoComplete="new-password" minLength={10} maxLength={128} value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} placeholder="Enter your password again" required />
                </div>
              </>
            )}

            <label className="student-terms">
              <input type="checkbox" name="agreeTerms" required />
              <span>I agree to the account terms and acceptable use policy.</span>
            </label>

            {notice && <p className="student-form-notice" role="alert">{notice}</p>}
            <button
              className="student-submit"
              type="submit"
              disabled={
                submitting ||
                schoolsLoading ||
                availableSchools.length === 0 ||
                (accountType === 'school_admin' && schoolAdminAuthMethod === 'google' && !googleCredential) ||
                ((accountType === 'student' || (accountType === 'school_admin' && schoolAdminAuthMethod === 'kids_tech')) && (!password || password !== confirmPassword || password.length < 10))
              }
            >
              {submitting ? 'Submitting…' : accountType === 'student' ? 'Create account' : 'Submit application'}
            </button>
          </form>

          <aside className="student-info-note">
            {accountType === 'student'
              ? 'Student accounts are linked to a school and use a username and password. A middle name is optional; no invitation code is required.'
              : 'Your School Admin application will be reviewed by Kids Tech Global. You can sign in only after your account is approved.'}
          </aside>
          <p className="student-signin">Already have an account? <Link to="/login">Sign in</Link></p>
          <p className="student-back-home"><Link to="/">Back to home page</Link></p>
        </div>
      </section>
    </main>
  )
}

export default AccountRegistrationPage
