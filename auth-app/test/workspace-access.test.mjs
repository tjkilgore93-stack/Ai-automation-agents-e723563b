import test from 'node:test'
import assert from 'node:assert/strict'
import { getWorkspaceRole } from '../lib/workspace/access.mjs'

test('accepts an active founder role from the current database row', () => {
  assert.equal(getWorkspaceRole({ role: 'founder', status: 'active' }), 'founder')
})

test('accepts an active employee role from the current database row', () => {
  assert.equal(getWorkspaceRole({ role: 'employee', status: 'active' }), 'employee')
})

test('revoked, suspended, or missing roles grant no access', () => {
  assert.equal(getWorkspaceRole({ role: 'founder', status: 'suspended' }), null)
  assert.equal(getWorkspaceRole({ role: 'employee', status: 'revoked' }), null)
  assert.equal(getWorkspaceRole(null), null)
  assert.equal(getWorkspaceRole(undefined), null)
})

test('rejects unsupported roles and malformed database records', () => {
  assert.equal(getWorkspaceRole({ role: 'admin', status: 'active' }), null)
  assert.equal(getWorkspaceRole({ role: 'manager', status: 'active' }), null)
  assert.equal(getWorkspaceRole({ role: 'founder' }), null)
  assert.equal(getWorkspaceRole([]), null)
  assert.equal(getWorkspaceRole({ role: ['founder'], status: 'active' }), null)
})
