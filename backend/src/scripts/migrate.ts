/**
 * Legacy incremental migration runner retired.
 *
 * The authoritative KidsTech Global schema is installed as one verified
 * baseline by install-schema.ts. The historical migration directory is not
 * an executable upgrade path for that schema.
 *
 * Use: npm run db:install:baseline
 * The installer requires an explicit target database and approval token,
 * and refuses to run unless the target database is empty.
 */
throw new Error(
  'The legacy migration runner is disabled. Use "npm run db:install:baseline" to install the authoritative 66-table schema into a new, empty database.',
)
