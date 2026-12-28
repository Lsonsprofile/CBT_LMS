import 'dotenv/config'
import bcrypt from 'bcrypt'
import { stdin, stdout } from 'node:process'
import { platformPool } from '../config/database.js'

const username = process.argv[2]?.trim().toLowerCase()
const email = process.argv[3]?.trim().toLowerCase()

if (!platformPool) {
  throw new Error('PLATFORM_DATABASE_URL is required.')
}

if (!username || !/^[a-z0-9._-]{3,64}$/.test(username)) {
  throw new Error('Usage: npm run reset-platform-admin-password -- <admin-username> <new-email>')
}
if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
  throw new Error('A valid new email address is required. Usage: npm run reset-platform-admin-password -- <admin-username> <new-email>')
}

async function readHiddenPassword(label: string): Promise<string> {
  if (!stdin.isTTY || !stdin.setRawMode) {
    throw new Error('Run this command in an interactive terminal so the password is not displayed.')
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
          reject(new Error('Password reset cancelled.'))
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
  const password = await readHiddenPassword('New platform administrator password (12-128 characters): ')
  const confirmation = await readHiddenPassword('Confirm new password: ')

  if (password.length < 12 || password.length > 128) {
    throw new Error('Password must contain between 12 and 128 characters. No account was changed.')
  }
  if (password !== confirmation) {
    throw new Error('The passwords do not match. No account was changed.')
  }

  const passwordHash = await bcrypt.hash(password, Number(process.env.BCRYPT_ROUNDS ?? 12))
  const client = await platformPool.connect()

  try {
    await client.query('BEGIN')
    const account = await client.query(
      `SELECT id, username, status
       FROM public.platform_admins
       WHERE username = $1
       FOR UPDATE`,
      [username],
    )

    if (account.rows.length !== 1) {
      throw new Error('The specified platform administrator account was not found. No account was changed.')
    }
    if (account.rows[0].status !== 'active') {
      throw new Error('The platform administrator account is not active. No account was changed.')
    }

    await client.query(
      'UPDATE public.platform_admins SET email = $1, password_hash = $2, updated_at = NOW() WHERE id = $3',
      [email, passwordHash, account.rows[0].id],
    )

    const canonicalReady = await client.query(
      "SELECT to_regprocedure('app.resolve_auth_session(bpchar)') IS NOT NULL AS ready",
    )
    if (canonicalReady.rows[0].ready) {
      await client.query(
        `SELECT set_config('app.current_user_id', $1, TRUE),
                set_config('app.current_school_id', '', TRUE),
                set_config('app.current_membership_id', '', TRUE)`,
        [account.rows[0].id],
      )
      await client.query(
        `UPDATE public.users
         SET email = $1, password_hash = $2, updated_at = NOW()
         WHERE id = $3 AND role = 'platform_admin' AND school_id IS NULL`,
        [email, passwordHash, account.rows[0].id],
      )
      await client.query(
        `UPDATE public.auth_sessions
         SET revoked_at = NOW()
         WHERE user_id = $1 AND revoked_at IS NULL`,
        [account.rows[0].id],
      )
    }

    await client.query(
      `UPDATE public.platform_admin_sessions
       SET revoked_at = NOW()
       WHERE platform_admin_id = $1 AND revoked_at IS NULL`,
      [account.rows[0].id],
    )
    await client.query('COMMIT')

    console.log('Platform administrator email and password updated successfully.')
    console.log(`Account: ${account.rows[0].username}`)
    console.log(`Email: ${email}`)
    console.log('Existing sessions for this account have been revoked.')
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined)
    throw error
  } finally {
    client.release()
  }
} finally {
  await platformPool.end()
}
