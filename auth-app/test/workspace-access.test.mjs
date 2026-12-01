import test from 'node:test'
import assert from 'node:assert/strict'
import { getWorkspaceRole } from '../lib/workspace/access.mjs'

test('accepts the founder role only from verified app_metadata claims', () => {
  assert.equal(getWorkspaceRole({ app_metadata: { workspace_role: 'founder' } }), 'founder')
})

test('accepts the employee role only from verified app_metadata claims', () => {
  assert.equal(getWorkspaceRole({ app_metadata: { workspace_role: 'employee' } }), 'employee')
})

test('does not trust user-editable user_metadata', () => {
  assert.equal(getWorkspaceRole({ user_metadata: { workspace_role: 'founder' } }), null)
})

test('does not trust a top-level role or browser-style role field', () => {
  assert.equal(getWorkspaceRole({ role: 'founder' }), null)
  assert.equal(getWorkspaceRole({ workspace_role: 'founder' }), null)
})

test('rejects unknown roles and malformed claims', () => {
  assert.equal(getWorkspaceRole({ app_metadata: { workspace_role: 'admin' } }), null)
  assert.equal(getWorkspaceRole({ app_metadata: { workspace_role: 'manager' } }), null)
  assert.equal(getWorkspaceRole(null), null)
  assert.equal(getWorkspaceRole([]), null)
  assert.equal(getWorkspaceRole({ app_metadata: 'founder' }), null)
})
