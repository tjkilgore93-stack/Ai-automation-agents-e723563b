import test from 'node:test'
import assert from 'node:assert/strict'
import { getFounderEntitlement } from '../lib/billing/founder-entitlement.mjs'

const owner = '11111111-1111-4111-8111-111111111111'
const other = '22222222-2222-4222-8222-222222222222'
const claims = { sub: owner, role: 'authenticated', is_anonymous: false }

test('verified configured founder receives permanent free entitlement', () => {
  assert.deepEqual(getFounderEntitlement(claims, owner), { kind: 'complimentary_founder', monthlyPriceCents: 0, requiresSubscription: false, checkoutAllowed: false, expiresAt: null })
})
test('another authenticated user retains existing billing behavior', () => {
  assert.equal(getFounderEntitlement({ ...claims, sub: other }, owner), null)
})
test('missing or invalid server configuration fails closed', () => {
  for (const value of [undefined, '', 'email@example.invalid', ' ' + owner]) assert.equal(getFounderEntitlement(claims, value), null)
})
test('anonymous and non-authenticated identities cannot receive entitlement', () => {
  for (const value of [{ ...claims, is_anonymous: true }, { ...claims, is_anonymous: undefined }, { ...claims, role: 'anon' }, { ...claims, role: 'service_role' }, {}]) assert.equal(getFounderEntitlement(value, owner), null)
})
test('email, metadata and supplied role labels cannot substitute for verified subject', () => {
  assert.equal(getFounderEntitlement({ ...claims, sub: other, email: 'founder@example.invalid', user_metadata: { founder: true, sub: owner }, app_metadata: { role: 'founder' } }, owner), null)
})
test('entitlement is immutable and does not grant workspace roles', () => {
  const result = getFounderEntitlement(claims, owner)
  assert.ok(Object.isFrozen(result))
  assert.equal('role' in result, false)
})
