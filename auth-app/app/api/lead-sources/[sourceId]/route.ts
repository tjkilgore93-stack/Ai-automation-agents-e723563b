import { createClient } from '@/lib/supabase/server'
import { requireVerifiedUser } from '@/lib/supabase/require-user'
import { getTenantWorkspaces } from '@/lib/workspace/tenant'
import { isUuid } from '@/lib/crm/validation.mjs'

export const dynamic = 'force-dynamic'

function json(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store, max-age=0' },
  })
}

export async function PATCH(request: Request, context: { params: Promise<{ sourceId: string }> }) {
  const origin = request.headers.get('origin')
  if (!origin || origin !== new URL(request.url).origin) return json(403, { error: 'same_origin_required' })

  const { sourceId } = await context.params
  if (!isUuid(sourceId)) return json(400, { error: 'invalid_source' })

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return json(400, { error: 'invalid_json' })
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return json(400, { error: 'invalid_body' })
  const workspaceId = (body as Record<string, unknown>).workspaceId
  if (typeof workspaceId !== 'string' || !isUuid(workspaceId)) return json(400, { error: 'invalid_workspace' })

  const supabase = await createClient()
  const { userId } = await requireVerifiedUser(supabase)
  const { activeWorkspace } = await getTenantWorkspaces(supabase, userId, workspaceId)
  if (!activeWorkspace || activeWorkspace.id !== workspaceId || activeWorkspace.role !== 'owner') {
    return json(403, { error: 'workspace_owner_required' })
  }

  const { data, error } = await supabase.from('lead_sources')
    .update({ status: 'disabled' })
    .eq('workspace_id', workspaceId)
    .eq('id', sourceId)
    .select('id,status')
    .maybeSingle()
  if (error || !data) return json(404, { error: 'lead_source_not_found' })
  return json(200, { source: data })
}
