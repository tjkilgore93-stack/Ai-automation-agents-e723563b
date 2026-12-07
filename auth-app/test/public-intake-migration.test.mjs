import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const migrationPath = new URL('../supabase/migrations/20261207220000_hyperfya_public_intake_analytics.sql', import.meta.url)
const sql = (await readFile(migrationPath, 'utf8')).toLowerCase().replace(/\\s+/g, ' ')

test('public intake control tables are private and row-level secured', () => {
  assert.match(sql, /create table if not exists public\\.lead_intake_requests/)
  assert.match(sql, /create table if not exists public\\.lead_intake_rate_limits/)
  assert.match(sql, /alter table public\\.lead_intake_requests enable row level security/)
  assert.match(sql, /alter table public\\.lead_intake_rate_limits enable row level security/)
  assert.match(sql, /revoke all on table public\\.lead_intake_requests, public\\.lead_intake_rate_limits/)
})

test('source credentials are globally unique and only hashes are stored', () => {
  assert.match(sql, /lead_sources_source_key_hash_global_idx/)
  assert.match(sql, /source\\.source_key_hash = p_source_key_hash/)
  assert.doesNotMatch(sql, /p_source_key text/)
})

test('public lead RPC is server-only and does not accept a workspace selector', () => {
  assert.match(sql, /create or replace function public\\.create_public_workspace_lead/)
  assert.match(sql, /grant execute on function public\\.create_public_workspace_lead/)
  assert.match(sql, /to service_role/)
  assert.match(sql, /revoke all on function public\\.create_public_workspace_lead/)
  assert.doesNotMatch(sql.slice(sql.indexOf('create or replace function public.create_public_workspace_lead'), sql.indexOf('create or replace function public.get_workspace_lead_analytics')), /p_workspace_id/)
})

test('public intake is idempotent and creates lead, event, and consent atomically', () => {
  assert.match(sql, /primary key \\(workspace_id, request_id\\)/)
  assert.match(sql, /insert into public\\.leads/)
  assert.match(sql, /insert into public\\.lead_events/)
  assert.match(sql, /insert into public\\.lead_consents/)
  assert.match(sql, /on conflict \\(workspace_id, source_id, ip_hash\\) do update/)
})

test('rate limiting saturates safely and returns a rate-limited result', () => {
  assert.match(sql, /least\\(public\\.lead_intake_rate_limits\\.request_count \\+ 1, 31\\)/)
  assert.match(sql, /if v_count > 30 then/)
  assert.match(sql, /result_rate_limited/)
})

test('analytics requires active workspace membership and reports CRM-only metrics', () => {
  assert.match(sql, /create or replace function public\\.get_workspace_lead_analytics/)
  assert.match(sql, /private\\.is_active_workspace_operator\\(p_workspace_id\\)/)
  assert.match(sql, /percentile_cont\\(0\\.5\\)/)
  assert.match(sql, /win_conversion_percent/)
})
