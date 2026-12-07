import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const migrationPath = new URL('../supabase/migrations/20261207220000_hyperfya_public_intake_analytics.sql', import.meta.url)
const sql = (await readFile(migrationPath, 'utf8')).toLowerCase().replace(/\s+/g, ' ')

test('public intake control tables are private and row-level secured', () => {
  assert.ok(sql.includes('create table if not exists public.lead_intake_requests'))
  assert.ok(sql.includes('create table if not exists public.lead_intake_rate_limits'))
  assert.ok(sql.includes('alter table public.lead_intake_requests enable row level security'))
  assert.ok(sql.includes('alter table public.lead_intake_rate_limits enable row level security'))
  assert.ok(sql.includes('revoke all on table public.lead_intake_requests, public.lead_intake_rate_limits'))
})

test('source credentials are globally unique and only hashes are stored', () => {
  assert.ok(sql.includes('lead_sources_source_key_hash_global_idx'))
  assert.ok(sql.includes('source.source_key_hash = p_source_key_hash'))
  assert.ok(!sql.includes('p_source_key text'))
})

test('public lead RPC is server-only and does not accept a workspace selector', () => {
  assert.ok(sql.includes('create or replace function public.create_public_workspace_lead'))
  assert.ok(sql.includes('grant execute on function public.create_public_workspace_lead'))
  assert.ok(sql.includes('to service_role'))
  assert.ok(sql.includes('revoke all on function public.create_public_workspace_lead'))
  const rpc = sql.slice(sql.indexOf('create or replace function public.create_public_workspace_lead'), sql.indexOf('create or replace function public.get_workspace_lead_analytics'))
  assert.ok(!rpc.includes('p_workspace_id'))
})

test('public intake is idempotent and creates lead, event, and consent atomically', () => {
  assert.ok(sql.includes('primary key (workspace_id, request_id)'))
  assert.ok(sql.includes('insert into public.leads'))
  assert.ok(sql.includes('insert into public.lead_events'))
  assert.ok(sql.includes('insert into public.lead_consents'))
  assert.ok(sql.includes('on conflict (workspace_id, source_id, ip_hash) do update'))
})

test('rate limiting saturates safely and returns a rate-limited result', () => {
  assert.ok(sql.includes('least(public.lead_intake_rate_limits.request_count + 1, 31)'))
  assert.ok(sql.includes('if v_count > 30 then'))
  assert.ok(sql.includes('result_rate_limited'))
})

test('analytics requires active workspace membership and reports CRM-only metrics', () => {
  assert.ok(sql.includes('create or replace function public.get_workspace_lead_analytics'))
  assert.ok(sql.includes('private.is_active_workspace_operator(p_workspace_id)'))
  assert.ok(sql.includes('percentile_cont(0.5)'))
  assert.ok(sql.includes('win_conversion_percent'))
})
