import { createClient } from '@/lib/supabase/server'
import { isInvalidSessionError, logAuthVerificationFailure } from '@/lib/supabase/auth-errors.mjs'
import { getTenantWorkspaces } from '@/lib/workspace/tenant'
import { isUuid } from '@/lib/crm/validation.mjs'

export const dynamic = 'force-dynamic'

function json(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store, max-age=0' },
  })
}

function normalizeOrigins(value: unknown) {
  if (!Array.isArray(value) || value.length > 10) return null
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

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const origin = request.headers.get('origin')
  if (!origin || origin !== new URL(request.url).origin) return json(403, { error: 'same_origin_required' })

  const { id } = await params
  if (!isUuid(id)) return json(400, { error: 'invalid_source' })

  let body: unknown
  try { body = await request.json() } catch { return json(400, { error: 'invalid_json' }) }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return json(400, { error: 'invalid_body' })
  const input = body as Record<string, unknown>
  const workspaceId = typeof input.workspaceId === 'string' ? input.workspaceId : ''
  if (!isUuid(workspaceId)) return json(400, { error: 'invalid_workspace' })

  const updates: Record<string, unknown> = {}
  if (input.status !== undefined) {
    if (!['active', 'disabled'].includes(String(input.status))) return json(400, { error: 'invalid_status' })
    updates.status = input.status
  }
  if (input.publicIntakeEnabled !== undefined) {
    if (typeof input.publicIntakeEnabled !== 'boolean') return json(400, { error: 'invalid_public_intake_setting' })
    updates.public_intake_enabled = input.publicIntakeEnabled
  }
  if (input.allowedOrigins !== undefined) {
    const origins = normalizeOrigins(input.allowedOrigins)
    if (!origins) return json(400, { error: 'invalid_allowed_origins' })
    updates.allowed_origins = origins
  }
  if (input.rateLimitPerMinute !== undefined) {
    const limit = Number(input.rateLimitPerMinute)
    if (!Number.isInteger(limit) || limit < 1 || limit > 120) return json(400, { error: 'invalid_rate_limit' })
    updates.rate_limit_per_minute = limit
  }
  if (updates.status === 'disabled') updates.public_intake_enabled = false
  if (updates.public_intake_enabled === true
    && (!Array.isArray(updates.allowed_origins) || updates.allowed_origins.length === 0)) {
    return json(400, { error: 'allowed_origins_must_be_supplied_when_enabling' })
  }
  if (Object.keys(updates).length === 0) return json(400, { error: 'no_updates' })

  const supabase = await createClient()
  const { data: claimsData, error: authError } = await supabase.auth.getClaims()
  if (authError) {
    if (isInvalidSessionError(authError)) return json(401, { error: 'unauthenticated' })
    logAuthVerificationFailure(authError, 'lead-sources-api')
    return json(503, { error: 'authentication_unavailable' })
  }
  const claims = claimsData?.claims as Record<string, unknown> | undefined
  const userId = claims?.sub
  if (typeof userId !== 'string' || !userId) return json(401, { error: 'unauthenticated' })
  const { activeWorkspace } = await getTenantWorkspaces(supabase, userId, workspaceId)
  if (!activeWorkspace || activeWorkspace.id !== workspaceId || activeWorkspace.role !== 'owner') {
    return json(403, { error: 'workspace_owner_required' })
  }

  const { data, error } = await supabase.from('lead_sources')
    .update(updates)
    .eq('workspace_id', workspaceId)
    .eq('id', id)
    .select('id,name,source_type,status,public_intake_enabled,allowed_origins,rate_limit_per_minute,created_at')
    .maybeSingle()
  if (error) {
    console.error('[crm] Lead source update failed', { code: error.code })
    return json(500, { error: 'lead_source_update_unavailable' })
  }
  if (!data) return json(404, { error: 'lead_source_not_found' })
  return json(200, { source: data })
}
