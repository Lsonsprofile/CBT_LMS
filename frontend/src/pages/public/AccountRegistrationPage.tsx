import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { Link } from 'react-router-dom'
import GoogleSignInButton from '../../components/GoogleSignInButton'
import './StudentRegistrationPage.css'

type SchoolOption = { id: string; name: string; registrationEnabled: boolean }
type AccountType = 'student' | 'teacher' | 'school_admin'

const AccountRegistrationPage = () => {
  const [accountType, setAccountType] = useState<AccountType>('student')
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
  const [enteredEmail, setEnteredEmail] = useState('')

  const emailMatchesGoogle = Boolean(
    googleEmail && enteredEmail.trim().toLowerCase() === googleEmail,
  )

  const hasAtMostTwoWords = (value: string) => value.trim() === '' || value.trim().split(/\s+/).length <= 2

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
        setSchoolsError(options.length ? '' : 'No schools are currently available for registration.')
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

  const availableSchools = schools.filter(
    (school) => accountType === 'teacher' || school.registrationEnabled,
  )

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setNotice('')
    const form = event.currentTarget
    const data = new FormData(form)
    const schoolId = String(data.get('schoolId') ?? '')
    if (accountType !== 'school_admin' && !schoolId) {
      setNotice('Select your school before continuing.')
      return
    }
    if (accountType !== 'student' && !googleCredential) {
      setNotice('Continue with Google before submitting this staff application.')
      return
    }
    if (accountType !== 'student') {
      const enteredEmail = String(data.get('email') ?? '').trim().toLowerCase()
      if (!googleEmail || enteredEmail !== googleEmail) {
        setNotice('The selected Google account must match the email address entered above. Choose the correct Google account or update the email address.')
        return
      }
    }
    if (accountType === 'student' && (password.length < 10 || password.length > 128 || password !== confirmPassword)) {
      setNotice('Use a password of 10–128 characters and make sure both password fields match.')
      return
    }

    const firstName = String(data.get('firstName') ?? '').trim()
    const middleName = String(data.get('middleName') ?? '').trim()
    const lastName = String(data.get('lastName') ?? '').trim()
    if (![firstName, middleName, lastName].every(hasAtMostTwoWords)) {
      setNotice('Enter no more than two words in each name field.')
      return
    }

    const payload: Record<string, string | boolean> = {
      ...(accountType !== 'school_admin' ? { schoolId } : {}),
      firstName,
      middleName,
      lastName,
      ...(accountType === 'student' ? { password, confirmPassword } : {}),
      agreeTerms: true,
      ...(accountType !== 'student' ? { googleCredential } : {}),
    }
    let endpoint = '/api/students'

    if (accountType === 'school_admin') {
      endpoint = '/api/schools'
      payload.schoolName = String(data.get('schoolName') ?? '').trim()
      payload.email = String(data.get('email') ?? '').trim()
      payload.phoneNumber = String(data.get('phoneNumber') ?? '').trim()
    } else if (accountType === 'student') {
      const username = String(data.get('username') ?? '').trim()
      const confirmUsername = String(data.get('confirmUsername') ?? '').trim()
      if (username.toLowerCase() !== confirmUsername.toLowerCase()) {
        setNotice('Usernames do not match.')
        return
      }
      payload.username = username
      payload.confirmUsername = confirmUsername
    } else {
      endpoint = '/api/teachers'
      payload.email = String(data.get('email') ?? '').trim()
      payload.phoneNumber = String(data.get('phoneNumber') ?? '').trim()
    }

    setSubmitting(true)
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(payload),
      })
      const result: unknown = await response.json()
      const message = typeof result === 'object' && result !== null && 'message' in result && typeof result.message === 'string'
        ? result.message
        : response.ok ? 'Account created successfully.' : 'Registration could not be completed.'
      setNotice(message)
      if (response.ok) {
        form.reset()
        setPassword('')
        setConfirmPassword('')
        setGoogleCredential('')
        setGoogleEmail('')
        setEnteredEmail('')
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
          <h1 id="register-brand-heading">Get started with your school's examination portal.</h1>
          <p>Create a student account, apply to teach at your school, or register your school for Kids Tech Global approval.</p>
        </div>
        <p className="student-auth__footnote">Students use a school username. Teachers and school administrators submit applications for approval.</p>
      </section>

      <section className="student-auth__form-panel" aria-labelledby="register-heading">
        <div className="student-auth__form-container">
          <header className="student-auth__form-header">
            <h2 id="register-heading">Create account</h2>
            <p>Choose the type of account you need.</p>
          </header>

          <form className="student-register-form" onSubmit={handleSubmit}>
            <fieldset className="account-type-choice">
              <legend>Account type</legend>
              <label>
                <input type="radio" name="accountType" value="student" checked={accountType === 'student'} onChange={() => { setAccountType('student'); setGoogleCredential(''); setGoogleEmail(''); setNotice('') }} />
                <span>Student</span>
              </label>
              <label>
                <input type="radio" name="accountType" value="teacher" checked={accountType === 'teacher'} onChange={() => { setAccountType('teacher'); setGoogleCredential(''); setGoogleEmail(''); setNotice('') }} />
                <span>Teacher</span>
              </label>
              <label>
                <input type="radio" name="accountType" value="school_admin" checked={accountType === 'school_admin'} onChange={() => { setAccountType('school_admin'); setGoogleCredential(''); setGoogleEmail(''); setNotice('') }} />
                <span>School administrator</span>
              </label>
            </fieldset>

            {accountType === 'school_admin' ? (
              <div className="student-field">
                <label htmlFor="register-school-name">School name</label>
                <input id="register-school-name" name="schoolName" type="text" minLength={2} maxLength={160} placeholder="Enter your school's official name" required />
                <small>Your school and administrator account will be reviewed by Kids Tech Global.</small>
              </div>
            ) : (
              <div className="student-field">
                <label htmlFor="register-school">School</label>
                <select id="register-school" name="schoolId" defaultValue="" required disabled={schoolsLoading || availableSchools.length === 0}>
                  <option value="" disabled>{schoolsLoading ? 'Loading schools…' : 'Select your school'}</option>
                  {availableSchools.map((school) => <option key={school.id} value={school.id}>{school.name}</option>)}
                </select>
                <small role="status">{schoolsError || 'Choose the school where your account belongs.'}</small>
              </div>
            )}

            <div className="student-field">
              <label htmlFor="register-first-name">First name</label>
              <input id="register-first-name" name="firstName" type="text" autoComplete="given-name" minLength={1} maxLength={80} placeholder="Enter your first name" required />
              <small>Enter up to two words.</small>
            </div>
            <div className="student-field">
              <label htmlFor="register-middle-name">Middle name <span>(optional)</span></label>
              <input id="register-middle-name" name="middleName" type="text" autoComplete="additional-name" maxLength={80} placeholder="Enter your middle name" />
              <small>Optional; enter up to two words.</small>
            </div>
            <div className="student-field">
              <label htmlFor="register-last-name">Last name</label>
              <input id="register-last-name" name="lastName" type="text" autoComplete="family-name" minLength={1} maxLength={80} placeholder="Enter your last name" required />
              <small>Enter up to two words.</small>
            </div>

            {accountType === 'student' ? (
              <>
                <div className="student-field">
                  <label htmlFor="register-username">Username</label>
                  <input id="register-username" name="username" type="text" autoComplete="username" autoCapitalize="none" spellCheck={false} minLength={3} maxLength={64} pattern="[A-Za-z0-9._-]+" placeholder="Choose a username" required />
                  <small>Use 3–64 letters, numbers, dots, underscores or hyphens. No email or invitation code is needed.</small>
                </div>
                <div className="student-field">
                  <label htmlFor="register-confirm-username">Confirm username</label>
                  <input id="register-confirm-username" name="confirmUsername" type="text" autoCapitalize="none" spellCheck={false} minLength={3} maxLength={64} pattern="[A-Za-z0-9._-]+" placeholder="Enter your username again" required />
                </div>
              </>
            ) : (
              <>
                <div className="student-field">
                  <label htmlFor="register-email">Email address</label>
                  <input id="register-email" name="email" type="email" autoComplete="email" maxLength={254} value={enteredEmail} onChange={(event) => setEnteredEmail(event.target.value)} placeholder="name@example.com" required />
                </div>
                <div className="student-field">
                  <label htmlFor="register-phone">Phone number</label>
                  <input id="register-phone" name="phoneNumber" type="tel" autoComplete="tel" minLength={7} maxLength={32} placeholder="e.g. +234 800 000 0000" required />
                </div>
              </>
            )}

            {accountType !== 'student' && (
              <section className="google-verification" aria-labelledby="google-verification-heading">
                <div className="google-verification__heading">
                  <span className="google-verification__step">Step 2</span>
                  <div>
                    <h3 id="google-verification-heading">Verify your email address</h3>
                    <p>Choose the Google account that uses the email address you entered above.</p>
                  </div>
                </div>

                <ol className="google-verification__steps" aria-label="Registration steps">
                  <li className="is-complete"><span>1</span><span>Your details</span></li>
                  <li className={emailMatchesGoogle ? 'is-complete' : 'is-current'}><span>2</span><span>Google verification</span></li>
                  <li className={emailMatchesGoogle ? 'is-ready' : ''}><span>3</span><span>Submit application</span></li>
                </ol>

                <div className="google-verification__action">
                  <GoogleSignInButton onCredential={(credential) => {
                    const selectedEmail = getGoogleEmailForDisplay(credential)
                    setGoogleCredential(credential)
                    setGoogleEmail(selectedEmail)
                    setNotice('')
                  }} />
                  {googleEmail ? (
                    <div className={emailMatchesGoogle ? 'google-verification__result is-matched' : 'google-verification__result is-mismatched'} role="status" aria-live="polite">
                      <span className="google-verification__result-icon" aria-hidden="true">{emailMatchesGoogle ? '✓' : '!'}</span>
                      <span>
                        <strong>{googleEmail}</strong>
                        {emailMatchesGoogle
                          ? 'This Google account matches your email address.'
                          : 'This does not match the email address entered above. Change the email or choose another Google account.'}
                      </span>
                    </div>
                  ) : (
                    <p className="google-verification__waiting" role="status">Your selected Google email will appear here after you continue.</p>
                  )}
                </div>

                <p className="google-verification__help">
                  Don’t have a Google account? Select <strong>Continue with Google</strong>, then choose <strong>Create account</strong> in Google’s window. Google will guide you through creating one. Your Google password is entered only on Google.
                </p>
              </section>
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
              <span>I agree to the applicable school account terms and acceptable use policy.</span>
            </label>

            {notice && <p className="student-form-notice" role="alert">{notice}</p>}
            <button className="student-submit" type="submit" disabled={submitting || (accountType !== 'school_admin' && (schoolsLoading || availableSchools.length === 0)) || (accountType !== 'student' && (!googleCredential || !emailMatchesGoogle)) || (accountType === 'student' && (!password || password !== confirmPassword || password.length < 10))}>
              {submitting ? 'Submitting…' : accountType === 'student' ? 'Create account' : 'Submit application'}
            </button>
          </form>

          <aside className="student-info-note">
            {accountType === 'student'
              ? 'Student registration requires a school, your first and last names, a username and password. Middle name is optional. No invitation code or teacher approval is required.'
              : accountType === 'teacher'
                ? 'Teacher applications require your school, name, email address, phone number and a verified Google account using the same email. Your school administrator must approve your application before you can sign in. No separate Kids Tech password is needed.'
                : 'School administrator applications require your school name, name, email address, phone number and a verified Google account using the same email. Kids Tech Global must approve your application before you can sign in. No separate Kids Tech password is needed.'}
          </aside>
          <p className="student-signin">Already have an account? <Link to="/login">Sign in</Link></p>
          <p className="student-back-home"><Link to="/">Back to Kids Tech Global</Link></p>
        </div>
      </section>
    </main>
  )
}

export default AccountRegistrationPage
