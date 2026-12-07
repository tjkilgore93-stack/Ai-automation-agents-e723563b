import test from 'node:test'
import assert from 'node:assert/strict'
import {
  normalizePublicLeadInput,
  hashPublicSourceKey,
  hashPublicClientIp,
} from '../lib/crm/public-intake-validation.mjs'

const valid = {
  sourceKey: 'a'.repeat(43),
  requestId: '11111111-1111-4111-8111-111111111111',
  firstName: 'Terry',
  email: ' LEAD@example.com ',
  phone: null,
  serviceRequested: 'HVAC repair',
  emailServiceResponseConsent: true,
}

test('public intake requires a server-issued source credential and request UUID', () => {
  assert.equal(normalizePublicLeadInput({ ...valid, sourceKey: 'short' }).error, 'invalid_source_key')
  assert.equal(normalizePublicLeadInput({ ...valid, requestId: 'not-a-uuid' }).error, 'invalid_request_id')
})

test('public intake requires explicit service-response consent and contact details', () => {
  assert.equal(normalizePublicLeadInput({ ...valid, emailServiceResponseConsent: undefined }).error, 'consent_required')
  assert.equal(normalizePublicLeadInput({ ...valid, email: null, phone: null }).error, 'contact_required')
})

test('public intake normalizes email and never accepts browser-selected workspace IDs', () => {
  const parsed = normalizePublicLeadInput({ ...valid, workspaceId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' })
  assert.equal(parsed.ok, true)
  assert.equal(parsed.data.email, 'lead@example.com')
  assert.equal(Object.hasOwn(parsed.data, 'workspaceId'), false)
  assert.equal(parsed.data.emailMarketingConsent, false)
})

test('public intake bounds untrusted text and validates optional marketing consent', () => {
  assert.equal(normalizePublicLeadInput({ ...valid, message: 'x'.repeat(5001) }).error, 'text_too_long')
  assert.equal(normalizePublicLeadInput({ ...valid, emailMarketingConsent: 'yes' }).error, 'invalid_marketing_consent')
})

test('source-key hashes are stable and do not reveal the source key', () => {
  const hash = hashPublicSourceKey(valid.sourceKey)
  assert.match(hash, /^[a-f0-9]{64}$/)
  assert.equal(hash, hashPublicSourceKey(valid.sourceKey))
  assert.notEqual(hash, valid.sourceKey)
})

test('client IP hashes are keyed by the source credential', () => {
  const first = hashPublicClientIp(valid.sourceKey, '203.0.113.7')
  assert.match(first, /^[a-f0-9]{64}$/)
  assert.equal(first, hashPublicClientIp(valid.sourceKey, '203.0.113.7'))
  assert.notEqual(first, hashPublicClientIp('b'.repeat(43), '203.0.113.7'))
})
