import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

export type PrototypeSchool = {
  id: string
  name: string
  schoolCode: string
  registrationEnabled: boolean
}


export const SCHOOL_ADMIN_PERMISSION_KEYS = [
  'viewDashboard',
  'viewStudents',
  'registerStudents',
  'editStudents',
  'deleteStudents',
  'resetStudentPasswords',
  'viewTeachers',
  'approveTeachers',
  'rejectTeachers',
  'manageClasses',
  'manageExaminations',
  'viewResults',
  'manageSchoolSettings',
] as const

export type SchoolAdminPermissionKey = typeof SCHOOL_ADMIN_PERMISSION_KEYS[number]
export type PrototypeSchoolAdminPermissions = Record<SchoolAdminPermissionKey, boolean>

export type PrototypeSchoolAdminApplication = {
  id: string
  schoolId: string | null
  schoolName?: string | null
  country: string
  state: string
  city: string
  address: string
  postalCode: string
  schoolPhone: string
  schoolEmail: string
  website: string | null
  firstName: string
  middleName: string
  lastName: string
  gender: 'Male' | 'Female' | 'Other' | 'Prefer not to say'
  jobTitle: string
  mobileNumber: string
  alternateMobileNumber: string
  googleEmail: string
  googleSubject: string
  permissions: PrototypeSchoolAdminPermissions | null
  status: 'pending_approval' | 'approved' | 'rejected'
  rejectionReason: string | null
  submittedAt: string
  reviewedAt: string | null
}

export type PrototypeStudent = {
  id: string
  schoolId: string
  firstName: string
  middleName: string | null
  lastName: string
  gender: 'Male' | 'Female' | 'Other' | 'Prefer not to say'
  dateOfBirth: string
  address: string
  city: string
  state: string
  zipCode: string
  mobileNumber: string
  alternateMobileNumber: string
  username: string
  passwordHash: string
  role: 'student'
  status: 'active'
  createdAt: string
}

const dataDirectory = fileURLToPath(new URL('../../data/', import.meta.url))
const schoolsFile = fileURLToPath(new URL('../../data/schools.json', import.meta.url))
const studentsFile = fileURLToPath(new URL('../../data/students.json', import.meta.url))
const studentsSeedFile = fileURLToPath(new URL('../../data/students.example.json', import.meta.url))
const schoolAdminApplicationsFile = fileURLToPath(new URL('../../data/school-admin-applications.json', import.meta.url))

let writeQueue: Promise<void> = Promise.resolve()

const readArray = async <T,>(filePath: string, label: string): Promise<T[]> => {
  const content = await readFile(filePath, 'utf8')
  const parsed: unknown = JSON.parse(content)
  if (!Array.isArray(parsed)) throw new Error(`The ${label} JSON file must contain an array.`)
  return parsed as T[]
}

const ensureJsonArrayFile = async (filePath: string): Promise<void> => {
  try {
    await readFile(filePath, 'utf8')
  } catch (error) {
    if (typeof error !== 'object' || error === null || !('code' in error) || error.code !== 'ENOENT') throw error
    await mkdir(dataDirectory, { recursive: true })
    await writeFile(filePath, '[]\n', 'utf8')
  }
}

const writeJsonArray = async <T,>(filePath: string, items: T[]): Promise<void> => {
  await mkdir(dataDirectory, { recursive: true })
  const temporaryFile = `${filePath}.${randomUUID()}.tmp`
  await writeFile(temporaryFile, `${JSON.stringify(items, null, 2)}\n`, 'utf8')
  await rename(temporaryFile, filePath)
}

const ensureStudentsFile = async (): Promise<void> => {
  try {
    await readFile(studentsFile, 'utf8')
  } catch (error) {
    if (typeof error !== 'object' || error === null || !('code' in error) || error.code !== 'ENOENT') {
      throw error
    }
    await mkdir(dataDirectory, { recursive: true })
    const seed = await readFile(studentsSeedFile, 'utf8')
    await writeFile(studentsFile, seed, 'utf8')
  }
}

const writeStudents = async (students: PrototypeStudent[]): Promise<void> => {
  await mkdir(dataDirectory, { recursive: true })
  const temporaryFile = `${studentsFile}.${randomUUID()}.tmp`
  await writeFile(temporaryFile, `${JSON.stringify(students, null, 2)}\n`, 'utf8')
  await rename(temporaryFile, studentsFile)
}

const withWriteLock = async <T,>(operation: () => Promise<T>): Promise<T> => {
  const result = writeQueue.then(operation, operation)
  writeQueue = result.then(() => undefined, () => undefined)
  return result
}

export const getPrototypeSchools = async (): Promise<PrototypeSchool[]> =>
  readArray<PrototypeSchool>(schoolsFile, 'schools')

export const createPrototypeStudent = async (
  student: PrototypeStudent,
): Promise<'created' | 'duplicate'> => withWriteLock(async () => {
  await ensureStudentsFile()
  const students = await readArray<PrototypeStudent>(studentsFile, 'students')
  const usernameExists = students.some(
    (item) => item.schoolId === student.schoolId
      && item.username.toLowerCase() === student.username.toLowerCase(),
  )
  if (usernameExists) return 'duplicate'

  students.push(student)
  await writeStudents(students)
  return 'created'
})

export const findPrototypeStudent = async (
  schoolId: string,
  username: string,
): Promise<PrototypeStudent | null> => {
  await writeQueue
  await ensureStudentsFile()
  const students = await readArray<PrototypeStudent>(studentsFile, 'students')
  return students.find(
    (item) => item.schoolId === schoolId
      && item.username.toLowerCase() === username.toLowerCase(),
  ) ?? null
}

export const createSchoolAdminApplication = async (
  application: PrototypeSchoolAdminApplication,
): Promise<'created' | 'duplicate'> => withWriteLock(async () => {
  await ensureJsonArrayFile(schoolAdminApplicationsFile)
  const applications = await readArray<PrototypeSchoolAdminApplication>(
    schoolAdminApplicationsFile,
    'school admin applications',
  )
  const duplicate = applications.some((item) =>
    item.googleSubject === application.googleSubject && item.status !== 'rejected',
  )
  if (duplicate) return 'duplicate'
  applications.push(application)
  await writeJsonArray(schoolAdminApplicationsFile, applications)
  return 'created'
})

export const getSchoolAdminApplications = async (): Promise<PrototypeSchoolAdminApplication[]> => {
  await writeQueue
  await ensureJsonArrayFile(schoolAdminApplicationsFile)
  return readArray<PrototypeSchoolAdminApplication>(schoolAdminApplicationsFile, 'school admin applications')
}

export const reviewSchoolAdminApplication = async (
  applicationId: string,
  action: 'approve' | 'reject',
  rejectionReason: string | null,
  assignment?: { schoolId: string; schoolName: string; permissions: PrototypeSchoolAdminPermissions },
): Promise<'approved' | 'rejected' | 'not_found'> => withWriteLock(async () => {
  await ensureJsonArrayFile(schoolAdminApplicationsFile)
  const applications = await readArray<PrototypeSchoolAdminApplication>(
    schoolAdminApplicationsFile,
    'school admin applications',
  )
  const application = applications.find((item) => item.id === applicationId && item.status === 'pending_approval')
  if (!application) return 'not_found'
  if (action === 'approve' && !assignment) throw new Error('An assigned school and permissions are required for approval.')
  application.status = action === 'approve' ? 'approved' : 'rejected'
  if (action === 'approve' && assignment) {
    application.schoolId = assignment.schoolId
    application.schoolName = assignment.schoolName
    application.permissions = assignment.permissions
  }
  if (action === 'reject') {
    application.schoolId = null
    application.schoolName = null
    application.permissions = null
  }
  application.rejectionReason = action === 'reject' ? rejectionReason : null
  application.reviewedAt = new Date().toISOString()
  await writeJsonArray(schoolAdminApplicationsFile, applications)
  return application.status
})
