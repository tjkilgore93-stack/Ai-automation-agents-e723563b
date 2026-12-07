import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveTenantWorkspaces } from '../lib/workspace/tenant-access.mjs'

const tenantA = {
  status: 'active',
  role: 'owner',
  workspace: { id: 'workspace-a', name: 'Tenant A', slug: 'tenant-a', status: 'active' },
}
const tenantB = {
  status: 'active',
  role: 'employee',
  workspace: { id: 'workspace-b', name: 'Tenant B', slug: 'tenant-b', status: 'active' },
}

test('returns only active memberships in active workspaces', () => {
  const result = resolveTenantWorkspaces([
    tenantA,
    { ...tenantB, status: 'suspended' },
    { ...tenantB, workspace: { ...tenantB.workspace, status: 'suspended' } },
  ])
  assert.deepEqual(result.workspaces, [{
    id: 'workspace-a',
    name: 'Tenant A',
    slug: 'tenant-a',
    role: 'owner',
  }])
  assert.equal(result.activeWorkspace.id, 'workspace-a')
})

test('requested workspace is selected only when it is in the authorized membership list', () => {
  const result = resolveTenantWorkspaces([tenantA, tenantB], 'workspace-b')
  assert.equal(result.activeWorkspace.id, 'workspace-b')

  const denied = resolveTenantWorkspaces([tenantA, tenantB], 'workspace-not-authorized')
  assert.equal(denied.activeWorkspace.id, 'workspace-a')
})

test('rejects malformed memberships, unsupported roles, and missing workspace relations', () => {
  const result = resolveTenantWorkspaces([
    null,
    { ...tenantA, role: 'superadmin' },
    { ...tenantA, workspace: null },
    { ...tenantA, workspace: { id: 'id-only' } },
  ])
  assert.deepEqual(result.workspaces, [])
  assert.equal(result.activeWorkspace, null)
})

test('supports a one-to-one relationship returned as a single-element array', () => {
  const result = resolveTenantWorkspaces([
    { ...tenantA, workspace: [tenantA.workspace] },
  ])
  assert.equal(result.activeWorkspace.id, 'workspace-a')
})

test('empty and non-array input resolves to no workspace', () => {
  assert.deepEqual(resolveTenantWorkspaces([]), { workspaces: [], activeWorkspace: null })
  assert.deepEqual(resolveTenantWorkspaces(null), { workspaces: [], activeWorkspace: null })
})
