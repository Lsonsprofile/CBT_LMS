import 'dotenv/config'
import pg from 'pg'
import { readdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const connectionString = process.env.PRODUCTION_DATABASE_URL ?? process.env.DATABASE_URL
const expectedDatabase = 'kidstech_global_1'

if (!connectionString) {
  throw new Error('PRODUCTION_DATABASE_URL or DATABASE_URL is required for the read-only production audit.')
}

const targetUrl = new URL(connectionString)
if (!['postgres:', 'postgresql:'].includes(targetUrl.protocol) ||
    Number(targetUrl.port || 5432) !== 5432 ||
    decodeURIComponent(targetUrl.pathname.slice(1)) !== expectedDatabase) {
  throw new Error('Production audit target must be database kidstech_global_1 on port 5432. No connection was opened.')
}

const isLoopback = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(targetUrl.hostname)

const client = new pg.Client({
  connectionString,
  ssl: isLoopback ? false : { rejectUnauthorized: true },
  connectionTimeoutMillis: 10000,
  query_timeout: 15000,
  statement_timeout: 15000,
  application_name: 'kidstech_read_only_production_audit',
})

const migrationsDirectory = fileURLToPath(new URL('../../migrations/', import.meta.url))

async function main() {
  await client.connect()
  await client.query('BEGIN READ ONLY')
  try {
    const identity = await client.query(`
      SELECT current_database() AS database_name,
             current_user AS role_name,
             current_setting('server_version') AS server_version,
             role.rolsuper AS is_superuser,
             role.rolbypassrls AS bypass_rls,
             role.rolcanlogin AS can_login
        FROM pg_catalog.pg_roles AS role
       WHERE role.rolname = current_user
    `)
    const row = identity.rows[0]
    if (!row || row.database_name !== expectedDatabase) {
      throw new Error('Connected database identity did not match the expected production database.')
    }

    console.log('===== PRODUCTION CONNECTION IDENTITY =====')
    console.log(JSON.stringify({
      database: row.database_name,
      role: row.role_name,
      serverVersion: row.server_version,
      isSuperuser: row.is_superuser,
      bypassRls: row.bypass_rls,
      canLogin: row.can_login,
    }, null, 2))

    console.log('===== MIGRATION LEDGER =====')
    const ledgerExists = await client.query(
      "SELECT to_regclass('public.schema_migrations') IS NOT NULL AS exists",
    )
    const applied = new Map<string, { checksum: string; appliedAt: unknown; description: string }>()
    if (ledgerExists.rows[0]?.exists) {
      const columns = await client.query(`
        SELECT column_name
          FROM information_schema.columns
         WHERE table_schema = 'public'
           AND table_name = 'schema_migrations'
      `)
      const columnNames = new Set(columns.rows.map((column) => column.column_name))
      const requiredColumns = ['version', 'checksum', 'applied_at']
      const missingColumns = requiredColumns.filter((column) => !columnNames.has(column))
      if (missingColumns.length > 0) {
        throw new Error(`Migration ledger has an unsupported shape; missing columns: ${missingColumns.join(', ')}. No changes were made.`)
      }
      const descriptionExpression = columnNames.has('description') ? 'description' : "''::text AS description"
      const ledger = await client.query(
        `SELECT version, checksum, applied_at, ${descriptionExpression}
           FROM public.schema_migrations
          ORDER BY version`,
      )
      for (const entry of ledger.rows) {
        applied.set(entry.version, {
          checksum: entry.checksum,
          appliedAt: entry.applied_at,
          description: entry.description,
        })
        console.log(`RECORDED ${entry.version} | sha256=${entry.checksum} | ${entry.applied_at.toISOString?.() ?? entry.applied_at}`)
      }
      console.log(`Ledger entries: ${ledger.rowCount}`)
    } else {
      console.log('MISSING: public.schema_migrations')
    }

    const localFiles = (await readdir(migrationsDirectory))
      .filter((file) => file.endsWith('.sql'))
      .sort()
    const fileChecksums = new Map<string, string>()
    for (const filename of localFiles) {
      const contents = await (await import('node:fs/promises')).readFile(
        new URL(`../../migrations/${filename}`, import.meta.url),
      )
      const { createHash } = await import('node:crypto')
      fileChecksums.set(filename, createHash('sha256').update(contents).digest('hex'))
    }
    const knownVersions = new Set<string>()
    let checksumMismatches = 0
    for (const filename of localFiles) {
      const stem = filename.replace(/\.sql$/i, '')
      const record = applied.get(filename) ?? applied.get(stem)
      if (!record) {
        console.log(`NOT RECORDED ${filename}`)
        continue
      }
      knownVersions.add(applied.has(filename) ? filename : stem)
      if (record.checksum !== fileChecksums.get(filename)) {
        checksumMismatches += 1
        console.log(`CHECKSUM MISMATCH ${filename}: ledger=${record.checksum}; repository=${fileChecksums.get(filename)}`)
      }
    }
    const unknown = [...applied.keys()].filter((version) => !knownVersions.has(version) && version !== 'baseline-66-v2')
    for (const version of unknown) console.log(`NO LOCAL FILE FOR LEDGER VERSION ${version}`)
    const pending = localFiles.filter((filename) => {
      const stem = filename.replace(/\.sql$/i, '')
      return !applied.has(filename) && !applied.has(stem)
    })
    console.log('===== LOCAL MIGRATION DRIFT =====')
    console.log(`Local SQL files: ${localFiles.length}; pending/unrecorded: ${pending.length}; ledger-only: ${unknown.length}; checksum mismatches: ${checksumMismatches}`)
    if (checksumMismatches > 0) {
      throw new Error('Migration ledger checksum mismatch detected. Stop; do not apply migrations until reconciled.')
    }

    console.log('===== DATABASE ROLE POSTURE =====')
    const roles = await client.query(`
      SELECT rolname, rolcanlogin, rolsuper, rolbypassrls
        FROM pg_catalog.pg_roles
       WHERE rolname IN ('app_internal', 'app_api', 'kidstech_app', 'kidstech_platform')
       ORDER BY rolname
    `)
    for (const role of roles.rows) {
      console.log(`${role.rolname}: LOGIN=${role.rolcanlogin}, SUPERUSER=${role.rolsuper}, BYPASSRLS=${role.rolbypassrls}`)
    }
    for (const required of ['app_internal', 'app_api', 'kidstech_app', 'kidstech_platform']) {
      if (!roles.rows.some((role) => role.rolname === required)) console.log(`MISSING ROLE ${required}`)
    }

    console.log('===== NON-SYSTEM SCHEMA INVENTORY =====')
    const schemas = await client.query(`
      SELECT n.nspname AS schema_name,
             COUNT(c.oid) FILTER (WHERE c.relkind IN ('r', 'p')) AS table_count,
             COUNT(c.oid) FILTER (WHERE c.relkind = 'v') AS view_count,
             COUNT(c.oid) FILTER (WHERE c.relkind = 'm') AS materialized_view_count,
             COUNT(c.oid) FILTER (WHERE c.relkind = 'S') AS sequence_count
        FROM pg_catalog.pg_namespace AS n
        LEFT JOIN pg_catalog.pg_class AS c ON c.relnamespace = n.oid
       WHERE n.nspname NOT LIKE 'pg_%'
         AND n.nspname <> 'information_schema'
       GROUP BY n.nspname
       ORDER BY n.nspname
    `)
    for (const schema of schemas.rows) {
      console.log(`${schema.schema_name}: tables=${schema.table_count}, views=${schema.view_count}, materialized_views=${schema.materialized_view_count}, sequences=${schema.sequence_count}`)
    }

    console.log('===== PUBLIC TABLE RLS SUMMARY =====')
    const rls = await client.query(`
      SELECT COUNT(*) AS table_count,
             COUNT(*) FILTER (WHERE c.relrowsecurity) AS rls_enabled,
             COUNT(*) FILTER (WHERE c.relforcerowsecurity) AS rls_forced
        FROM pg_catalog.pg_class AS c
        JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
    `)
    console.log(JSON.stringify(rls.rows[0], null, 2))

    console.log('===== PUBLIC RLS POLICY INVENTORY =====')
    const policies = await client.query(`
      SELECT schemaname, tablename, policyname, permissive, roles, cmd
        FROM pg_catalog.pg_policies
       WHERE schemaname = 'public'
       ORDER BY tablename, policyname
    `)
    console.log(`Policies: ${policies.rowCount}`)
    for (const policy of policies.rows) {
      console.log(`${policy.tablename}.${policy.policyname}: command=${policy.cmd}; roles=${policy.roles.join(',')}; permissive=${policy.permissive}`)
    }

    console.log('===== APP SECURITY FUNCTION INVENTORY =====')
    const functions = await client.query(`
      SELECT n.nspname AS schema_name, p.proname AS function_name,
             pg_catalog.pg_get_userbyid(p.proowner) AS owner,
             p.prosecdef AS security_definer,
             p.proconfig AS settings
        FROM pg_catalog.pg_proc AS p
        JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
       WHERE n.nspname = 'app'
       ORDER BY p.proname
    `)
    console.log(`app functions: ${functions.rowCount}`)
    for (const fn of functions.rows) {
      console.log(`${fn.schema_name}.${fn.function_name}: owner=${fn.owner}; security_definer=${fn.security_definer}; settings=${JSON.stringify(fn.settings)}`)
    }

    console.log('===== READ-ONLY GUARANTEE =====')
    console.log('Audit ran inside a READ ONLY transaction. No schema, data, role, privilege, or migration-ledger changes were performed.')
  } finally {
    await client.query('ROLLBACK')
  }
}

main()
  .catch((error) => {
    console.error('Production audit stopped:', error instanceof Error ? error.message : 'Unknown error')
    process.exitCode = 1
  })
  .finally(async () => {
    await client.end().catch(() => undefined)
  })
