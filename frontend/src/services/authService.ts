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

const SESSION_STORAGE_KEY = 'kidstech.student.session'
const AUTH_TOKEN_KEY = 'kidstech.school.session'
const AUTH_EXPIRY_KEY = `${AUTH_TOKEN_KEY}.expiresAt`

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
  if (!response.ok) throw new Error(readMessage(data, 'Registered school list could not be loaded.'))
  if (typeof data !== 'object' || data === null || !('schools' in data) || !Array.isArray(data.schools)) {
    throw new Error('The registered school list has an invalid response.')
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
): Promise<{ ok: boolean; message: string; schoolName?: string; schoolId?: string }> => {
  const response = await fetch('/api/prototype/schools/verify-code', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ schoolCode }),
  })
  const data: unknown = await response.json()
  if (!response.ok || typeof data !== 'object' || data === null) {
    return { ok: false, message: readMessage(data, 'Enter a valid six-digit school code.') }
  }
  const school = 'school' in data && typeof data.school === 'object' && data.school !== null ? data.school : null
  const schoolName = school && 'name' in school && typeof school.name === 'string' ? school.name : undefined
  const schoolId = school && 'id' in school && typeof school.id === 'string' ? school.id : undefined
  return { ok: Boolean(schoolName && schoolId), message: readMessage(data, 'School code verified.'), schoolName, schoolId }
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
  const response = await fetch('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      schoolId: input.schoolId,
      role: 'student',
      identity: input.username,
      password: input.password,
    }),
  })
  const data: unknown = await response.json()
  if (!response.ok || typeof data !== 'object' || data === null
    || !('token' in data) || typeof data.token !== 'string'
    || !('expiresAt' in data) || typeof data.expiresAt !== 'string'
    || !('user' in data) || typeof data.user !== 'object' || data.user === null) {
    return { ok: false, message: readMessage(data, 'Invalid school or sign-in details.') }
  }

  const apiUser = data.user as Record<string, unknown>
  if (apiUser.role !== 'student' || typeof apiUser.id !== 'string'
    || typeof apiUser.schoolId !== 'string' || typeof apiUser.firstName !== 'string'
    || typeof apiUser.lastName !== 'string' || typeof apiUser.username !== 'string') {
    return { ok: false, message: 'The sign-in service returned an invalid student account.' }
  }

  const session: PrototypeStudentSession = {
    token: data.token,
    expiresAt: data.expiresAt,
    user: {
      id: apiUser.id,
      schoolId: apiUser.schoolId,
      firstName: apiUser.firstName,
      middleName: typeof apiUser.middleName === 'string' ? apiUser.middleName : null,
      lastName: apiUser.lastName,
      username: apiUser.username,
      role: 'student',
    },
  }
  sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session))
  sessionStorage.setItem(AUTH_TOKEN_KEY, session.token)
  sessionStorage.setItem(AUTH_EXPIRY_KEY, session.expiresAt)
  return {
    ok: true,
    message: readMessage(data, 'Signed in successfully.'),
    session,
  }
}

export type StudentDashboardData = {
  permissions: Record<string, boolean>
  user: {
    id: string
    studentId: string
    firstName: string
    middleName: string | null
    lastName: string
    username: string
    schoolName: string
    role: 'student'
  }
  courses: {
    id: string
    name: string
    description: string
    courseCode: string
    assignedAt: string
  }[]
}

export const getStudentDashboardData = async (token: string): Promise<StudentDashboardData> => {
  const response = await fetch('/api/student/dashboard', {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    cache: 'no-store',
  })
  const data: unknown = await response.json()
  if (!response.ok) throw new Error(readMessage(data, 'Your student dashboard could not be loaded.'))
  if (typeof data !== 'object' || data === null
    || !('user' in data) || typeof data.user !== 'object' || data.user === null
    || !('courses' in data) || !Array.isArray(data.courses)) {
    throw new Error('The student dashboard returned an invalid response.')
  }
  return data as StudentDashboardData
}

export type StudentTimetableEntry = {
  id: string
  dayOfWeek: number
  startTime: string
  endTime: string
  subjectName: string
  teacherName: string
  className: string
  room: string | null
}

export const getStudentTimetable = async (token: string): Promise<StudentTimetableEntry[]> => {
  const response = await fetch('/api/student/timetable', {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    cache: 'no-store',
  })
  const data: unknown = await response.json()
  if (!response.ok) throw new Error(readMessage(data, 'Your timetable could not be loaded.'))
  if (typeof data !== 'object' || data === null || !('entries' in data) || !Array.isArray(data.entries)) {
    throw new Error('The student timetable returned an invalid response.')
  }
  return data.entries as StudentTimetableEntry[]
}

export type TeacherDashboardData = {
  permissions: Record<string, boolean>
  user: {
    id: string
    teacherId: string
    firstName: string
    lastName: string
    email: string
    schoolId: string | null
    isClassTeacher: boolean
    classId: string | null
  }
  school: { id: string; name: string } | null
  assignedSubjects: {
    id: string
    name: string
    courseId: string
    courseName: string
    courseCode: string
  }[]
  class: { id: string; name: string } | null
  students: {
    id: string
    firstName: string
    lastName: string
    username: string
  }[]
}

export const getTeacherDashboardData = async (token: string): Promise<TeacherDashboardData> => {
  const response = await fetch('/api/teacher/dashboard', {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    cache: 'no-store',
  })
  const data: unknown = await response.json()
  if (!response.ok) throw new Error(readMessage(data, 'Your teacher dashboard could not be loaded.'))
  if (typeof data !== 'object' || data === null
    || !('user' in data) || typeof data.user !== 'object' || data.user === null
    || !('assignedSubjects' in data) || !Array.isArray(data.assignedSubjects)
    || !('students' in data) || !Array.isArray(data.students)) {
    throw new Error('The teacher dashboard returned an invalid response.')
  }
  return data as TeacherDashboardData
}

export const getPrototypeStudentSession = (): PrototypeStudentSession | null => {
  try {
    const raw = sessionStorage.getItem(SESSION_STORAGE_KEY)
    if (!raw) return null
    const session = JSON.parse(raw) as PrototypeStudentSession
    const expiry = typeof session.expiresAt === 'string' ? Date.parse(session.expiresAt) : Number.NaN
    if (typeof session.token !== 'string' || !session.token
      || sessionStorage.getItem(AUTH_TOKEN_KEY) !== session.token
      || !session.user || session.user.role !== 'student'
      || typeof session.user.id !== 'string' || !session.user.id
      || typeof session.user.schoolId !== 'string' || !session.user.schoolId
      || !Number.isFinite(expiry) || expiry <= Date.now()) {
      clearPrototypeStudentSession()
      return null
    }
    return session
  } catch {
    clearPrototypeStudentSession()
    return null
  }
}

export const clearPrototypeStudentSession = (): void => {
  sessionStorage.removeItem(SESSION_STORAGE_KEY)
  sessionStorage.removeItem(AUTH_TOKEN_KEY)
  sessionStorage.removeItem(AUTH_EXPIRY_KEY)
}

export const logoutStudent = async (): Promise<void> => {
  const token = sessionStorage.getItem(AUTH_TOKEN_KEY)
  try {
    if (token) {
      await fetch('/api/auth/logout', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      })
    }
  } catch {
    // Clear the local session even if the logout request cannot reach the server.
  } finally {
    clearPrototypeStudentSession()
  }
}
