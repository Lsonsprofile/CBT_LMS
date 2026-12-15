import 'dotenv/config'
import { randomBytes, createHmac } from 'node:crypto'
import { pool, withSchoolTransaction } from '../config/database.js'

const schoolId = process.argv[2]
const expiryDays = Number(process.argv[3] ?? 7)
const maxUses = Number(process.argv[4] ?? 1)
const hmacSecret = process.env.INVITATION_HMAC_SECRET

if (!schoolId || !Number.isInteger(expiryDays) || expiryDays < 1 ||
    !Number.isInteger(maxUses) || maxUses < 1) {
  console.error('Usage: npm run create-invite -- <school-uuid> [expiry-days] [max-uses]')
  process.exit(1)
}

if (!hmacSecret || hmacSecret.length < 32) {
  console.error('INVITATION_HMAC_SECRET must contain at least 32 characters.')
  process.exit(1)
}

const code = randomBytes(32).toString('base64url')
const codeHash = createHmac('sha256', hmacSecret).update(code).digest('hex')

try {
  const invitation = await withSchoolTransaction(schoolId, async (client) => {
    const result = await client.query(
      `INSERT INTO student_invitations (school_id, code_hash, expires_at, max_uses)
       VALUES ($1, $2, NOW() + ($3 * INTERVAL '1 day'), $4)
       RETURNING id, school_id, expires_at, max_uses`,
      [schoolId, codeHash, expiryDays, maxUses],
    )
    return result.rows[0]
  })
  console.log(JSON.stringify({ invitation, code }, null, 2))
} finally {
  await pool.end()
}
