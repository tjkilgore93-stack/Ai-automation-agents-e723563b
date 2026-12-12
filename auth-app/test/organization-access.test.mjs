import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { normalizeOrganizationRecord } from '../lib/organizations/access.mjs'

test('accepts an active organization owner record', () => {
  assert.deepEqual(normalizeOrganizationRecord({
    id: 'org-1',
    name: 'Personal Workspace',
    role: 'owner',
    status: 'active',
  }), {
    id: 'org-1',
    name: 'Personal Workspace',
    role: 'owner',
  })
})

test('rejects inactive, malformed, and unsupported organization records', () => {
  assert.equal(normalizeOrganizationRecord({ id: 'org-1', name: 'A', role: 'owner', status: 'suspended' }), null)
  assert.equal(normalizeOrganizationRecord({ id: '', name: 'A', role: 'owner', status: 'active' }), null)
  assert.equal(normalizeOrganizationRecord({ id: 'org-1', name: '', role: 'owner', status: 'active' }), null)
  assert.equal(normalizeOrganizationRecord({ id: 'org-1', name: 'A', role: 'superadmin', status: 'active' }), null)
  assert.equal(normalizeOrganizationRecord(null), null)
})

test('personal organization migration preserves tenant isolation invariants', () => {
  const migration = fs.readFileSync('./supabase/migrations/20261212000100_create_personal_organization_foundation.sql', 'utf8')

  assert.match(migration, /create table if not exists public\.organizations/)
  assert.match(migration, /create table if not exists public\.organization_memberships/)
  assert.match(migration, /organization_memberships_user_lookup/)
  assert.match(migration, /unique \s*\(organization_id, user_id\)/)
  assert.match(migration, /alter table public\.organizations enable row level security/)
  assert.match(migration, /alter table public\.organization_memberships enable row level security/)
  assert.match(migration, /organization_membership_select_self/)
  assert.match(migration, /is_active_org_member/)
  assert.match(migration, /auth_users_provision_personal_org/)
  assert.match(migration, /role text not null check \(role in \('owner', 'admin', 'member'\)\)/)
  assert.match(migration, /status text not null default 'active'/)
  assert.match(migration, /Existing-user backfill/)
  assert.match(migration, /from auth\.users users/)
  assert.match(migration, /on conflict \(slug\) do nothing/)
})
