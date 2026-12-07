import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const migrationPath = new URL('../supabase/migrations/20261207100000_create_tenant_workspace_foundation.sql', import.meta.url)
const sql = (await readFile(migrationPath, 'utf8')).toLowerCase().replace(/\s+/g, ' ')

test('tenant workspace tables enforce valid state and roles independently', () => {
  assert.match(sql, /create table if not exists public\.workspaces/)
  assert.match(sql, /create table if not exists public\.workspace_memberships/)
  assert.match(sql, /role in \('owner', 'employee', 'customer'\)/)
  const workspaceTable = sql.match(/create table if not exists public\.workspaces \((.*?)\);/)
  const membershipTable = sql.match(/create table if not exists public\.workspace_memberships \((.*?)\);/)
  assert.ok(workspaceTable, 'workspaces table definition exists')
  assert.ok(membershipTable, 'workspace_memberships table definition exists')
  assert.match(workspaceTable[1], /status text not null default 'active' check \(status in \('active', 'suspended'\)\)/)
  assert.match(membershipTable[1], /status text not null default 'active' check \(status in \('active', 'suspended'\)\)/)
  assert.match(sql, /unique \(workspace_id, user_id\)/)
})

test('workspace names reject whitespace-only values and enforce the full stored length', () => {
  assert.match(sql, /name text not null check \(name ~ '\[\^[:space:]\]' and char_length\(name\) between 1 and 120\)/)
  assert.match(sql, /p_name !~ '\[\^[:space:]\]' or char_length\(p_name\) not between 1 and 120/)
})

test('both tenant tables enable row-level security', () => {
  assert.match(sql, /alter table public\.workspaces enable row level security/)
  assert.match(sql, /alter table public\.workspace_memberships enable row level security/)
  assert.match(sql, /alter table public\.workspace_audit_events enable row level security/)
})

test('authenticated clients receive only SELECT table grants', () => {
  const grants = [...sql.matchAll(/grant\s+([^;]+?)\s+on table public\.(workspaces|workspace_memberships)\s+to authenticated/g)]
  assert.equal(grants.length, 2, 'both tenant tables have an explicit authenticated grant')
  for (const grant of grants) assert.equal(grant[1].trim(), 'select')
  assert.match(sql, /revoke all on table public\.workspaces from public, anon, authenticated/)
  assert.match(sql, /revoke all on table public\.workspace_memberships from public, anon, authenticated/)
  assert.match(sql, /revoke all on table public\.workspace_audit_events from public, anon, authenticated, service_role/)
  assert.match(sql, /grant select, insert on table public\.workspace_audit_events to service_role/)
})

test('workspace reads are gated by the active membership helper in the RLS policy', () => {
  assert.match(sql, /membership\.user_id = \(select auth\.uid\(\)\)/)
  assert.match(sql, /membership\.status = 'active'/)
  assert.match(sql, /workspace\.status = 'active'/)
  assert.match(sql, /create policy workspaces_select_member\s+on public\.workspaces\s+for select\s+to authenticated\s+using \(\(select public\.is_active_workspace_member\(id\)\)\)/)
})

test('membership reads are restricted to the signed-in user', () => {
  assert.match(sql, /create policy workspace_memberships_select_own/)
  assert.match(sql, /using \(\(select auth\.uid\(\)\) = user_id\)/)
})

test('workspace provisioning is atomic and callable only by service role', () => {
  assert.match(sql, /create or replace function public\.provision_tenant_workspace\(/)
  assert.match(sql, /security invoker/)
  assert.match(sql, /insert into public\.workspaces/)
  assert.match(sql, /insert into public\.workspace_memberships/)
  assert.match(sql, /'owner', 'active'/)
  assert.match(sql, /founder_role\.role = 'founder'/)
  assert.match(sql, /founder_role\.status = 'active'/)
  assert.match(sql, /raise exception 'founder_not_authorized'/)
  assert.ok(sql.includes('revoke all on function public.provision_tenant_workspace(text, text, uuid, uuid) from public, anon, authenticated'))
  assert.ok(sql.includes('grant execute on function public.provision_tenant_workspace(text, text, uuid, uuid) to service_role'))
  assert.ok(sql.includes('insert into public.workspace_audit_events'))
  assert.ok(sql.includes('request_id uuid not null unique'))
  assert.ok(sql.includes('where request_id = p_request_id'))
})

test('membership status changes require an active owner and preserve the last owner', () => {
  assert.ok(sql.includes('create or replace function public.set_workspace_membership_status'))
  assert.ok(sql.includes('security invoker'))
  assert.ok(sql.includes("workspace.status = 'active'"))
  assert.ok(sql.includes("actor_membership.role = 'owner'"))
  assert.ok(sql.includes('for update'))
  assert.ok(sql.includes('last_active_owner'))
  assert.ok(sql.includes('workspace.member_suspended'))
  assert.ok(sql.includes('workspace.member_reactivated'))
  assert.ok(sql.includes('grant execute on function public.set_workspace_membership_status(uuid, uuid, text, uuid, uuid) to service_role'))
  assert.ok(sql.includes('revoke all on function public.set_workspace_membership_status(uuid, uuid, text, uuid, uuid) from public, anon, authenticated'))
})

test('updated_at uses wall-clock time to preserve ordering after lock waits', () => {
  assert.match(sql, /new\.updated_at = clock_timestamp\(\)/)
})
