import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  constantTimeSecretMatch,
  hashSourceToken,
  isValidIdempotencyKey,
  normalizeAllowedOrigins,
} from '../lib/intake/security.mjs'

test('source tokens are stored as deterministic SHA-256 hashes only', () => {
  const token = 'A'.repeat(43)
  assert.equal(hashSourceToken(token), createHash('sha256').update(token).digest('hex'))
  assert.equal(hashSourceToken('short'), null)
  assert.equal(hashSourceToken(null), null)
})

test('integration secret comparison rejects short, missing, and mismatched values', () => {
  const secret = 'S'.repeat(48)
  assert.equal(constantTimeSecretMatch(secret, secret), true)
  assert.equal(constantTimeSecretMatch(secret, 'T'.repeat(48)), false)
  assert.equal(constantTimeSecretMatch('short', 'short'), false)
  assert.equal(constantTimeSecretMatch(secret, undefined), false)
})

test('idempotency keys accept bounded safe characters only', () => {
  assert.equal(isValidIdempotencyKey('website-lead:request-123'), true)
  assert.equal(isValidIdempotencyKey('short'), false)
  assert.equal(isValidIdempotencyKey('bad key with spaces'), false)
  assert.equal(isValidIdempotencyKey('x'.repeat(201)), false)
})

test('allowed origins must be exact HTTP(S) origins without paths or credentials', () => {
  assert.deepEqual(
    normalizeAllowedOrigins(['https://example.com', 'https://example.com', 'http://localhost:3000']),
    ['https://example.com', 'http://localhost:3000'],
  )
  assert.equal(normalizeAllowedOrigins(['https://example.com/path']), null)
  assert.equal(normalizeAllowedOrigins(['https://user:pass@example.com']), null)
  assert.equal(normalizeAllowedOrigins(['javascript:alert(1)']), null)
  assert.equal(normalizeAllowedOrigins([]), null)
})
