import { useEffect, useRef, useState } from 'react'
import type { ClipboardEvent, FormEvent } from 'react'
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom'
import GoogleSignInButton from '../../components/GoogleSignInButton'
import { registerStudent, verifySchoolCode } from '../../services/authService'
import './StudentRegistrationPage.css'
import './AuthPageDesign.css'
import './AccountRegistrationPage.css'

type SchoolOption = { id: string; name: string; registrationEnabled: boolean }
type AccountType = 'student' | 'school_admin'
type SchoolAdminAuthMethod = 'google' | 'kids_tech'

type SchoolAdminDetails = {
  schoolId: string
  firstName: string
  middleName: string
  lastName: string
  phoneNumber: string
  agreeTerms: boolean
}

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

const AccountRegistrationPage = () => {
  const { accountType: routeAccountType } = useParams<{ accountType: string }>()
  const navigate = useNavigate()
  const accountType: AccountType = routeAccountType === 'school-admin' ? 'school_admin' : 'student'
  const isValidAccountType = routeAccountType === 'student' || routeAccountType === 'school-admin'
  const [schools, setSchools] = useState<SchoolOption[]>([])
  const [schoolsLoading, setSchoolsLoading] = useState(true)
  const [schoolsError, setSchoolsError] = useState('')
  const [notice, setNotice] = useState('')

  useEffect(() => {
    if (accountType === 'student') {
      setSchoolsLoading(false)
      return
    }

    setSchoolsLoading(true)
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
  }, [accountType])

  if (!isValidAccountType) return <Navigate to="/register/student" replace />

  return (
    <main className="student-auth student-auth--register">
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
          <h1 id="register-brand-heading">Register. Prepare. Take your CBT.</h1>
          <p>From creating an account to completing your examinations, everything you need for a seamless CBT experience is brought together in one platform.</p>
        </div>
        <p className="student-auth__footnote">School Admin applications are reviewed by Kids Tech Global. Registration does not create a school.</p>
      </section>

      <section className="student-auth__form-panel" aria-labelledby="register-heading">
        <div className="student-auth__form-container">
          <header className="student-auth__form-header">
            <h2 id="register-heading">{accountType === 'student' ? 'Create your account' : 'School Admin application'}</h2>
            <p>{accountType === 'student' ? 'Complete each page to create your student account.' : 'Add your school and contact details first. Account setup comes in step 2.'}</p>
          </header>

          <fieldset className="account-type-choice registration-account-switch">
            <legend>Register as</legend>
            <label>
              <input type="radio" name="accountType" value="student" checked={accountType === 'student'} onChange={() => { setNotice(''); navigate('/register/student') }} />
              <span>Student</span>
            </label>
            <label>
              <input type="radio" name="accountType" value="school_admin" checked={accountType === 'school_admin'} onChange={() => { setNotice(''); navigate('/register/school-admin') }} />
              <span>School Administrator</span>
            </label>
          </fieldset>

          {accountType === 'student' ? (
            <StudentRegistrationForm />
          ) : (
            <SchoolAdminRegistrationFlow
              schools={schools}
              schoolsLoading={schoolsLoading}
              schoolsError={schoolsError}
              notice={notice}
              setNotice={setNotice}
            />
          )}

          <p className="student-signin">Already have an account? <Link to="/login">Sign in</Link></p>
          <p className="student-back-home"><Link to="/">Back to home page</Link></p>
        </div>
      </section>

      <footer className="student-auth__footer">
        <p>© 2026 Kids Tech Global. All rights reserved.</p>
      </footer>
    </main>
  )
}

const StudentRegistrationForm = () => {
  const [step, setStep] = useState<1 | 2 | 3 | 4 | 5 | 6>(1)
  const [details, setDetails] = useState({
    schoolCode: '',
    className: '',
    firstName: '',
    middleName: '',
    lastName: '',
    gender: '',
    dateOfBirth: '',
    address: '',
    city: '',
    state: '',
    zipCode: '',
    mobileNumber: '',
    alternateMobileNumber: '',
    phone: '',
    email: '',
    username: '',
    confirmUsername: '',
    password: '',
    confirmPassword: '',
    agreeTerms: false,
  })
  const [showPassword, setShowPassword] = useState(false)
  const [notice, setNotice] = useState('')
  const [verifiedSchoolName, setVerifiedSchoolName] = useState('')
  const [verifyingSchool, setVerifyingSchool] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const formRef = useRef<HTMLFormElement>(null)
  const schoolCodeInputs = useRef<Array<HTMLInputElement | null>>([])

  const updateDetail = (field: keyof typeof details, value: string | boolean) => {
    setDetails((current) => ({ ...current, [field]: value }))
    setNotice('')
  }

  const goNext = async () => {
    setNotice('')
    if (!formRef.current?.reportValidity()) return
    if (step === 1) {
      setVerifyingSchool(true)
      try {
        const result = await verifySchoolCode(details.schoolCode)
        if (!result.ok || !result.schoolName) {
          setVerifiedSchoolName('')
          setNotice(result.message)
          return
        }
        setVerifiedSchoolName(result.schoolName)
      } catch {
        setNotice('The school code could not be verified. Please try again.')
        return
      } finally {
        setVerifyingSchool(false)
      }
    }
    if (step === 5 && details.username.trim().toLowerCase() !== details.confirmUsername.trim().toLowerCase()) {
      setNotice('Usernames do not match.')
      return
    }
    if (step < 6) setStep((current) => (current + 1) as 1 | 2 | 3 | 4 | 5 | 6)
  }

  const updateSchoolCodeDigit = (index: number, rawValue: string) => {
    const digit = rawValue.replace(/\D/g, '').slice(-1)
    const nextCode = details.schoolCode.split('')
    nextCode[index] = digit
    updateDetail('schoolCode', nextCode.join('').slice(0, 6))
    setVerifiedSchoolName('')
    if (digit && index < 5) schoolCodeInputs.current[index + 1]?.focus()
  }

  const handleSchoolCodePaste = (event: ClipboardEvent<HTMLInputElement>) => {
    event.preventDefault()
    const pasted = event.clipboardData.getData('text').replace(/\D/g, '').slice(0, 6)
    updateDetail('schoolCode', pasted)
    setVerifiedSchoolName('')
    schoolCodeInputs.current[Math.min(pasted.length, 5)]?.focus()
  }

  const goPrevious = () => {
    setNotice('')
    if (step > 1) setStep((current) => (current - 1) as 1 | 2 | 3 | 4 | 5 | 6)
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setNotice('')
    if (!formRef.current?.reportValidity()) return
    if (details.password.length < 10 || details.password.length > 128 || details.password !== details.confirmPassword) {
      setNotice('Use a password of 10–128 characters and make sure both password fields match.')
      return
    }

    setSubmitting(true)
    try {
      const result = await registerStudent({
        schoolCode: details.schoolCode,
        className: details.className.trim(),
        firstName: details.firstName.trim(),
        middleName: details.middleName.trim(),
        lastName: details.lastName.trim(),
        gender: details.gender,
        dateOfBirth: details.dateOfBirth,
        address: details.address.trim(),
        city: details.city.trim(),
        state: details.state.trim(),
        zipCode: details.zipCode.trim(),
        mobileNumber: details.mobileNumber.trim(),
        alternateMobileNumber: details.alternateMobileNumber.trim(),
        phone: details.phone.trim(),
        email: details.email.trim(),
        username: details.username.trim(),
        password: details.password,
      })
      setNotice(result.message)
      if (result.ok) {
        setDetails({
          schoolCode: '', className: '', firstName: '', middleName: '', lastName: '',
          gender: '', dateOfBirth: '', address: '', city: '', state: '', zipCode: '',
          mobileNumber: '', alternateMobileNumber: '', phone: '', email: '',
          username: '', confirmUsername: '', password: '', confirmPassword: '', agreeTerms: false,
        })
        setVerifiedSchoolName('')
        setStep(1)
      }
    } catch {
      setNotice('The registration service could not save your account. Please check that the backend is running and try again.')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <form ref={formRef} className="student-register-form student-register-form--paged" onSubmit={handleSubmit}>
      {step === 1 && (
        <div className="registration-step-panel registration-step-panel--single">
          <div className="student-field student-school-code-field">
            <label htmlFor="register-school-code-0">School Code</label>
            <div className="school-code-inputs" role="group" aria-label="Enter your six-digit school code">
              {Array.from({ length: 6 }, (_, index) => (
                <input
                  key={index}
                  ref={(element) => { schoolCodeInputs.current[index] = element }}
                  id={`register-school-code-${index}`}
                  type="text"
                  inputMode="numeric"
                  autoComplete={index === 0 ? 'one-time-code' : 'off'}
                  pattern="[0-9]"
                  maxLength={1}
                  value={details.schoolCode[index] ?? ''}
                  onChange={(event) => updateSchoolCodeDigit(index, event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Backspace' && !details.schoolCode[index] && index > 0) schoolCodeInputs.current[index - 1]?.focus()
                    if (event.key === 'ArrowLeft' && index > 0) schoolCodeInputs.current[index - 1]?.focus()
                    if (event.key === 'ArrowRight' && index < 5) schoolCodeInputs.current[index + 1]?.focus()
                  }}
                  onPaste={handleSchoolCodePaste}
                  aria-label={`School code digit ${index + 1}`}
                  required
                />
              ))}
            </div>
            <small>Enter the six-digit code provided by your school administrator.</small>
            {verifiedSchoolName && <small className="school-code-verified" role="status">Verified school: {verifiedSchoolName}</small>}
          </div>
          <div className="student-field">
            <label htmlFor="register-class-name">Class Name</label>
            <input id="register-class-name" value={details.className} onChange={(event) => updateDetail('className', event.target.value)} placeholder="e.g. Class 1" minLength={1} maxLength={80} required />
          </div>
        </div>
      )}

      {step === 2 && (
        <div className="registration-step-panel registration-step-panel--single">
          <div className="student-field">
            <label htmlFor="register-first-name">First Name</label>
            <input id="register-first-name" value={details.firstName} onChange={(event) => updateDetail('firstName', event.target.value)} autoComplete="given-name" minLength={1} maxLength={80} required />
          </div>
          <div className="student-field">
            <label htmlFor="register-middle-name">Middle Name <span>(optional)</span></label>
            <input id="register-middle-name" value={details.middleName} onChange={(event) => updateDetail('middleName', event.target.value)} autoComplete="additional-name" maxLength={80} />
          </div>
          <div className="student-field">
            <label htmlFor="register-last-name">Last Name</label>
            <input id="register-last-name" value={details.lastName} onChange={(event) => updateDetail('lastName', event.target.value)} autoComplete="family-name" minLength={1} maxLength={80} required />
          </div>
          <div className="student-field-row">
            <div className="student-field">
              <label htmlFor="register-gender">Gender</label>
              <select id="register-gender" value={details.gender} onChange={(event) => updateDetail('gender', event.target.value)} required>
                <option value="" disabled>Select gender</option>
                <option value="Male">Male</option>
                <option value="Female">Female</option>
                <option value="Other">Other</option>
                <option value="Prefer not to say">Prefer not to say</option>
              </select>
            </div>
            <div className="student-field">
              <label htmlFor="register-date-of-birth">Date of Birth</label>
              <input id="register-date-of-birth" type="date" value={details.dateOfBirth} onChange={(event) => updateDetail('dateOfBirth', event.target.value)} autoComplete="bday" max={new Date().toISOString().slice(0, 10)} required />
            </div>
          </div>
        </div>
      )}

      {step === 3 && (
        <div className="registration-step-panel registration-step-panel--single">
          <div className="student-field">
            <label htmlFor="register-address">Address</label>
            <input id="register-address" value={details.address} onChange={(event) => updateDetail('address', event.target.value)} autoComplete="street-address" minLength={3} maxLength={200} required />
          </div>
          <div className="student-field-row">
            <div className="student-field">
              <label htmlFor="register-city">City</label>
              <input id="register-city" value={details.city} onChange={(event) => updateDetail('city', event.target.value)} autoComplete="address-level2" minLength={2} maxLength={80} required />
            </div>
            <div className="student-field">
              <label htmlFor="register-state">State <span>(optional)</span></label>
              <input id="register-state" value={details.state} onChange={(event) => updateDetail('state', event.target.value)} autoComplete="address-level1" maxLength={80} />
            </div>
          </div>
          <div className="student-field">
            <label htmlFor="register-zip-code">Zip Code</label>
            <input id="register-zip-code" value={details.zipCode} onChange={(event) => updateDetail('zipCode', event.target.value)} autoComplete="postal-code" minLength={3} maxLength={12} required />
          </div>
        </div>
      )}

      {step === 4 && (
        <div className="registration-step-panel registration-step-panel--single">
          <div className="student-field">
            <label htmlFor="register-mobile-number">Mobile Number</label>
            <input id="register-mobile-number" type="tel" value={details.mobileNumber} onChange={(event) => updateDetail('mobileNumber', event.target.value)} autoComplete="tel" minLength={7} maxLength={32} pattern="\+?[0-9 ()-]{7,32}" required />
          </div>
          <div className="student-field">
            <label htmlFor="register-alternate-mobile-number">Alternate Mobile Number</label>
            <input id="register-alternate-mobile-number" type="tel" value={details.alternateMobileNumber} onChange={(event) => updateDetail('alternateMobileNumber', event.target.value)} minLength={7} maxLength={32} pattern="\+?[0-9 ()-]{7,32}" required />
          </div>
          <div className="student-field">
            <label htmlFor="register-phone">Phone</label>
            <input id="register-phone" type="tel" value={details.phone} onChange={(event) => updateDetail('phone', event.target.value)} minLength={7} maxLength={32} pattern="\+?[0-9 ()-]{7,32}" required />
          </div>
          <div className="student-field">
            <label htmlFor="register-email">Email</label>
            <input id="register-email" type="email" value={details.email} onChange={(event) => updateDetail('email', event.target.value)} autoComplete="email" maxLength={254} required />
          </div>
        </div>
      )}

      {step === 5 && (
        <div className="registration-step-panel registration-step-panel--single">
          <div className="student-field">
            <label htmlFor="register-username">Username</label>
            <input id="register-username" value={details.username} onChange={(event) => updateDetail('username', event.target.value)} autoComplete="username" autoCapitalize="none" spellCheck={false} minLength={3} maxLength={64} pattern="[A-Za-z0-9._-]+" required />
            <small>Use 3–64 letters, numbers, dots, underscores or hyphens.</small>
          </div>
          <div className="student-field">
            <label htmlFor="register-confirm-username">Confirm Username</label>
            <input id="register-confirm-username" value={details.confirmUsername} onChange={(event) => updateDetail('confirmUsername', event.target.value)} autoCapitalize="none" spellCheck={false} minLength={3} maxLength={64} pattern="[A-Za-z0-9._-]+" required />
          </div>
        </div>
      )}

      {step === 6 && (
        <div className="registration-step-panel registration-step-panel--single registration-step-panel--credentials">
          <div className="student-field">
            <label htmlFor="register-password">Password</label>
            <div className="student-password-wrap">
              <input id="register-password" name="password" type={showPassword ? 'text' : 'password'} autoComplete="new-password" minLength={10} maxLength={128} value={details.password} onChange={(event) => updateDetail('password', event.target.value)} placeholder="Create a password" required />
              <button type="button" onClick={() => setShowPassword((visible) => !visible)} aria-label={showPassword ? 'Hide password' : 'Show password'} aria-pressed={showPassword}>{showPassword ? 'Hide' : 'Show'}</button>
            </div>
            <small>Use at least 10 characters.</small>
          </div>
          <div className="student-field">
            <label htmlFor="register-confirm-password">Confirm Password</label>
            <input id="register-confirm-password" type="password" autoComplete="new-password" minLength={10} maxLength={128} value={details.confirmPassword} onChange={(event) => updateDetail('confirmPassword', event.target.value)} required />
          </div>
          <label className="student-terms">
            <input type="checkbox" checked={details.agreeTerms} onChange={(event) => updateDetail('agreeTerms', event.target.checked)} required />
            <span>I agree to the account terms and acceptable use policy.</span>
          </label>
        </div>
      )}

      {notice && <p className="student-form-notice" role="alert">{notice}</p>}
      <div className={'registration-navigation' + (step === 1 ? ' registration-navigation--first' : '')}>
        {step > 1 && (
          <button className="student-submit student-submit--secondary registration-previous" type="button" onClick={goPrevious} disabled={submitting}>
            <span aria-hidden="true">←</span> Previous
          </button>
        )}
        {step < 6 ? (
          <button className="student-submit registration-next" type="button" onClick={goNext} disabled={submitting || verifyingSchool}>
            {verifyingSchool ? 'Verifying…' : <>Next <span aria-hidden="true">→</span></>}
          </button>
        ) : (
          <button className="student-submit registration-create-submit" type="submit" disabled={submitting || !details.agreeTerms}>
            {submitting ? 'Creating account…' : 'Create Account'}
          </button>
        )}
      </div>
    </form>
  )
}

type SchoolAdminRegistrationFlowProps = {
  schools: SchoolOption[]
  schoolsLoading: boolean
  schoolsError: string
  notice: string
  setNotice: (message: string) => void
}

const SchoolAdminRegistrationFlow = ({ schools, schoolsLoading, schoolsError, notice, setNotice }: SchoolAdminRegistrationFlowProps) => {
  const [step, setStep] = useState<1 | 2>(1)
  const [details, setDetails] = useState<SchoolAdminDetails>({
    schoolId: '', firstName: '', middleName: '', lastName: '', phoneNumber: '', agreeTerms: false,
  })
  const [authMethod, setAuthMethod] = useState<SchoolAdminAuthMethod>('google')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [googleCredential, setGoogleCredential] = useState('')
  const [googleEmail, setGoogleEmail] = useState('')
  const [submitting, setSubmitting] = useState(false)

  const validName = (value: string) => value.trim().length > 0 && !/[\s-]/.test(value.trim())
  const validPhone = /^\+?[0-9 ()-]{7,32}$/.test(details.phoneNumber) && (details.phoneNumber.match(/[0-9]/g) ?? []).length >= 7
  const personalDetailsValid = Boolean(details.schoolId) &&
    validName(details.firstName) &&
    (!details.middleName || validName(details.middleName)) &&
    validName(details.lastName) &&
    validPhone

  const updateDetail = <Field extends keyof SchoolAdminDetails,>(field: Field, value: SchoolAdminDetails[Field]) => {
    setDetails((current) => ({ ...current, [field]: value }))
    setNotice('')
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setNotice('')
    if (!personalDetailsValid) {
      setStep(1)
      setNotice('Complete all required personal details before continuing.')
      return
    }
    if (!details.agreeTerms) {
      setNotice('Please accept the account terms and acceptable use policy.')
      return
    }
    if (authMethod === 'google' && !googleCredential) {
      setNotice('Verify your Google account before submitting your School Admin application.')
      return
    }
    if (authMethod === 'kids_tech') {
      if (!/^[A-Za-z0-9._-]{3,64}$/.test(username)) {
        setNotice('Use a username with 3–64 letters, numbers, dots, underscores or hyphens.')
        return
      }
      if (password.length < 10 || password.length > 128 || password !== confirmPassword) {
        setNotice('Use a password of 10–128 characters and make sure both password fields match.')
        return
      }
    }

    setSubmitting(true)
    try {
      const payload: Record<string, string | boolean> = {
        ...details,
        authMethod,
      }
      if (authMethod === 'google') {
        payload.googleCredential = googleCredential
      } else {
        payload.username = username.trim().toLowerCase()
        payload.password = password
        payload.confirmPassword = confirmPassword
      }
      const response = await fetch('/api/school-admins', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(payload),
      })
      const result: unknown = await response.json()
      const message = response.status >= 500
        ? 'We couldn’t submit your application. Please try again later.'
        : typeof result === 'object' && result !== null && 'message' in result && typeof result.message === 'string'
          ? result.message
          : response.ok ? 'Application submitted.' : 'Registration could not be completed.'
      setNotice(message)
      if (response.ok) {
        setDetails({ schoolId: '', firstName: '', middleName: '', lastName: '', phoneNumber: '', agreeTerms: false })
        setUsername('')
        setPassword('')
        setConfirmPassword('')
        setGoogleCredential('')
        setGoogleEmail('')
        setStep(1)
      }
    } catch {
      setNotice('The registration service is unavailable. Please try again later.')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <>
      <form className="student-register-form school-admin-registration-form" onSubmit={handleSubmit}>
        {step === 1 ? (
          <div className="registration-step-panel registration-step-panel--admin-details">
            <div className="student-field">
              <label htmlFor="admin-register-school">School</label>
              <select id="admin-register-school" value={details.schoolId} onChange={(event) => updateDetail('schoolId', event.target.value)} required disabled={schoolsLoading || schools.length === 0}>
                <option value="">{schoolsLoading ? 'Loading schools…' : 'Select your school'}</option>
                {schools.map((school) => <option key={school.id} value={school.id}>{school.name}</option>)}
              </select>
              <small role="status">{schoolsError || 'Choose the active school you are applying to administer.'}</small>
            </div>
            <div className="student-field">
              <label htmlFor="admin-register-first-name">First name</label>
              <input id="admin-register-first-name" value={details.firstName} onChange={(event) => updateDetail('firstName', event.target.value)} autoComplete="given-name" minLength={1} maxLength={80} pattern="[^\s-]+" placeholder="Enter your first name" required />
            </div>
            <div className="student-field">
              <label htmlFor="admin-register-middle-name">Middle name <span>(optional)</span></label>
              <input id="admin-register-middle-name" value={details.middleName} onChange={(event) => updateDetail('middleName', event.target.value)} autoComplete="additional-name" maxLength={80} pattern="[^\s-]+" placeholder="Enter your middle name" />
            </div>
            <div className="student-field">
              <label htmlFor="admin-register-last-name">Last name</label>
              <input id="admin-register-last-name" value={details.lastName} onChange={(event) => updateDetail('lastName', event.target.value)} autoComplete="family-name" minLength={1} maxLength={80} pattern="[^\s-]+" placeholder="Enter your last name" required />
            </div>
            <div className="student-field">
              <label htmlFor="admin-register-phone">Phone number</label>
              <input id="admin-register-phone" value={details.phoneNumber} onChange={(event) => updateDetail('phoneNumber', event.target.value)} type="tel" autoComplete="tel" minLength={7} maxLength={32} pattern="\+?[0-9 ()-]{7,32}" placeholder="e.g. +234 800 000 0000" required />
            </div>
          </div>
        ) : (
          <div className="registration-step-panel registration-step-panel--admin-setup">
            <p className="registration-intro-note registration-admin-intro">Your personal details are saved. Choose how you want to sign in.</p>
            <fieldset className="account-type-choice registration-auth-method">
              <legend>Account creation method</legend>
              <label>
                <input type="radio" name="adminAuthMethod" value="google" checked={authMethod === 'google'} onChange={() => { setAuthMethod('google'); setUsername(''); setPassword(''); setConfirmPassword(''); setNotice('') }} />
                <span>Continue with Google</span>
              </label>
              <label>
                <input type="radio" name="adminAuthMethod" value="kids_tech" checked={authMethod === 'kids_tech'} onChange={() => { setAuthMethod('kids_tech'); setGoogleCredential(''); setGoogleEmail(''); setNotice('') }} />
                <span>Continue with Kids Tech</span>
              </label>
            </fieldset>

            {authMethod === 'google' ? (
              <section className="google-verification" aria-labelledby="admin-google-heading">
                <div className="google-verification__heading">
                  <div>
                    <h3 id="admin-google-heading">Connect your Google account</h3>
                    <p>Use the Google account you want associated with your School Admin application.</p>
                  </div>
                </div>
                <GoogleSignInButton onCredential={(credential) => {
                  setGoogleCredential(credential)
                  setGoogleEmail(getGoogleEmailForDisplay(credential))
                  setNotice('')
                }} />
                {googleEmail ? (
                  <div className="google-verification__result is-matched" role="status" aria-live="polite">
                    <span className="google-verification__result-icon" aria-hidden="true">✓</span>
                    <span><strong>{googleEmail}</strong>{' will be used for your application.'}</span>
                  </div>
                ) : (
                  <p className="google-verification__waiting" role="status">Verify your Google account to continue.</p>
                )}
              </section>
            ) : (
              <div className="registration-admin-credentials">
                <div className="student-field">
                  <label htmlFor="admin-register-username">Username</label>
                  <input id="admin-register-username" type="text" value={username} onChange={(event) => setUsername(event.target.value)} autoComplete="username" autoCapitalize="none" spellCheck={false} minLength={3} maxLength={64} pattern="[A-Za-z0-9._-]+" placeholder="Choose a username" required />
                  <small>Username must be unique across Kids Tech Global.</small>
                </div>
                <div className="student-field">
                  <label htmlFor="admin-register-password">Password</label>
                  <input id="admin-register-password" type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="new-password" minLength={10} maxLength={128} placeholder="Create a password" required />
                  <small>Use at least 10 characters.</small>
                </div>
                <div className="student-field">
                  <label htmlFor="admin-register-confirm-password">Confirm password</label>
                  <input id="admin-register-confirm-password" type="password" value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} autoComplete="new-password" minLength={10} maxLength={128} placeholder="Enter your password again" required />
                </div>
              </div>
            )}

            <label className="student-terms registration-full-width registration-admin-terms">
              <input type="checkbox" checked={details.agreeTerms} onChange={(event) => updateDetail('agreeTerms', event.target.checked)} required />
              <span>I agree to the account terms and acceptable use policy.</span>
            </label>
            {notice && <p className="student-form-notice registration-full-width registration-admin-notice" role="alert">{notice}</p>}
          </div>
        )}
        {step === 1 && notice && <p className="student-form-notice" role="alert">{notice}</p>}
        {step === 1 ? (
          <button className="student-submit registration-next" type="button" disabled={!personalDetailsValid || schoolsLoading || submitting} onClick={() => { setNotice(''); setStep(2) }}>Next <span aria-hidden="true">→</span></button>
        ) : (
          <>
            <button className="student-submit registration-create-submit" type="submit" disabled={submitting || !details.agreeTerms || (authMethod === 'google' ? !googleCredential : !/^[A-Za-z0-9._-]{3,64}$/.test(username) || password.length < 10 || password.length > 128 || password !== confirmPassword)}>
              {submitting ? 'Submitting…' : 'Submit application'}
            </button>
            <div className="registration-login-footer">
              <button className="student-submit student-submit--secondary" type="button" disabled={submitting} onClick={() => { setStep(1); setNotice('') }}>
                <span aria-hidden="true">←</span> Previous
              </button>
            </div>
          </>
        )}
      </form>
    </>
  )
}

export default AccountRegistrationPage
