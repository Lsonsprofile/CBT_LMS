import type { PoolClient } from 'pg'

export type SchoolAdminIdentityInput = {
  email: string
  phone: string
  alternatePhone?: string | null
  username?: string | null
  schoolName: string
  country: string
  state: string
  city: string
  address: string
}

export type SchoolAdminIdentityDuplicate = {
  authMethod: 'google' | 'kids_tech' | null
  kind: 'school' | 'account'
}

export const normalizeSchoolAdminIdentity = (value: string): string =>
  value.normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLocaleLowerCase('en')
    .replace(/[^\p{L}\p{N}]/gu, '')

export const normalizeSchoolAdminPhone = (value: string): string =>
  value.replace(/[\s'’\-]/g, '')

export const formatRegistrationName = (value: string): string =>
  value.trim().replace(/[\s'’\-]+/g, ' ').toLocaleLowerCase('en')
    .replace(/(^|[[\s'’\-]'-])([\p{L}])/gu, (_match, separator: string, letter: string) =>
      separator + letter.toLocaleUpperCase('en'))

export const schoolAdminIdentityValues = (input: SchoolAdminIdentityInput) => ({
  email: normalizeSchoolAdminIdentity(input.email),
  phone: normalizeSchoolAdminPhone(input.phone),
  alternatePhone: input.alternatePhone ? normalizeSchoolAdminPhone(input.alternatePhone) : null,
  username: input.username ? normalizeSchoolAdminIdentity(input.username) : null,
  school: [
    normalizeSchoolAdminIdentity(input.schoolName),
    normalizeSchoolAdminIdentity(input.country),
    normalizeSchoolAdminIdentity(input.state),
    normalizeSchoolAdminIdentity(input.city),
    normalizeSchoolAdminIdentity(input.address),
  ].join('|'),
})

export async function findSchoolAdminIdentityDuplicate(
  client: PoolClient,
  input: SchoolAdminIdentityInput,
): Promise<SchoolAdminIdentityDuplicate | null> {
  const keys = schoolAdminIdentityValues(input)
  const result = await client.query<{
    auth_method: 'google' | 'kids_tech' | null
    match_type: 'school' | 'account'
  }>(
    `SELECT auth_method,
            CASE WHEN normalized_school_key = $4 THEN 'school' ELSE 'account' END AS match_type
     FROM school_admin_identity_registry
     WHERE ($1 <> '' AND normalized_email = $1)
        OR EXISTS (
          SELECT 1 FROM school_admin_identity_phone_keys phone_key
          WHERE phone_key.identity_id = school_admin_identity_registry.id
            AND phone_key.normalized_phone = ANY(ARRAY[$2, $5]::text[])
            AND phone_key.normalized_phone <> ''
        )
        OR ($3::text IS NOT NULL AND normalized_username = $3)
        OR ($4 <> '' AND normalized_school_key = $4)
     ORDER BY CASE
       WHEN normalized_email = $1 THEN 1
       WHEN EXISTS (
         SELECT 1 FROM school_admin_identity_phone_keys phone_key
         WHERE phone_key.identity_id = school_admin_identity_registry.id
           AND phone_key.normalized_phone = ANY(ARRAY[$2, $5]::text[])
           AND phone_key.normalized_phone <> ''
       ) THEN 2
       WHEN normalized_username = $3 THEN 3
       WHEN normalized_school_key = $4 THEN 4
       ELSE 5
     END
     LIMIT 1`,
    [keys.email, keys.phone, keys.username, keys.school, keys.alternatePhone],
  )
  const match = result.rows[0]
  return match ? { authMethod: match.auth_method, kind: match.match_type } : null
}

export async function insertSchoolAdminIdentity(
  client: PoolClient,
  input: SchoolAdminIdentityInput & {
    applicationId: string
    authMethod: 'google' | 'kids_tech'
    googleSubject?: string | null
  },
): Promise<void> {
  const keys = schoolAdminIdentityValues(input)
  const result = await client.query<{ id: string }>(
    `INSERT INTO school_admin_identity_registry
       (application_id, auth_method, normalized_email, normalized_username, normalized_school_key, google_sub)
     VALUES ($1, $2, NULLIF($3, ''), $4, NULLIF($5, ''), $6)
     RETURNING id`,
    [
      input.applicationId,
      input.authMethod,
      keys.email,
      keys.username,
      keys.school,
      input.googleSubject ?? null,
    ],
  )
  const phoneKeys = [...new Set([keys.phone, keys.alternatePhone].filter((value): value is string => Boolean(value)))]
  if (phoneKeys.length) {
    await client.query(
      `INSERT INTO school_admin_identity_phone_keys (identity_id, normalized_phone)
       SELECT $1, normalized_phone FROM UNNEST($2::text[]) AS phones(normalized_phone)`,
      [result.rows[0].id, phoneKeys],
    )
  }
}

export const duplicateIdentityMessage = (
  duplicate: SchoolAdminIdentityDuplicate,
): string => {
  const method = duplicate.authMethod === 'google'
    ? 'Google'
    : duplicate.authMethod === 'kids_tech'
      ? 'Keystech'
      : null
  if (duplicate.kind === 'school') {
    return method
      ? `This school is already registered. Please sign in with ${method}.`
      : 'This school is already registered. Please contact Kids Tech Global support for account access.'
  }
  return method
    ? `This School Admin account is already registered. Please sign in with ${method}.`
    : 'This School Admin identity is already registered. Please contact Kids Tech Global support for account access.'
}
