import { createHash, randomBytes } from 'node:crypto'
import { createClient } from '@/lib/supabase/server'
import { isInvalidSessionError, logAuthVerificationFailure } from '@/lib/supabase/auth-errors.mjs'
import { getTenantWorkspaces } from '@/lib/workspace/tenant'
import { isUuid } from '@/lib/crm/validation.mjs'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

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

async function ownerWorkspace(workspaceId: string) {
  if (!isUuid(workspaceId)) return { response: json(400, { error: 'invalid_workspace' }) }
  const supabase = await createClient()
  const { data, error } = await supabase.auth.getClaims()
  if (error) {
    if (isInvalidSessionError(error)) return { response: json(401, { error: 'unauthenticated' }) }
    logAuthVerificationFailure(error, 'lead-source-api')
    return { response: json(503, { error: 'authentication_unavailable' }) }
  }
  const claims = data?.claims as Record<string, unknown> | undefined
  const userId = claims?.sub
  if (typeof userId !== 'string' || !userId) return { response: json(401, { error: 'unauthenticated' }) }

  let activeWorkspace
  try {
    ({ activeWorkspace } = await getTenantWorkspaces(supabase, userId, workspaceId))
  } catch {
    return { response: json(503, { error: 'workspace_lookup_unavailable' }) }
  }
  if (!activeWorkspace || activeWorkspace.id !== workspaceId || activeWorkspace.role !== 'owner') {
    return { response: json(403, { error: 'workspace_owner_required' }) }
  }
  return { supabase, userId, workspace: activeWorkspace }
}

export async function GET(request: Request) {
  const workspaceId = new URL(request.url).searchParams.get('workspaceId') || ''
  const context = await ownerWorkspace(workspaceId)
  if ('response' in context) return context.response

  const { data, error } = await context.supabase.from('lead_sources')
    .select('id,name,source_type,status,created_at,updated_at')
    .eq('workspace_id', workspaceId)
    .order('created_at', { ascending: false })
    .limit(100)
  if (error) return json(503, { error: 'lead_sources_unavailable' })
  return json(200, { sources: data || [], workspaceId })
}

export async function POST(request: Request) {
  const origin = request.headers.get('origin')
  if (!origin || origin !== new URL(request.url).origin) return json(403, { error: 'same_origin_required' })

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
  const sourceType = typeof input.sourceType === 'string' ? input.sourceType : ''
  if (!name || name.length > 100 || !['website', 'referral', 'advertising', 'manual', 'integration'].includes(sourceType)) {
    return json(400, { error: 'invalid_source' })
  }

  let context
  try {
    context = await ownerWorkspace(workspaceId)
  } catch {
    return json(503, { error: 'workspace_lookup_unavailable' })
  }
  if (!context) return json(403, { error: 'workspace_owner_required' })

  const sourceKey = randomBytes(32).toString('base64url')
  const sourceKeyHash = createHash('sha256').update(sourceKey, 'utf8').digest('hex')
  const { data, error } = await context.supabase.from('lead_sources')
    .insert({
      workspace_id: workspaceId,
      name,
      source_type: sourceType,
      source_key_hash: sourceKeyHash,
      created_by: context.userId,
    })
    .select('id,name,source_type,status,created_at')
    .single()

  if (error || !data) {
    console.error('[crm] Lead source creation failed', { code: error?.code })
    return json(503, { error: 'lead_source_create_unavailable' })
  }

  // The raw credential is returned once. It is never persisted or listed again.
  return json(201, { source: data, sourceKey })
}
