import { useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom'
import GoogleSignInButton from '../../components/GoogleSignInButton'
import VerificationCodeInput from '../../components/VerificationCodeInput'
import { registerStudent, verifySchoolCode } from '../../services/authService'
import './StudentRegistrationPage.css'
import './AuthPageDesign.css'
import './AccountRegistrationPage.css'

type AccountType = 'student' | 'school_admin'

type SchoolAdminDetails = {
  schoolName: string
  contactEmail: string
  country: string
  state: string
  city: string
  address: string
  postalCode: string
  website: string
  firstName: string
  middleName: string
  lastName: string
  gender: string
  jobTitle: string
  mobileNumber: string
  alternateMobileNumber: string
  agreeTerms: boolean
}

const formatNameInput = (value: string) => value.toLocaleLowerCase('en').replace(/(^|[\s'’-])([\p{L}])/gu, (_match, separator: string, letter: string) => separator + letter.toLocaleUpperCase('en'))

const getFirstFieldError = (data: unknown): string | undefined => {
  if (typeof data !== 'object' || data === null || !('errors' in data)
    || typeof data.errors !== 'object' || data.errors === null) return undefined

  for (const [field, messages] of Object.entries(data.errors)) {
    if (Array.isArray(messages) && typeof messages[0] === 'string') {
      const label = field.replace(/([A-Z])/g, ' $1').replace(/^./, (value) => value.toUpperCase())
      return label + ': ' + messages[0]
    }
  }
  return undefined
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
  const [notice, setNotice] = useState('')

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
            <p>{accountType === 'student' ? 'Complete each page to create your student account.' : 'Complete your School Admin application one page at a time.'}</p>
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
            <SchoolAdminRegistrationFlow notice={notice} setNotice={setNotice} />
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
    schoolCode: '',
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

  const updateDetail = (field: keyof typeof details, value: string | boolean) => {
    const normalizedValue = typeof value === 'string' && ['firstName', 'middleName', 'lastName'].includes(field)
      ? formatNameInput(value)
      : value
    setDetails((current) => ({ ...current, [field]: normalizedValue }))
    setNotice('')
  }

  const goNext = async () => {
    setNotice('')
    if (!formRef.current?.reportValidity()) return
    if (step === 5) {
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
    if (step < 6) setStep((current) => (current + 1) as 1 | 2 | 3 | 4 | 5 | 6)
  }

  const goPrevious = () => {
    setNotice('')
    if (step > 1) setStep((current) => (current - 1) as 1 | 2 | 3 | 4 | 5 | 6)
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setNotice('')
    if (!formRef.current?.reportValidity()) return
    if (details.username.trim().toLowerCase() !== details.confirmUsername.trim().toLowerCase()) {
      setNotice('Usernames do not match.')
      return
    }
    if (details.password.length < 10 || details.password.length > 128 || details.password !== details.confirmPassword) {
      setNotice('Use a password of 10–128 characters and make sure both password fields match.')
      return
    }

    setSubmitting(true)
    try {
      const result = await registerStudent({
        firstName: formatNameInput(details.firstName),
        middleName: formatNameInput(details.middleName),
        lastName: formatNameInput(details.lastName),
        gender: details.gender,
        dateOfBirth: details.dateOfBirth,
        address: details.address.trim(),
        city: details.city.trim(),
        state: details.state.trim(),
        zipCode: details.zipCode.trim(),
        mobileNumber: details.mobileNumber.trim(),
        alternateMobileNumber: details.alternateMobileNumber.trim(),
        schoolCode: details.schoolCode,
        username: details.username.trim(),
        confirmUsername: details.confirmUsername.trim(),
        password: details.password,
        confirmPassword: details.confirmPassword,
        agreeTerms: details.agreeTerms,
      })
      setNotice(result.message)
      if (result.ok) {
        setDetails({
          firstName: '', middleName: '', lastName: '',
          gender: '', dateOfBirth: '', address: '', city: '', state: '', zipCode: '',
          mobileNumber: '', alternateMobileNumber: '', schoolCode: '',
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
          <div className="student-field">
            <label htmlFor="register-first-name">First Name</label>
            <input id="register-first-name" value={details.firstName} onChange={(event) => updateDetail('firstName', event.target.value)} autoComplete="given-name" placeholder="Enter your first name" minLength={1} maxLength={80} required />
          </div>
          <div className="student-field">
            <label htmlFor="register-middle-name">Middle Name <span>(optional)</span></label>
            <input id="register-middle-name" value={details.middleName} onChange={(event) => updateDetail('middleName', event.target.value)} autoComplete="additional-name" placeholder="Enter your middle name (if applicable)" maxLength={80} />
          </div>
          <div className="student-field">
            <label htmlFor="register-last-name">Last Name</label>
            <input id="register-last-name" value={details.lastName} onChange={(event) => updateDetail('lastName', event.target.value)} autoComplete="family-name" placeholder="Enter your last name" minLength={1} maxLength={80} required />
          </div>
        </div>
      )}

      {step === 2 && (
        <div className="registration-step-panel registration-step-panel--single">
          <div className="student-field">
            <label htmlFor="register-gender">Gender</label>
            <select id="register-gender" value={details.gender} onChange={(event) => updateDetail('gender', event.target.value)} required>
              <option value="" disabled>Select your gender</option>
              <option value="Male">Male</option>
              <option value="Female">Female</option>
              <option value="Other">Other</option>
            </select>
          </div>
          <div className="student-field">
            <label htmlFor="register-date-of-birth">Date of Birth</label>
            <input id="register-date-of-birth" type="date" value={details.dateOfBirth} onChange={(event) => updateDetail('dateOfBirth', event.target.value)} autoComplete="bday" max={new Date().toISOString().slice(0, 10)} aria-describedby="register-date-help" required />
            <small id="register-date-help">Select your date of birth from the calendar.</small>
          </div>
        </div>
      )}

      {step === 3 && (
        <div className="registration-step-panel registration-step-panel--single">
          <div className="student-field">
            <label htmlFor="register-address">Address <span>(optional)</span></label>
            <input id="register-address" value={details.address} onChange={(event) => updateDetail('address', event.target.value)} autoComplete="street-address" placeholder="House number, street name, area" maxLength={200} />
          </div>
          <div className="student-field">
            <label htmlFor="register-city">City</label>
            <input id="register-city" value={details.city} onChange={(event) => updateDetail('city', event.target.value)} autoComplete="address-level2" placeholder="Enter your city or town" minLength={2} maxLength={80} required />
          </div>
          <div className="student-field">
            <label htmlFor="register-state">State</label>
            <input id="register-state" value={details.state} onChange={(event) => updateDetail('state', event.target.value)} autoComplete="address-level1" placeholder="Enter your state" minLength={2} maxLength={80} required />
          </div>
          <div className="student-field">
            <label htmlFor="register-zip-code">Postal Code</label>
            <input id="register-zip-code" type="text" value={details.zipCode} onChange={(event) => updateDetail('zipCode', event.target.value)} autoComplete="postal-code" placeholder="Enter your postal code" minLength={3} maxLength={10} pattern="[A-Za-z0-9 -]{3,10}" title="Enter 3–10 letters or numbers. Spaces and hyphens are allowed." aria-describedby="register-postal-code-help" required />
            <small id="register-postal-code-help">Enter 3–10 characters. Formats vary by country; Nigerian postal codes contain 6 digits.</small>
          </div>
        </div>
      )}

      {step === 4 && (
        <div className="registration-step-panel registration-step-panel--single">
          <div className="student-field">
            <label htmlFor="register-mobile-number">Mobile Number <span>(optional)</span></label>
            <input id="register-mobile-number" type="tel" value={details.mobileNumber} onChange={(event) => updateDetail('mobileNumber', event.target.value)} autoComplete="tel" placeholder="e.g. 08012345678 or +2348012345678" maxLength={32} pattern="[\s'’\-]?[0-9 ()-]{7,32}" />
          </div>
          <div className="student-field">
            <label htmlFor="register-alternate-mobile-number">Alternate Mobile Number <span>(optional)</span></label>
            <input id="register-alternate-mobile-number" type="tel" value={details.alternateMobileNumber} onChange={(event) => updateDetail('alternateMobileNumber', event.target.value)} maxLength={32} pattern="[\s'’\-]?[0-9 ()-]{7,32}" />
          </div>
        </div>
      )}

      {step === 5 && (
        <div className="registration-step-panel registration-step-panel--single">
          <div className="student-field student-school-code-field">
            <label htmlFor="register-school-code-0">School Code</label>
            <VerificationCodeInput
              idPrefix="register-school-code-0"
              length={6}
              value={details.schoolCode}
              onChange={(value) => {
                updateDetail('schoolCode', value)
                setVerifiedSchoolName('')
              }}
              label="Six-digit school code"
            />
            <small className="registration-help-text">Enter the 6-digit code supplied by your school. Type one digit in each box.</small>
            {verifiedSchoolName && <small className="school-code-verified" role="status">Verified school: {verifiedSchoolName}</small>}
          </div>
        </div>
      )}

      {step === 6 && (
        <div className="registration-step-panel registration-step-panel--single registration-step-panel--credentials">
          <div className="student-field">
            <label htmlFor="register-username">Username</label>
            <input id="register-username" value={details.username} onChange={(event) => updateDetail('username', event.target.value)} autoComplete="username" autoCapitalize="none" spellCheck={false} placeholder="Choose a username" minLength={3} maxLength={64} pattern="[A-Za-z0-9._-]+" required />
            <small>Use 3–64 letters, numbers, dots, underscores or hyphens.</small>
          </div>
          <div className="student-field">
            <label htmlFor="register-confirm-username">Confirm Username</label>
            <input id="register-confirm-username" value={details.confirmUsername} onChange={(event) => updateDetail('confirmUsername', event.target.value)} autoCapitalize="none" spellCheck={false} placeholder="Enter the same username again" minLength={3} maxLength={64} pattern="[A-Za-z0-9._-]+" required />
          </div>
          <div className="student-field">
            <label htmlFor="register-password">Password</label>
            <div className="student-password-wrap">
              <input id="register-password" name="password" type={showPassword ? 'text' : 'password'} autoComplete="new-password" minLength={10} maxLength={128} value={details.password} onChange={(event) => updateDetail('password', event.target.value)} placeholder="Create a password (10 characters or more)" required />
              <button type="button" onClick={() => setShowPassword((visible) => !visible)} aria-label={showPassword ? 'Hide password' : 'Show password'} aria-pressed={showPassword}>{showPassword ? 'Hide' : 'Show'}</button>
            </div>
            <small>Use at least 10 characters.</small>
          </div>
          <div className="student-field">
            <label htmlFor="register-confirm-password">Confirm Password</label>
            <input id="register-confirm-password" type="password" autoComplete="new-password" minLength={10} maxLength={128} placeholder="Re-enter your password" value={details.confirmPassword} onChange={(event) => updateDetail('confirmPassword', event.target.value)} required />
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

const SchoolAdminRegistrationFlow = ({ notice, setNotice }: {
  notice: string
  setNotice: (message: string) => void
}) => {
  const [step, setStep] = useState<1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9>(1)
  const [details, setDetails] = useState<SchoolAdminDetails>({
    schoolName: '', contactEmail: '', country: '', state: '', city: '', address: '',
    postalCode: '', website: '',
    firstName: '', middleName: '', lastName: '', gender: '', jobTitle: '',
    mobileNumber: '', alternateMobileNumber: '', agreeTerms: false,
  })
  const [authMethod, setAuthMethod] = useState<'google' | 'kids_tech' | ''>('')
  const [googleCredential, setGoogleCredential] = useState('')
  const [googleEmail, setGoogleEmail] = useState('')
  const [keystechUsername, setKeystechUsername] = useState('')
  const [keystechPassword, setKeystechPassword] = useState('')
  const [keystechPasswordConfirm, setKeystechPasswordConfirm] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const formRef = useRef<HTMLFormElement>(null)

  const updateDetail = <Field extends keyof SchoolAdminDetails,>(field: Field, value: SchoolAdminDetails[Field]) => {
    setDetails((current) => ({ ...current, [field]: value }))
    setNotice('')
  }

  const goNext = () => {
    setNotice('')
    if (!formRef.current?.reportValidity()) return
    if (step === 8 && !authMethod) {
      setNotice('Choose Google authentication or Keystech authentication to continue.')
      return
    }
    if (step < 9) setStep((current) => (current + 1) as 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9)
  }

  const goPrevious = () => {
    setNotice('')
    if (step > 1) setStep((current) => (current - 1) as 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8)
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setNotice('')
    if (!formRef.current?.reportValidity()) return
    if (!authMethod) {
      setNotice('Choose an authentication method before submitting your application.')
      return
    }
    if (authMethod === 'google' && !googleCredential) {
      setNotice('Complete Google authentication before submitting your application. If you cancelled Google sign-in, go back and choose Keystech authentication.')
      return
    }
    if (authMethod === 'kids_tech') {
      if (!/^[A-Za-z0-9._-]{3,64}$/.test(keystechUsername.trim())) {
        setNotice('Choose a username using 3–64 letters, numbers, dots, underscores or hyphens.')
        return
      }
      if (keystechPassword.length < 10 || keystechPassword.length > 128 || keystechPassword !== keystechPasswordConfirm) {
        setNotice('Use a password of 10–128 characters and make sure both password fields match.')
        return
      }
    }

    setSubmitting(true)
    try {
      const identityPayload = {
        schoolName: details.schoolName,
        contactEmail: details.contactEmail.trim().toLowerCase(),
        country: details.country,
        state: details.state,
        city: details.city,
        address: details.address,
        mobileNumber: details.mobileNumber,
        alternateMobileNumber: details.alternateMobileNumber,
        authMethod,
        ...(authMethod === 'google' ? { googleCredential } : { username: keystechUsername.trim().toLowerCase() }),
      }
      const identityResponse = await fetch('/api/school-admins/check-identity', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(identityPayload),
      })
      const identityResult: unknown = await identityResponse.json()
      if (!identityResponse.ok) {
        const identityMessage = typeof identityResult === 'object' && identityResult !== null && 'message' in identityResult && typeof identityResult.message === 'string'
          ? identityResult.message
          : 'These details could not be verified. Please review them and try again.'
        setNotice(identityMessage)
        return
      }

      const response = await fetch('/api/school-admins', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          ...details,
          contactEmail: details.contactEmail.trim().toLowerCase(),
          authMethod,
          ...(authMethod === 'google' ? { googleCredential } : {
            username: keystechUsername.trim().toLowerCase(),
            password: keystechPassword,
            confirmPassword: keystechPasswordConfirm,
          }),
          termsVersion: '2026-12-26',
          privacyVersion: '2026-12-26',
          acceptableUseVersion: '2026-12-26',
        }),
      })
      const result: unknown = await response.json()
      const message = response.status >= 500
        ? 'We couldn’t submit your application. Please try again later.'
        : !response.ok
          ? getFirstFieldError(result) ?? (typeof result === 'object' && result !== null && 'message' in result && typeof result.message === 'string'
            ? result.message
            : 'Registration could not be completed.')
          : typeof result === 'object' && result !== null && 'message' in result && typeof result.message === 'string'
            ? result.message
            : 'Application submitted.'
      setNotice(message)
      if (response.ok) {
        setDetails({
          schoolName: '', contactEmail: '', country: '', state: '', city: '', address: '',
          postalCode: '', website: '',
          firstName: '', middleName: '', lastName: '', gender: '', jobTitle: '',
          mobileNumber: '', alternateMobileNumber: '', agreeTerms: false,
        })
        setGoogleCredential('')
        setGoogleEmail('')
        setAuthMethod('')
        setKeystechUsername('')
        setKeystechPassword('')
        setKeystechPasswordConfirm('')
        setStep(1)
      }
    } catch {
      setNotice('The registration service is unavailable. Please try again later.')
    } finally {
      setSubmitting(false)
    }
  }

  const stepHeadings = [
    'Administrator Name',
    'Personal Information',
    'Administrator Contact',
    'Alternate Contact & Country',
    'State / Region & City',
    'School Name & Address',
    'School Website',
    'Choose Your Sign-in Method',
    authMethod === 'google' ? 'Google Authentication' : 'Keystech Authentication',
  ]

  return (
    <form ref={formRef} className="student-register-form school-admin-registration-form" onSubmit={handleSubmit}>
      <div className="registration-step-heading">
        <h3>{stepHeadings[step - 1]}</h3>
      </div>

      {step === 1 && (
        <div className="registration-step-panel registration-admin-step-grid">
          <div className="student-field">
            <label htmlFor="admin-first-name">First Name</label>
            <input id="admin-first-name" value={details.firstName} onChange={(event) => updateDetail('firstName', formatNameInput(event.target.value))} onBlur={(event) => updateDetail('firstName', formatNameInput(event.target.value))} autoComplete="given-name" placeholder="Enter your first name" minLength={1} maxLength={80} required />
          </div>
          <div className="student-field">
            <label htmlFor="admin-middle-name">Middle Name <span>(optional)</span></label>
            <input id="admin-middle-name" value={details.middleName} onChange={(event) => updateDetail('middleName', event.target.value)} autoComplete="additional-name" placeholder="Enter your middle name (if applicable)" maxLength={80} />
          </div>
        </div>
      )}

      {step === 2 && (
        <div className="registration-step-panel registration-admin-step-grid">
          <div className="student-field">
            <label htmlFor="admin-last-name">Last Name</label>
            <input id="admin-last-name" value={details.lastName} onChange={(event) => updateDetail('lastName', formatNameInput(event.target.value))} onBlur={(event) => updateDetail('lastName', formatNameInput(event.target.value))} autoComplete="family-name" placeholder="Enter your last name" minLength={1} maxLength={80} required />
          </div>
          <fieldset className="student-field admin-gender-field" aria-required="true">
            <legend>Gender</legend>
            <div className="admin-gender-options" role="radiogroup" aria-label="Gender">
              {['Male', 'Female', 'Others'].map((gender) => (
                <label key={gender} className="admin-gender-option">
                  <input
                    type="radio"
                    name="admin-gender"
                    value={gender === 'Others' ? 'Other' : gender}
                    checked={details.gender === (gender === 'Others' ? 'Other' : gender)}
                    onChange={(event) => updateDetail('gender', event.target.value)}
                    required
                  />
                  <span>{gender}</span>
                </label>
              ))}
            </div>
          </fieldset>
        </div>
      )}

      {step === 3 && (
        <div className="registration-step-panel registration-admin-step-grid">
          <div className="student-field">
            <label htmlFor="admin-contact-email">Contact Email</label>
            <input id="admin-contact-email" type="email" value={details.contactEmail} onChange={(event) => updateDetail('contactEmail', event.target.value)} autoComplete="email" placeholder="name@example.com" maxLength={254} required />
            <small>For Google registration, this must match the Google account you select.</small>
          </div>
          <div className="student-field">
            <label htmlFor="admin-job-title">Job Title / Position</label>
            <input id="admin-job-title" value={details.jobTitle} onChange={(event) => updateDetail('jobTitle', event.target.value)} placeholder="e.g. Principal, Head Teacher, Proprietor" minLength={2} maxLength={100} required />
          </div>
          <div className="student-field">
            <label htmlFor="admin-mobile-number">Mobile Number</label>
            <input id="admin-mobile-number" type="tel" value={details.mobileNumber} onChange={(event) => updateDetail('mobileNumber', event.target.value)} autoComplete="tel" placeholder="e.g. +234 800 000 0000" minLength={7} maxLength={32} pattern="[\s'’\-]?[0-9 ()-]{7,32}" required />
          </div>
        </div>
      )}

      {step === 4 && (
        <div className="registration-step-panel registration-admin-step-grid">
          <div className="student-field">
            <label htmlFor="admin-alternate-mobile">Alternate Mobile Number <span>(optional)</span></label>
            <input id="admin-alternate-mobile" type="tel" value={details.alternateMobileNumber} onChange={(event) => updateDetail('alternateMobileNumber', event.target.value)} placeholder="Enter an alternative contact number (if available)" maxLength={32} pattern="[\s'’\-]?[0-9 ()-]{7,32}" />
          </div>
          <div className="student-field">
            <label htmlFor="admin-school-country">Country</label>
            <input id="admin-school-country" value={details.country} onChange={(event) => updateDetail('country', event.target.value)} autoComplete="country-name" placeholder="Enter country" minLength={2} maxLength={80} required />
          </div>
        </div>
      )}

      {step === 5 && (
        <div className="registration-step-panel registration-admin-step-grid">
          <div className="student-field">
            <label htmlFor="admin-school-state">State / Region</label>
            <input id="admin-school-state" value={details.state} onChange={(event) => updateDetail('state', event.target.value)} placeholder="Enter state or region" minLength={2} maxLength={80} required />
          </div>
          <div className="student-field">
            <label htmlFor="admin-school-city">City</label>
            <input id="admin-school-city" value={details.city} onChange={(event) => updateDetail('city', event.target.value)} placeholder="Enter city" minLength={2} maxLength={80} required />
          </div>
        </div>
      )}

      {step === 6 && (
        <div className="registration-step-panel registration-admin-step-grid">
          <div className="student-field">
            <label htmlFor="admin-school-name">School Name</label>
            <input id="admin-school-name" value={details.schoolName} onChange={(event) => updateDetail('schoolName', formatNameInput(event.target.value))} onBlur={(event) => updateDetail('schoolName', formatNameInput(event.target.value))} placeholder="Enter the registered school name" minLength={2} maxLength={160} required />
          </div>
          <div className="student-field">
            <label htmlFor="admin-school-address">School Address <span>(optional)</span></label>
            <input id="admin-school-address" value={details.address} onChange={(event) => updateDetail('address', event.target.value)} placeholder="Street address and area (optional)" maxLength={200} />
          </div>
          <div className="student-field">
            <label htmlFor="admin-school-postal">Postal Code <span>(optional)</span></label>
            <input id="admin-school-postal" value={details.postalCode} onChange={(event) => updateDetail('postalCode', event.target.value)} placeholder="Enter postal code (optional)" maxLength={10} pattern="[A-Za-z0-9 -]{0,10}" />
          </div>
        </div>
      )}

      {step === 7 && (
        <div className="registration-step-panel registration-step-panel--admin-verification">
          <div className="student-field school-website-field">
            <label htmlFor="admin-school-website">School Website <span>(optional)</span></label>
            <input
              id="admin-school-website"
              className="school-website-input"
              type="url"
              inputMode="url"
              autoComplete="url"
              spellCheck={false}
              value={details.website}
              onChange={(event) => updateDetail('website', event.target.value)}
              placeholder="https://www.yourschool.com"
              maxLength={255}
              aria-describedby="admin-school-website-help"
            />
            <small id="admin-school-website-help">Enter the full website address, including https://. Leave blank if your school does not have a website.</small>
          </div>
        </div>
      )}

      {step === 8 && (
        <div className="registration-step-panel registration-step-panel--admin-auth-choice">
          <p className="registration-auth-intro">Choose how you want to sign in to your School Admin account. You must complete the selected authentication before submitting your application.</p>
          <div className="registration-auth-options" role="radiogroup" aria-label="Choose School Admin sign-in method">
            <label className={authMethod === 'google' ? 'registration-auth-option is-selected' : 'registration-auth-option'}>
              <input type="radio" name="school-admin-auth-method" value="google" checked={authMethod === 'google'} onChange={() => {
                setAuthMethod('google')
                setGoogleCredential('')
                setStep(9)
                setGoogleEmail('')
                setNotice('')
              }} required />
              <span><strong>Continue with Google authentication</strong><small>Use your Google account email to sign in later.</small></span>
            </label>
            <label className={authMethod === 'kids_tech' ? 'registration-auth-option is-selected' : 'registration-auth-option'}>
              <input type="radio" name="school-admin-auth-method" value="kids_tech" checked={authMethod === 'kids_tech'} onChange={() => {
                setAuthMethod('kids_tech')
                setGoogleCredential('')
                setStep(9)
                setGoogleEmail('')
                setNotice('')
              }} required />
              <span><strong>Use Keystech authentication</strong><small>Create a Keystech username and password for future sign-in.</small></span>
            </label>
          </div>
          <label className="student-terms registration-full-width registration-admin-terms">
            <input type="checkbox" checked={details.agreeTerms} onChange={(event) => updateDetail('agreeTerms', event.target.checked)} required />
            <span>I confirm that I have read and agree to the <Link to="/legal/terms" target="_blank" rel="noopener noreferrer">Terms &amp; Conditions</Link>, <Link to="/legal/privacy" target="_blank" rel="noopener noreferrer">Privacy Policy</Link> and <Link to="/legal/acceptable-use" target="_blank" rel="noopener noreferrer">Acceptable Use Policy</Link>.</span>
          </label>
        </div>
      )}

      {step === 9 && (
        <div className="registration-step-panel registration-step-panel--admin-auth">
          {authMethod === 'google' ? (
            <section className="google-verification" aria-label="Google account authentication">
              <p className="google-verification__instruction">Continue with the Google account you want to use for School Admin sign-in.</p>
              <GoogleSignInButton onCredential={(credential) => {
                setGoogleCredential(credential)
                const selectedEmail = getGoogleEmailForDisplay(credential)
                setGoogleEmail(selectedEmail)
                setDetails((current) => ({ ...current, contactEmail: selectedEmail }))
                setNotice('')
                void fetch('/api/school-admins/check-identity', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
                  body: JSON.stringify({
                    schoolName: details.schoolName,
                    contactEmail: selectedEmail,
                    country: details.country,
                    state: details.state,
                    city: details.city,
                    address: details.address,
                    mobileNumber: details.mobileNumber,
                    alternateMobileNumber: details.alternateMobileNumber,
                    authMethod: 'google',
                    googleCredential: credential,
                  }),
                }).then(async (response) => {
                  const result: unknown = await response.json()
                  if (!response.ok && typeof result === 'object' && result !== null && 'message' in result && typeof result.message === 'string') {
                    setNotice(result.message)
                  }
                }).catch(() => setNotice('The identity check is unavailable. Please try again before submitting.'))
              }} />
              {googleEmail ? (
                <div className="google-verification__result is-matched" role="status" aria-live="polite">
                  <span className="google-verification__result-icon" aria-hidden="true">✓</span>
                  <span><strong>{googleEmail}</strong> is selected. Registration details will be checked before submission.</span>
                </div>
              ) : (
                <p className="google-verification__waiting" role="status">Google authentication is not yet complete. If you cancel, select Previous to choose Keystech authentication.</p>
              )}
              <button className="student-submit student-submit--secondary registration-auth-cancel" type="button" onClick={() => {
                setGoogleCredential('')
                setGoogleEmail('')
                setAuthMethod('')
                setStep(8)
                setNotice('Google sign-in was cancelled. Choose Keystech authentication or try Google again.')
              }}>
                Google sign-in cancelled? Choose another method
              </button>
            </section>
          ) : authMethod === 'kids_tech' ? (
            <>
              <p className="registration-auth-intro">Create the Keystech credentials you will use whenever you sign in.</p>
              <div className="student-field">
                <label htmlFor="admin-keystech-username">Keystech Username</label>
                <input
                  id="admin-keystech-username"
                  value={keystechUsername}
                  onChange={(event) => setKeystechUsername(event.target.value)}
                  onBlur={() => {
                    const username = keystechUsername.trim().toLowerCase()
                    if (!/^[A-Za-z0-9._-]{3,64}$/.test(username) || !details.contactEmail || !details.schoolName) return
                    void fetch('/api/school-admins/check-identity', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
                      body: JSON.stringify({
                        schoolName: details.schoolName,
                        contactEmail: details.contactEmail.trim().toLowerCase(),
                        country: details.country,
                        state: details.state,
                        city: details.city,
                        address: details.address,
                        mobileNumber: details.mobileNumber,
                        alternateMobileNumber: details.alternateMobileNumber,
                        authMethod: 'kids_tech',
                        username,
                      }),
                    }).then(async (response) => {
                      const result: unknown = await response.json()
                      if (!response.ok && typeof result === 'object' && result !== null && 'message' in result && typeof result.message === 'string') {
                        setNotice(result.message)
                      }
                    }).catch(() => setNotice('The identity check is unavailable. Please try again before submitting.'))
                  }}
                  autoComplete="username"
                  autoCapitalize="none"
                  spellCheck={false}
                  minLength={3}
                  maxLength={64}
                  pattern="[A-Za-z0-9._-]+"
                  placeholder="Choose a username"
                  required
                />
              </div>
              <div className="student-field">
                <label htmlFor="admin-keystech-password">Password</label>
                <input id="admin-keystech-password" type="password" value={keystechPassword} onChange={(event) => setKeystechPassword(event.target.value)} autoComplete="new-password" minLength={10} maxLength={128} placeholder="Create a password (10–128 characters)" required />
              </div>
              <div className="student-field">
                <label htmlFor="admin-keystech-password-confirm">Confirm Password</label>
                <input id="admin-keystech-password-confirm" type="password" value={keystechPasswordConfirm} onChange={(event) => setKeystechPasswordConfirm(event.target.value)} autoComplete="new-password" minLength={10} maxLength={128} placeholder="Re-enter your password" required />
              </div>
            </>
          ) : (
            <p className="student-form-notice" role="alert">Select an authentication method before continuing.</p>
          )}
        </div>
      )}

      {notice && <p className="student-form-notice registration-full-width registration-admin-notice" role="alert">{notice} {/(already registered|already has|already exists|sign in with)/i.test(notice) && <Link to="/login">Go to sign in</Link>}</p>}
      {step < 9 ? (
        <div className={'registration-navigation' + (step === 1 ? ' registration-navigation--first' : '')}>
          {step > 1 && (
            <button className="student-submit registration-previous" type="button" onClick={goPrevious}>
              <span aria-hidden="true">←</span> Previous
            </button>
          )}
          <button className="student-submit registration-next" type="button" onClick={goNext}>Next <span aria-hidden="true">→</span></button>
        </div>
      ) : (
        <div className="registration-navigation">
          <button className="student-submit registration-previous" type="button" disabled={submitting} onClick={goPrevious}>
            <span aria-hidden="true">←</span> Previous
          </button>
          <button className="student-submit registration-create-submit" type="submit" disabled={submitting || !details.agreeTerms || !authMethod || (authMethod === 'google' ? !googleCredential : !keystechUsername.trim() || keystechPassword.length < 10 || keystechPassword !== keystechPasswordConfirm)}>
            {submitting ? 'Submitting…' : 'Submit application'}
          </button>
        </div>
      )}
    </form>
  )
}
export default AccountRegistrationPage
