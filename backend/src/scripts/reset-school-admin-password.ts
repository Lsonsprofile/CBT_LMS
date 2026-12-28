
import 'dotenv/config'
import bcrypt from 'bcrypt'
import { stdin, stdout } from 'node:process'
import { platformPool, withSchoolMembershipTransaction } from '../config/database.js'

const email = process.argv[2]?.trim().toLowerCase()
const schoolId = process.argv[3]?.trim()

if (!platformPool) {
  throw new Error('PLATFORM_DATABASE_URL is required.')
}

if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
  throw new Error('A valid administrator email is required.')
}

if (
  !schoolId ||
  !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(schoolId)
) {
  throw new Error('A valid school ID is required.')
}

async function readHiddenPassword(label: string): Promise<string> {
  if (!stdin.isTTY || !stdin.setRawMode) {
    throw new Error(
      'Run this command in an interactive terminal so the password can be entered without being displayed.',
    )
  }

  stdout.write(label)
  stdin.setRawMode(true)
  stdin.resume()
  stdin.setEncoding('utf8')

  return await new Promise((resolve, reject) => {
    let password = ''

    const cleanup = () => {
      stdin.setRawMode(false)
      stdin.pause()
      stdin.removeListener('data', onData)
      stdout.write('\n')
    }

    const onData = (chunk: string) => {
      for (const character of chunk) {
        if (character === '\u0003') {
          cleanup()
          reject(new Error('Password entry cancelled.'))
          return
        }

        if (character === '\r' || character === '\n') {
          cleanup()
          resolve(password)
          return
        }

        if (character === '\u007f' || character === '\b') {
          password = password.slice(0, -1)
        } else {
          password += character
        }
      }
    }

    stdin.on('data', onData)
  })
}

try {
  // Step 1: Verify the school through the platform connection.
  // The schools table currently has RLS disabled.
  const schoolResult = await platformPool.query(
    `SELECT id, name, approval_status
     FROM public.schools
     WHERE id = $1::uuid`,
    [schoolId],
  )

  if (schoolResult.rows.length !== 1) {
    throw new Error('No school was found for the supplied school ID.')
  }

  const school = schoolResult.rows[0]

  if (school.approval_status !== 'active') {
    throw new Error('The school is not active. No account was changed.')
  }

  // Step 2: Resolve the account through the restricted login lookup, then
  // read its profile under its own verified school membership.
  const lookup = await platformPool.query<{ user_id: string; school_id: string; account_role: string }>(
    `SELECT user_id, school_id, account_role
     FROM find_staff_login_account($1, 'school_admin')
     WHERE school_id = $2::uuid`,
    [email, schoolId],
  )

  if (lookup.rows.length !== 1) {
    throw new Error(
      lookup.rows.length === 0
        ? 'No school administrator account was found for that email and school.'
        : 'More than one school administrator account uses that email in this school. No account was changed.',
    )
  }

  const account = await withSchoolMembershipTransaction(
    lookup.rows[0].user_id,
    schoolId,
    async (client) => {
      const result = await client.query(
        `SELECT id, school_id, email, role, status
         FROM public.users
         WHERE id = $1 AND school_id = $2::uuid AND role = 'school_admin'
         LIMIT 1`,
        [lookup.rows[0].user_id, schoolId],
      )
      return result.rows[0] ?? null
    },
  )

  if (!account) {
    throw new Error('The administrator account could not be verified in its active school membership.')
  }

  if (account.status !== 'active') {
    throw new Error('The administrator account is not active. No account was changed.')
  }

  // Step 3: Collect and validate the new password.
  const password = await readHiddenPassword(
    'New password (12-128 characters): ',
  )

  const confirmation = await readHiddenPassword(
    'Confirm new password: ',
  )

  if (password.length < 12 || password.length > 128) {
    throw new Error('Password must contain between 12 and 128 characters.')
  }

  if (password !== confirmation) {
    throw new Error('The passwords do not match. No account was changed.')
  }

  // Step 4: Hash the password.
  const passwordHash = await bcrypt.hash(
    password,
    Number(process.env.BCRYPT_ROUNDS ?? 12),
  )

  // Step 5: Update the password and revoke sessions atomically.
  await withSchoolMembershipTransaction(account.id, schoolId, async (client) => {
    const updated = await client.query(
      `UPDATE public.users
       SET password_hash = $1,
           password_changed_at = NOW(),
           updated_at = NOW()
       WHERE id = $2
         AND school_id = $3::uuid
         AND LOWER(email) = $4
         AND role = 'school_admin'
         AND status = 'active'
       RETURNING id`,
      [passwordHash, account.id, schoolId, email],
    )

    if (updated.rowCount !== 1) {
      throw new Error(
        'The account changed during the reset. No password update was committed.',
      )
    }

    await client.query(
      `UPDATE public.auth_sessions
       SET revoked_at = NOW()
       WHERE user_id = $1 AND revoked_at IS NULL`,
      [account.id],
    )
    await client.query(
      `UPDATE public.school_user_sessions
       SET revoked_at = NOW()
       WHERE school_id = $1::uuid
         AND user_id = $2
         AND revoked_at IS NULL`,
      [schoolId, account.id],
    )
  })

  console.log('School administrator password reset successfully.')
  console.log(`Account: ${account.email}`)
  console.log(`School: ${school.name}`)
  console.log('Existing sessions for this account have been revoked.')
} finally {
  await platformPool.end()
}
