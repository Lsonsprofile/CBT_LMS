import 'dotenv/config'
import bcrypt from 'bcrypt'
import { stdin, stdout } from 'node:process'
import { platformPool, pool, withSchoolTransaction } from '../config/database.js'

const email = process.argv[2]?.trim().toLowerCase()

if (!platformPool) {
  throw new Error('PLATFORM_DATABASE_URL is required.')
}
if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
  throw new Error('Usage: npm run reset-school-admin-password -- <admin-email>')
}

async function readHiddenPassword(label: string): Promise<string> {
  if (!stdin.isTTY || !stdin.setRawMode) {
    throw new Error('Run this command in an interactive terminal so the password can be entered without being displayed.')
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
  const password = await readHiddenPassword('New temporary password (12-128 characters): ')
  const confirmation = await readHiddenPassword('Confirm temporary password: ')

  if (password.length < 12 || password.length > 128) {
    throw new Error('Password must contain between 12 and 128 characters.')
  }
  if (password !== confirmation) {
    throw new Error('The passwords do not match. No account was changed.')
  }

  const lookup = await platformPool.query(
    \`SELECT u.id, u.school_id, u.email, u.role, u.status,
            s.name AS school_name, s.approval_status
     FROM users u
     INNER JOIN schools s ON s.id = u.school_id
     WHERE LOWER(u.email) = $1
       AND u.role = 'school_admin'
     LIMIT 2\`,
    [email],
  )

  if (lookup.rows.length !== 1) {
    throw new Error(
      lookup.rows.length === 0
        ? 'No school administrator account was found for that email.'
        : 'More than one school administrator account uses that email. No account was changed.',
    )
  }

  const account = lookup.rows[0]
  if (account.status !== 'active' || account.approval_status !== 'active') {
    throw new Error('The administrator account or school is not active. No account was changed.')
  }

  const passwordHash = await bcrypt.hash(password, Number(process.env.BCRYPT_ROUNDS ?? 12))

  await withSchoolTransaction(account.school_id, async (client) => {
    const updated = await client.query(
      \`UPDATE users
       SET password_hash = $1, password_changed_at = NOW(), updated_at = NOW()
       WHERE id = $2
         AND school_id = $3
         AND LOWER(email) = $4
         AND role = 'school_admin'
         AND status = 'active'
       RETURNING id\`,
      [passwordHash, account.id, account.school_id, email],
    )

    if (updated.rowCount !== 1) {
      throw new Error('The account changed during the reset. No password update was committed.')
    }

    await client.query(
      \`UPDATE school_user_sessions
       SET revoked_at = NOW()
       WHERE school_id = $1 AND user_id = $2 AND revoked_at IS NULL\`,
      [account.school_id, account.id],
    )
  })

  console.log('School administrator password reset successfully.')
  console.log(\`Account: \${account.email}\`)
  console.log(\`School: \${account.school_name}\`)
  console.log('Existing sessions for this account have been revoked.')
} finally {
  await platformPool.end()
  await pool.end()
}
