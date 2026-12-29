import 'dotenv/config'
import bcrypt from 'bcrypt'
import type { PoolClient } from 'pg'
import { stdin, stdout } from 'node:process'
import { platformPool } from '../config/database.js'

const username = process.argv[2]?.trim().toLowerCase()
const email = process.argv[3]?.trim().toLowerCase() || null
const passwordFromEnvironment = process.env.PLATFORM_ADMIN_BOOTSTRAP_PASSWORD

if (!platformPool) {
  throw new Error('PLATFORM_DATABASE_URL is required.')
}
if (!username || !/^[a-z0-9._-]{3,64}$/.test(username)) {
  throw new Error('Usage: npm run create-platform-admin -- <admin-username> [google-email]')
}
if (email && (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254)) {
  throw new Error('The optional Google email address is invalid.')
}

async function readHiddenPassword(): Promise<string> {
  if (passwordFromEnvironment) return passwordFromEnvironment

  if (!stdin.isTTY || !stdin.setRawMode) {
    throw new Error('Run this command in an interactive terminal or set PLATFORM_ADMIN_BOOTSTRAP_PASSWORD temporarily.')
  }

  stdout.write('New platform administrator password (minimum 12 characters): ')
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

let client: PoolClient | undefined

try {
  const password = await readHiddenPassword()
  if (password.length < 12 || password.length > 128) {
    throw new Error('Password must contain between 12 and 128 characters.')
  }

  const passwordHash = await bcrypt.hash(password, Number(process.env.BCRYPT_ROUNDS ?? 12))
  client = await platformPool.connect()
  await client.query('BEGIN')
  await client.query("SELECT pg_advisory_xact_lock(hashtext('kidstech-platform-admin-bootstrap'))")

  const existing = await client.query('SELECT COUNT(*)::int AS count FROM platform_admins')
  if (existing.rows[0].count !== 0) {
    throw new Error('A platform administrator already exists. Bootstrap is disabled.')
  }

  const created = await client.query(
    `INSERT INTO platform_admins (username, email, password_hash, is_super_admin)
     VALUES ($1, $2, $3, TRUE)
     RETURNING id, username, email, status, created_at, is_super_admin`,
    [username, email, passwordHash],
  )

  await client.query(
    `INSERT INTO admin_login_usernames (username, account_type, platform_admin_id)
     VALUES ($1, 'platform_admin', $2)`,
    [username, created.rows[0].id],
  )

  const canonicalSync = await client.query("SELECT to_regprocedure('app.sync_platform_admin_identity(uuid)') IS NOT NULL AS available")
  if (canonicalSync.rows[0].available) {
    await client.query("SELECT set_config('app.current_user_id', $1, TRUE)", [created.rows[0].id])
    await client.query('SELECT app.sync_platform_admin_identity($1)', [created.rows[0].id])
  }

  await client.query('COMMIT')
  console.log('Initial platform administrator created:')
  console.log(JSON.stringify(created.rows[0], null, 2))
} catch (error) {
  if (client) await client.query('ROLLBACK').catch(() => undefined)
  throw error
} finally {
  client?.release()
  await platformPool.end()
}
