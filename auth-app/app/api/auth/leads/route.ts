import { createClient } from '@/lib/supabase/server'
import { isInvalidSessionError, logAuthVerificationFailure } from '@/lib/supabase/auth-errors.mjs'
import { getTenantWorkspaces } from '@/lib/workspace/tenant'
import { isUuid, normalizeLeadInput, parseLeadListQuery } from '@/lib/crm/validation.mjs'

export const dynamic = 'force-dynamic'

const LEAD_FIELDS = 'id,first_name,last_name,email,phone,company,service_requested,status,priority,assigned_to_user_id,created_at,updated_at'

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

async function authenticatedClient() {
  const supabase = await createClient()
  const { data, error } = await supabase.auth.getClaims()
  if (error) {
    if (isInvalidSessionError(error)) return { response: json(401, { error: 'unauthenticated' }) }
    logAuthVerificationFailure(error, 'crm-api')
    return { response: json(503, { error: 'authentication_unavailable' }) }
  }

  const claims = data?.claims as Record<string, unknown> | undefined
  const userId = claims?.sub
  if (typeof userId !== 'string' || !userId) {
    return { response: json(401, { error: 'unauthenticated' }) }
  }
  return { supabase, userId }
}

async function operatorWorkspace(
  supabase: Awaited<ReturnType<typeof createClient>>,
  userId: string,
  requestedWorkspaceId?: string,
) {
  const { workspaces, activeWorkspace } = await getTenantWorkspaces(supabase, userId, requestedWorkspaceId)
  if (!activeWorkspace) return null
  if (requestedWorkspaceId && activeWorkspace.id !== requestedWorkspaceId) return null
  if (!['owner', 'employee'].includes(activeWorkspace.role)) return null
  return activeWorkspace
}

export async function GET(request: Request) {
  const auth = await authenticatedClient()
  if ('response' in auth) return auth.response

  const url = new URL(request.url)
  const workspaceId = url.searchParams.get('workspaceId') ?? undefined
  if (workspaceId && !isUuid(workspaceId)) return json(400, { error: 'invalid_workspace' })

  const parsed = parseLeadListQuery(url.searchParams)
  if (!parsed.ok) return json(400, { error: parsed.error })

  let workspace: Awaited<ReturnType<typeof operatorWorkspace>>
  try {
    workspace = await operatorWorkspace(auth.supabase, auth.userId, workspaceId)
  } catch {
    return json(503, { error: 'workspace_lookup_unavailable' })
  }
  if (!workspace) return json(403, { error: 'workspace_access_denied' })

  let query = auth.supabase
    .from('leads')
    .select(LEAD_FIELDS, { count: 'exact' })
    .eq('workspace_id', workspace.id)
    .order('created_at', { ascending: false })
    .range(parsed.data.offset, parsed.data.offset + parsed.data.limit - 1)

  if (parsed.data.status) query = query.eq('status', parsed.data.status)

  const { data, error, count } = await query
  if (error) {
    console.error('[crm] Lead list query failed', { code: error.code })
    return json(500, { error: 'lead_list_unavailable' })
  }

  return json(200, {
    leads: data ?? [],
    total: count ?? 0,
    limit: parsed.data.limit,
    offset: parsed.data.offset,
    workspaceId: workspace.id,
  })
}

export async function POST(request: Request) {
  const origin = request.headers.get('origin')
  if (!origin || origin !== new URL(request.url).origin) {
    return json(403, { error: 'same_origin_required' })
  }

  const auth = await authenticatedClient()
  if ('response' in auth) return auth.response

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return json(400, { error: 'invalid_json' })
  }

  const parsed = normalizeLeadInput(body)
  if (!parsed.ok) return json(400, { error: parsed.error })

  let workspace
  try {
    workspace = await operatorWorkspace(auth.supabase, auth.userId, parsed.data.workspaceId)
  } catch {
    return json(503, { error: 'workspace_lookup_unavailable' })
  }
  if (!workspace) return json(403, { error: 'workspace_access_denied' })

  const { data, error } = await auth.supabase.rpc('create_workspace_lead', {
    p_workspace_id: workspace.id,
    p_source_id: parsed.data.sourceId,
    p_first_name: parsed.data.firstName,
    p_last_name: parsed.data.lastName,
    p_email: parsed.data.email,
    p_phone: parsed.data.phone,
    p_company: parsed.data.company,
    p_service_requested: parsed.data.serviceRequested,
    p_message: parsed.data.message,
  })

  if (error) {
    console.error('[crm] Lead creation failed', { code: error.code })
    if (error.code === '42501') return json(403, { error: 'workspace_access_denied' })
    if (error.code === '23503') return json(400, { error: 'invalid_source' })
    if (error.code === '22023' || error.code === '23514') return json(400, { error: 'invalid_lead' })
    return json(500, { error: 'lead_create_unavailable' })
  }

  if (typeof data !== 'string' || !isUuid(data)) {
    return json(500, { error: 'lead_create_unavailable' })
  }

  return json(201, { leadId: data, workspaceId: workspace.id })
}
