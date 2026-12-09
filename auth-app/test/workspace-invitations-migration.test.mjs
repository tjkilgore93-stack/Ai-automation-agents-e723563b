import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const migrationPath = new URL('../supabase/migrations/20261207120000_workspace_invitation_lifecycle.sql', import.meta.url)
const sql = (await readFile(migrationPath, 'utf8')).toLowerCase().replace(/\s+/g, ' ')
const acceptanceActionPath = new URL('../app/invite/actions.ts', import.meta.url)
const acceptanceAction = (await readFile(acceptanceActionPath, 'utf8')).toLowerCase()

test('invitation records store only token hashes and restrict roles', () => {
  assert.match(sql, /create table if not exists public\.workspace_invitations/)
  assert.match(sql, /token_hash text not null unique/)
  assert.match(sql, /token_hash ~ '\^\[a-f0-9\]\{64\}\$'/)
  assert.match(sql, /role in \('employee', 'customer'\)/)
  assert.match(sql, /status in \('pending', 'accepted', 'revoked', 'expired'\)/)
  assert.match(sql, /where status = 'pending'/)
})

test('invitation table denies client access and grants least privilege to service role', () => {
  assert.match(sql, /alter table public\.workspace_invitations enable row level security/)
  assert.match(sql, /revoke all on table public\.workspace_invitations from public, anon, authenticated, service_role/)
  assert.match(sql, /grant select, insert, update on table public\.workspace_invitations to service_role/)
  assert.doesNotMatch(sql, /grant [^;]*delete[^;]*workspace_invitations/)
})

test('all invitation RPCs are service-role-only and use an empty search path', () => {
  for (const fn of ['create_workspace_invitation', 'accept_workspace_invitation', 'revoke_workspace_invitation', 'list_workspace_invitations']) {
    assert.ok(sql.includes(`create or replace function public.${fn}`))
    assert.ok(sql.includes(`revoke all on function public.${fn}`))
    assert.ok(sql.includes(`grant execute on function public.${fn}`))
  }
  assert.equal((sql.match(/set search_path = ''/g) || []).length, 5)
  assert.equal((sql.match(/security invoker/g) || []).length, 4)
})

test('only active workspace owners can create or revoke invitations', () => {
  assert.match(sql, /actor_membership\.role = 'owner'/)
  assert.match(sql, /actor_membership\.status = 'active'/)
  assert.match(sql, /membership\.role = 'owner'/)
  assert.match(sql, /membership\.status = 'active'/)
  assert.match(sql, /workspace\.status = 'active'/)
})

test('acceptance binds the invitation to a confirmed matching email and stored role', () => {
  assert.match(sql, /p_user_email text/)
  assert.match(sql, /v_invitation\.email <> v_email/)
  assert.doesNotMatch(sql, /from auth\.users/)
  assert.match(sql, /values \(v_invitation\.workspace_id, p_user_id, v_invitation\.role, 'active'\)/)
  assert.doesNotMatch(sql, /p_role text, p_user_id uuid, p_request_id uuid\)/)
})

test('audit records cover invitation creation, revocation, and acceptance', () => {
  for (const action of ['workspace.invitation_created', 'workspace.invitation_revoked', 'workspace.invitation_accepted']) {
    assert.ok(sql.includes(action))
  }
  assert.match(sql, /resource_type in \('workspace', 'membership', 'invitation'\)/)
  assert.match(sql, /insert into public\.workspace_audit_events/)
})

test('creation expires old pending invitations and bounds expiry', () => {
  assert.match(sql, /set status = 'expired'/)
  assert.match(sql, /p_expires_at > now\(\) \+ interval '30 days'/)
  assert.match(sql, /workspace_invitations_one_pending_email_idx/)
})

test('acceptance and revocation lock invitation rows against replay races', () => {
  assert.match(sql, /where invitation\.token_hash = p_token_hash for update/)
  assert.match(sql, /where invitation\.id = p_invitation_id and invitation\.workspace_id = p_workspace_id for update/)
  assert.match(sql, /v_invitation\.status <> 'pending'/)
})


test('owner roster visibility is scoped through the authenticated active owner helper', () => {
  assert.match(sql, /create or replace function public\.is_active_workspace_owner/)
  assert.match(sql, /membership\.user_id = \(select auth\.uid\(\)\)/)
  assert.match(sql, /workspace_memberships_select_own_or_owner_roster/)
  assert.match(sql, /or \(select public\.is_active_workspace_owner\(workspace_id\)\)/)
})

test('invitation listing is owner-authorized and never returns token material', () => {
  assert.match(sql, /create or replace function public\.list_workspace_invitations/)
  assert.match(sql, /grant execute on function public\.list_workspace_invitations\(uuid, uuid\) to service_role/)
  assert.match(sql, /limit 100/)
  assert.doesNotMatch(sql.slice(sql.indexOf('create or replace function public.list_workspace_invitations')), /token_hash/)
})


test('invitation creation has a database-enforced per-owner rate limit', () => {
  assert.match(sql, /recent_invitation\.invited_by = p_actor_user_id/)
  assert.match(sql, /recent_invitation\.created_at > now\(\) - interval '1 hour'/)
  assert.match(sql, /\) >= 20 then raise exception 'invitation_rate_limited'/)
})


test('server acceptance action verifies confirmed email with Auth Admin before RPC', () => {
  assert.match(acceptanceAction, /auth\.admin\.getuserbyid\(userid\)/)
  assert.match(acceptanceAction, /email_confirmed_at/)
  assert.match(acceptanceAction, /p_user_email: confirmedemail\.tolowercase\(\)/)
})
