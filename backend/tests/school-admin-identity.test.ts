import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  formatRegistrationName,
  normalizeSchoolAdminIdentity,
  normalizeSchoolAdminPhone,
  schoolAdminIdentityValues,
} from '../src/services/school-admin-identity.js'

test('School Admin identity normalization ignores case, spacing and punctuation', () => {
  assert.equal(normalizeSchoolAdminIdentity("St. Mary's School"), normalizeSchoolAdminIdentity('st marys school'))
  assert.equal(normalizeSchoolAdminIdentity('  JOHN.Smith+Admin@Example.com '), 'johnsmithadminexamplecom')
})

test('School Admin phone normalization ignores formatting characters', () => {
  assert.equal(normalizeSchoolAdminPhone('+234 (800) 123-4567'), '2348001234567')
  assert.equal(normalizeSchoolAdminPhone('234 800 123 4567'), '2348001234567')
})

test('registration names are title-cased on the server', () => {
  assert.equal(formatRegistrationName('  john   o’connor-smith '), 'John O’Connor-Smith')
  assert.equal(formatRegistrationName('st marys school'), 'St Marys School')
})

test('school identity keys include the normalized school name and location', () => {
  const first = schoolAdminIdentityValues({
    email: 'admin@example.test',
    phone: '+234 800 000 0000',
    alternatePhone: '+234 800 000 0001',
    schoolName: "St. Mary's School",
    country: 'Nigeria',
    state: 'Lagos',
    city: 'Ikeja',
    address: '12, Allen Avenue',
  })
  const second = schoolAdminIdentityValues({
    email: 'other@example.test',
    phone: '+234 800 000 0002',
    schoolName: 'st marys school',
    country: 'nigeria',
    state: 'LAGOS',
    city: 'Ikeja',
    address: '12 Allen Avenue',
  })
  assert.equal(first.school, second.school)
  assert.equal(first.alternatePhone, '2348000000001')
})
