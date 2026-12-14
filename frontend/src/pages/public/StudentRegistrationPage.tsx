import { FormEvent, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import './StudentRegistrationPage.css'

const StudentRegistrationPage = () => {
  const [showPassword, setShowPassword] = useState(false)
  const [showConfirmPassword, setShowConfirmPassword] = useState(false)
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [notice, setNotice] = useState('')

  const passwordStrength = useMemo(() => {
    if (!password) return 0
    let score = 0
    if (password.length >= 10) score += 1
    if (/[a-z]/.test(password) && /[A-Z]/.test(password)) score += 1
    if (/[0-9]/.test(password) && /[^a-zA-Z0-9]/.test(password)) score += 1
    return score
  }, [password])

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setNotice(
      'The registration service is not connected yet. Your information has not been sent and no account has been created.',
    )
  }

  const strengthLabel = ['Use at least 10 characters', 'Weak', 'Fair', 'Strong']

  return (
    <main className="student-auth">
      <section className="student-auth__brand" aria-labelledby="student-brand-heading">
        <Link className="student-auth__brand-link" to="/" aria-label="Kids Tech Global home">
          <span className="student-auth__brand-mark" aria-hidden="true">K</span>
          <span>Kids Tech Global</span>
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
                <input
                  id="student-school"
                  name="schoolName"
                  type="text"
                  autoComplete="organization"
                  placeholder="Your school"
                  maxLength={160}
                  required
                />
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
