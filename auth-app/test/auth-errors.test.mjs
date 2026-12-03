import test from 'node:test'
import assert from 'node:assert/strict'
import { isInvalidSessionError } from '../lib/supabase/auth-errors.mjs'

test('classifies rejected or expired sessions as invalid', () => {
  assert.equal(isInvalidSessionError({ status: 401 }), true)
  assert.equal(isInvalidSessionError({ code: 'bad_jwt' }), true)
  assert.equal(isInvalidSessionError({ code: 'session_not_found' }), true)
  assert.equal(isInvalidSessionError({ status: 400, code: 'refresh_token_not_found' }), true)
})

test('does not classify ambiguous 400, network, rate-limit, or upstream failures as invalid sessions', () => {
  assert.equal(isInvalidSessionError({ status: 400 }), false)
  assert.equal(isInvalidSessionError({ status: 400, code: 'unexpected_failure' }), false)
  assert.equal(isInvalidSessionError({ name: 'AuthRetryableFetchError' }), false)
  assert.equal(isInvalidSessionError({ status: 429 }), false)
  assert.equal(isInvalidSessionError({ status: 500 }), false)
  assert.equal(isInvalidSessionError({ status: 503 }), false)
  assert.equal(isInvalidSessionError(null), false)
})
