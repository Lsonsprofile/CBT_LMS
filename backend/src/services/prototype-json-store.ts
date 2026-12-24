import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

export type PrototypeSchool = {
  id: string
  name: string
  schoolCode: string
  registrationEnabled: boolean
}

export type PrototypeStudent = {
  id: string
  schoolId: string
  firstName: string
  middleName: string | null
  lastName: string
  className: string
  gender: 'Male' | 'Female' | 'Other' | 'Prefer not to say'
  dateOfBirth: string
  address: string
  city: string
  state: string
  zipCode: string
  mobileNumber: string
  alternateMobileNumber: string
  phone: string
  email: string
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

let writeQueue: Promise<void> = Promise.resolve()

const readArray = async <T,>(filePath: string, label: string): Promise<T[]> => {
  const content = await readFile(filePath, 'utf8')
  const parsed: unknown = JSON.parse(content)
  if (!Array.isArray(parsed)) throw new Error(`The ${label} JSON file must contain an array.`)
  return parsed as T[]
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
