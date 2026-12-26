import 'dotenv/config'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { pool, withSchoolTransaction } from '../config/database.js'

type LegacyStudent = {
  id: string
  schoolId: string
  firstName: string
  middleName: string | null
  lastName: string
  username: string
  passwordHash: string
  gender?: string
  dateOfBirth?: string
  address?: string
  city?: string
  state?: string
  zipCode?: string
  mobileNumber?: string
  alternateMobileNumber?: string
  status?: string
}

const studentsFile = fileURLToPath(new URL('../../data/students.json', import.meta.url))

const isLegacyStudent = (value: unknown): value is LegacyStudent => {
  if (typeof value !== 'object' || value === null) return false
  const item = value as Record<string, unknown>
  return typeof item.id === 'string'
    && typeof item.schoolId === 'string'
    && typeof item.firstName === 'string'
    && (typeof item.middleName === 'string' || item.middleName === null)
    && typeof item.lastName === 'string'
    && typeof item.username === 'string'
    && typeof item.passwordHash === 'string'
    && (item.gender === undefined || typeof item.gender === 'string')
    && (item.dateOfBirth === undefined || typeof item.dateOfBirth === 'string')
    && (item.address === undefined || typeof item.address === 'string')
    && (item.city === undefined || typeof item.city === 'string')
    && (item.state === undefined || typeof item.state === 'string')
    && (item.zipCode === undefined || typeof item.zipCode === 'string')
    && (item.mobileNumber === undefined || typeof item.mobileNumber === 'string')
    && (item.alternateMobileNumber === undefined || typeof item.alternateMobileNumber === 'string')
}

async function importStudents() {
  const raw = await readFile(studentsFile, 'utf8')
  const parsed: unknown = JSON.parse(raw)
  if (!Array.isArray(parsed) || !parsed.every(isLegacyStudent)) {
    throw new Error('students.json must contain an array of valid legacy student accounts.')
  }

  let imported = 0
  let skipped = 0

  for (const student of parsed) {
    if (student.status && student.status !== 'active') {
      skipped += 1
      continue
    }

    const result = await withSchoolTransaction(student.schoolId, async (client) => {
      const school = await client.query(
        "SELECT id FROM schools WHERE id = $1 AND status = 'active'",
        [student.schoolId],
      )
      if (school.rowCount !== 1) {
        throw new Error(`Legacy student ${student.id} references a school that does not exist or is inactive.`)
      }

      const existing = await client.query(
        `SELECT id FROM users
         WHERE school_id = $1 AND role = 'student'
           AND (id = $2 OR username = LOWER($3))
         LIMIT 1`,
        [student.schoolId, student.id, student.username],
      )
      if (existing.rowCount) return false

      await client.query(
        `INSERT INTO users
          (id, school_id, first_name, middle_name, last_name, username,
           password_hash, profile_data, role, status, password_changed_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, 'student', 'active', NOW())`,
        [
          student.id,
          student.schoolId,
          student.firstName,
          student.middleName,
          student.lastName,
          student.username.toLowerCase(),
          student.passwordHash,
          JSON.stringify({
            gender: student.gender ?? null,
            dateOfBirth: student.dateOfBirth ?? null,
            address: student.address ?? '',
            city: student.city ?? '',
            state: student.state ?? '',
            zipCode: student.zipCode ?? '',
            mobileNumber: student.mobileNumber ?? '',
            alternateMobileNumber: student.alternateMobileNumber ?? '',
          }),
        ],
      )
      return true
    })

    if (result) imported += 1
    else skipped += 1
  }

  console.log(`Legacy student import complete. Imported: ${imported}; skipped existing/inactive: ${skipped}.`)
}

try {
  await importStudents()
} catch (error) {
  console.error('Legacy student import failed:', error instanceof Error ? error.message : error)
  process.exitCode = 1
} finally {
  await pool.end()
}
