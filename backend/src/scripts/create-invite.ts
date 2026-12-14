import 'dotenv/config'
import { randomBytes, createHash } from 'node:crypto'
import { pool } from '../config/database.js'

const schoolId = process.argv[2]
const expiryDays = Number(process.argv[3] ?? 7)
const maxUses = Number(process.argv[4] ?? 1)

if (!schoolId || !Number.isInteger(expiryDays) || expiryDays < 1 ||
    !Number.isInteger(maxUses) || maxUses < 1) {
  console.error('Usage: npm run create-invite -- <school-id> [expiry-days] [max-uses]')
  process.exit(1)
}

const code = randomBytes(18).toString('base64url')
const codeHash = createHash('sha256').update(code).digest('hex')

try {
  const result = await pool.query(
    `INSERT INTO student_invitations (school_id, code_hash, expires_at, max_uses)
     VALUES ($1, $2, NOW() + ($3 * INTERVAL '1 day'), $4)
     RETURNING id, expires_at, max_uses`,
    [schoolId, codeHash, expiryDays, maxUses],
  )
  console.log(JSON.stringify({ invitation: result.rows[0], code }, null, 2))
} finally {
  await pool.end()
}