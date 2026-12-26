export type PrototypeSchool = {
  id: string
  name: string
  registrationEnabled: boolean
}

export type StudentRegistrationInput = {
  schoolCode: string
  firstName: string
  middleName: string
  lastName: string
  gender: string
  dateOfBirth: string
  address: string
  city: string
  state: string
  zipCode: string
  mobileNumber: string
  alternateMobileNumber: string
  username: string
  confirmUsername: string
  password: string
  confirmPassword: string
  agreeTerms: boolean
}

export type StudentLoginInput = {
  schoolId: string
  username: string
  password: string
}

export type PrototypeStudentSession = {
  token: string
  user: {
    id: string
    schoolId: string
    firstName: string
    middleName: string | null
    lastName: string
    username: string
    role: 'student'
  }
  expiresAt: string
}

const SESSION_STORAGE_KEY = 'kidstech.prototype.session'

const readValidationMessage = (data: unknown): string | undefined => {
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

const readMessage = (data: unknown, fallback: string): string => {
  if (typeof data === 'object' && data !== null && 'message' in data
    && typeof data.message === 'string') return data.message
  return fallback
}

export const getPrototypeSchools = async (): Promise<PrototypeSchool[]> => {
  const response = await fetch('/api/prototype/schools', {
    headers: { Accept: 'application/json' },
  })
  const data: unknown = await response.json()
  if (!response.ok) throw new Error(readMessage(data, 'Sample school data could not be loaded.'))
  if (typeof data !== 'object' || data === null || !('schools' in data) || !Array.isArray(data.schools)) {
    throw new Error('Sample school data has an invalid format.')
  }
  return data.schools.filter(
    (school): school is PrototypeSchool =>
      typeof school === 'object' && school !== null
      && 'id' in school && typeof school.id === 'string'
      && 'name' in school && typeof school.name === 'string'
      && 'registrationEnabled' in school && typeof school.registrationEnabled === 'boolean',
  )
}

export const verifySchoolCode = async (
  schoolCode: string,
): Promise<{ ok: boolean; message: string; schoolName?: string }> => {
  const response = await fetch('/api/prototype/schools/verify-code', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ schoolCode }),
  })
  const data: unknown = await response.json()
  if (!response.ok || typeof data !== 'object' || data === null) {
    return { ok: false, message: readMessage(data, 'Enter a valid six-digit school code.') }
  }
  const schoolName = 'school' in data && typeof data.school === 'object' && data.school !== null
    && 'name' in data.school && typeof data.school.name === 'string' ? data.school.name : undefined
  return { ok: Boolean(schoolName), message: readMessage(data, 'School code verified.'), schoolName }
}

export const registerStudent = async (
  input: StudentRegistrationInput,
): Promise<{ ok: boolean; message: string }> => {
  const response = await fetch('/api/prototype/students/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(input),
  })
  const data: unknown = await response.json()
  return {
    ok: response.ok,
    message: response.ok
      ? readMessage(data, 'Student account created. You can now sign in.')
      : readValidationMessage(data) ?? readMessage(data, 'Student registration could not be completed.'),
  }
}

export const loginStudent = async (
  input: StudentLoginInput,
): Promise<{ ok: boolean; message: string; session?: PrototypeStudentSession }> => {
  const response = await fetch('/api/prototype/students/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(input),
  })
  const data: unknown = await response.json()
  if (!response.ok || typeof data !== 'object' || data === null || !('session' in data)) {
    return { ok: false, message: readMessage(data, 'Invalid school or sign-in details.') }
  }

  const session = data.session as PrototypeStudentSession
  if (typeof session.token !== 'string' || typeof session.expiresAt !== 'string'
    || typeof session.user !== 'object' || session.user === null) {
    return { ok: false, message: 'The sign-in service returned an invalid session.' }
  }

  sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session))
  return {
    ok: true,
    message: readMessage(data, 'Signed in successfully.'),
    session,
  }
}

export const getPrototypeStudentSession = (): PrototypeStudentSession | null => {
  try {
    const raw = sessionStorage.getItem(SESSION_STORAGE_KEY)
    if (!raw) return null
    const session = JSON.parse(raw) as PrototypeStudentSession
    const expiry = typeof session.expiresAt === 'string' ? Date.parse(session.expiresAt) : Number.NaN
    if (typeof session.token !== 'string' || !session.token
      || !session.user || session.user.role !== 'student'
      || typeof session.user.id !== 'string' || !session.user.id
      || typeof session.user.schoolId !== 'string' || !session.user.schoolId
      || !Number.isFinite(expiry) || expiry <= Date.now()) {
      sessionStorage.removeItem(SESSION_STORAGE_KEY)
      return null
    }
    return session
  } catch {
    sessionStorage.removeItem(SESSION_STORAGE_KEY)
    return null
  }
}

export const clearPrototypeStudentSession = (): void => {
  sessionStorage.removeItem(SESSION_STORAGE_KEY)
}
