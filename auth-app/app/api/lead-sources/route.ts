import { createHash, randomBytes } from 'node:crypto'
import { createClient } from '@/lib/supabase/server'
import { isInvalidSessionError, logAuthVerificationFailure } from '@/lib/supabase/auth-errors.mjs'
import { getTenantWorkspaces } from '@/lib/workspace/tenant'
import { isUuid } from '@/lib/crm/validation.mjs'

export const dynamic = 'force-dynamic'

function json(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store, max-age=0',
      'x-content-type-options': 'nosniff',
    },
  })
}

function sameOrigin(request: Request) {
  const origin = request.headers.get('origin')
  return Boolean(origin && origin === new URL(request.url).origin)
}

async function ownerContext(workspaceId: string) {
  if (!isUuid(workspaceId)) return { response: json(400, { error: 'invalid_workspace' }) }
  const supabase = await createClient()
  const { data, error } = await supabase.auth.getClaims()
  if (error) {
    if (isInvalidSessionError(error)) return { response: json(401, { error: 'unauthenticated' }) }
    logAuthVerificationFailure(error, 'lead-sources-api')
    return { response: json(503, { error: 'authentication_unavailable' }) }
  }
  const claims = data?.claims as Record<string, unknown> | undefined
  const userId = claims?.sub
  if (typeof userId !== 'string' || !userId) return { response: json(401, { error: 'unauthenticated' }) }

  const { activeWorkspace } = await getTenantWorkspaces(supabase, userId, workspaceId)
  if (!activeWorkspace || activeWorkspace.id !== workspaceId || activeWorkspace.role !== 'owner') {
    return { response: json(403, { error: 'workspace_owner_required' }) }
  }
  return { supabase, workspace: activeWorkspace }
}

function normalizeOrigins(value: unknown) {
  if (!Array.isArray(value) || value.length < 1 || value.length > 10) return null
  const origins: string[] = []
  for (const item of value) {
    if (typeof item !== 'string' || item.length > 255) return null
    try {
      const url = new URL(item)
      if (!['http:', 'https:'].includes(url.protocol) || url.origin !== item || url.username || url.password) return null
      if (!origins.includes(url.origin)) origins.push(url.origin)
    } catch {
      return null
    }
  }
  return origins
}

export async function GET(request: Request) {
  const url = new URL(request.url)
  const workspaceId = url.searchParams.get('workspaceId') || ''
  const context = await ownerContext(workspaceId)
  if ('response' in context) return context.response

  const { data, error } = await context.supabase.from('lead_sources')
    .select('id,name,source_type,status,public_intake_enabled,allowed_origins,rate_limit_per_minute,created_at')
    .eq('workspace_id', context.workspace.id)
    .order('created_at', { ascending: false })
  if (error) {
    console.error('[crm] Lead source list failed', { code: error.code })
    return json(500, { error: 'lead_sources_unavailable' })
  }
  return json(200, { sources: data ?? [] })
}

export async function POST(request: Request) {
  if (!sameOrigin(request)) return json(403, { error: 'same_origin_required' })
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return json(400, { error: 'invalid_json' })
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return json(400, { error: 'invalid_body' })
  const input = body as Record<string, unknown>
  const workspaceId = typeof input.workspaceId === 'string' ? input.workspaceId : ''
  const name = typeof input.name === 'string' ? input.name.trim() : ''
  const sourceType = input.sourceType
  const allowedOrigins = normalizeOrigins(input.allowedOrigins)
  const rateLimit = input.rateLimitPerMinute === undefined ? 20 : Number(input.rateLimitPerMinute)
  const allowedTypes = ['website', 'referral', 'advertising', 'manual', 'integration']
  if (name.length < 1 || name.length > 100 || !allowedTypes.includes(String(sourceType)) || !allowedOrigins
    || !Number.isInteger(rateLimit) || rateLimit < 1 || rateLimit > 120) {
    return json(400, { error: 'invalid_source_configuration' })
  }

  const context = await ownerContext(workspaceId)
  if ('response' in context) return context.response

  const sourceToken = randomBytes(32).toString('base64url')
  const sourceKeyHash = createHash('sha256').update(sourceToken).digest('hex')
  const { data, error } = await context.supabase.from('lead_sources')
    .insert({
      workspace_id: workspaceId,
      name,
      source_type: sourceType,
      source_key_hash: sourceKeyHash,
      allowed_origins: allowedOrigins,
      public_intake_enabled: false,
      rate_limit_per_minute: rateLimit,
      status: 'active',
    })
    .select('id,name,source_type,status,public_intake_enabled,allowed_origins,rate_limit_per_minute,created_at')
    .single()
  if (error) {
    console.error('[crm] Lead source creation failed', { code: error.code })
    return json(500, { error: 'lead_source_create_unavailable' })
  }

  return json(201, {
    source: data,
    sourceToken,
    warning: 'Copy this token now. It is displayed once and cannot be retrieved later.',
  })
}
