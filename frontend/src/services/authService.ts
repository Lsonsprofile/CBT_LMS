export type PrototypeSchool = {
  id: string
  name: string
  registrationEnabled: boolean
}

export type StudentRegistrationInput = {
  schoolId: string
  firstName: string
  middleName: string
  lastName: string
  username: string
  password: string
}

export type StudentLoginInput = {
  schoolId: string
  username: string
  password: string
}

type StoredStudentAccount = {
  id: string
  schoolId: string
  firstName: string
  middleName: string | null
  lastName: string
  username: string
  passwordSalt: string
  passwordHash: string
  role: 'student'
  status: 'active'
  createdAt: string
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

const ACCOUNTS_STORAGE_KEY = 'kidstech.prototype.students'
const SESSION_STORAGE_KEY = 'kidstech.prototype.session'
const PASSWORD_ITERATIONS = 210_000

const loadPrototypeSchools = async (): Promise<PrototypeSchool[]> => {
  const response = await fetch('/data/schools.json', { headers: { Accept: 'application/json' } })
  if (!response.ok) throw new Error('Sample school data could not be loaded.')
  const data: unknown = await response.json()
  if (!Array.isArray(data)) throw new Error('Sample school data has an invalid format.')
  return data.filter(
    (school): school is PrototypeSchool =>
      typeof school === 'object' && school !== null
      && 'id' in school && typeof school.id === 'string'
      && 'name' in school && typeof school.name === 'string'
      && 'registrationEnabled' in school && typeof school.registrationEnabled === 'boolean',
  )
}

export const getPrototypeSchools = async (): Promise<PrototypeSchool[]> =>
  (await loadPrototypeSchools()).filter((school) => school.registrationEnabled)

const readAccounts = (): StoredStudentAccount[] => {
  const stored = localStorage.getItem(ACCOUNTS_STORAGE_KEY)
  if (!stored) return []

  const parsed: unknown = JSON.parse(stored)
  if (!Array.isArray(parsed)) throw new Error('Stored sample accounts have an invalid format.')
  return parsed as StoredStudentAccount[]
}

const toHex = (bytes: Uint8Array): string =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')

const fromHex = (value: string): Uint8Array<ArrayBuffer> => {
  const bytes = new Uint8Array(value.length / 2)
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(value.slice(index * 2, index * 2 + 2), 16)
  }
  return bytes
}

const hashPassword = async (password: string, salt: Uint8Array<ArrayBuffer>): Promise<string> => {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveBits'],
  )
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations: PASSWORD_ITERATIONS, hash: 'SHA-256' },
    key,
    256,
  )
  return toHex(new Uint8Array(bits))
}

export const registerStudent = async (
  input: StudentRegistrationInput,
): Promise<{ ok: boolean; message: string }> => {
  const schools = await loadPrototypeSchools()
  const school = schools.find(
    (item) => item.id === input.schoolId && item.registrationEnabled,
  )
  if (!school) return { ok: false, message: 'Select an available school.' }

  const accounts = readAccounts()
  const normalizedUsername = input.username.trim().toLowerCase()
  const usernameExists = accounts.some(
    (account) => account.schoolId === input.schoolId
      && account.username.toLowerCase() === normalizedUsername,
  )
  if (usernameExists) {
    return { ok: false, message: 'That username is already registered at this school.' }
  }

  const salt = crypto.getRandomValues(new Uint8Array(16))
  const account: StoredStudentAccount = {
    id: crypto.randomUUID(),
    schoolId: input.schoolId,
    firstName: input.firstName.trim(),
    middleName: input.middleName.trim() || null,
    lastName: input.lastName.trim(),
    username: normalizedUsername,
    passwordSalt: toHex(salt),
    passwordHash: await hashPassword(input.password, salt),
    role: 'student',
    status: 'active',
    createdAt: new Date().toISOString(),
  }

  accounts.push(account)
  localStorage.setItem(ACCOUNTS_STORAGE_KEY, JSON.stringify(accounts))
  return { ok: true, message: 'Student account created. You can now sign in.' }
}

export const loginStudent = async (
  input: StudentLoginInput,
): Promise<{ ok: boolean; message: string; session?: PrototypeStudentSession }> => {
  const schools = await loadPrototypeSchools()
  const school = schools.find((item) => item.id === input.schoolId)
  if (!school) return { ok: false, message: 'Invalid school or sign-in details.' }

  const account = readAccounts().find(
    (item) => item.schoolId === input.schoolId
      && item.username.toLowerCase() === input.username.trim().toLowerCase()
      && item.role === 'student',
  )

  if (!account || account.status !== 'active') {
    return { ok: false, message: 'Invalid school or sign-in details.' }
  }

  const candidateHash = await hashPassword(input.password, fromHex(account.passwordSalt))
  if (candidateHash !== account.passwordHash) {
    return { ok: false, message: 'Invalid school or sign-in details.' }
  }

  const session: PrototypeStudentSession = {
    token: crypto.randomUUID(),
    user: {
      id: account.id,
      schoolId: account.schoolId,
      firstName: account.firstName,
      middleName: account.middleName,
      lastName: account.lastName,
      username: account.username,
      role: 'student',
    },
    expiresAt: new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString(),
  }

  sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session))
  return { ok: true, message: 'Signed in successfully.', session }
}
