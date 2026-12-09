import type { SupabaseClient } from '@supabase/supabase-js'
import { resolveTenantWorkspaces } from './tenant-access.mjs'

export type TenantWorkspace = {
  id: string
  name: string
  slug: string
  role: 'owner' | 'employee' | 'customer'
}

/**
 * Resolve only workspaces exposed by the caller's own active membership rows.
 * RLS remains the authority; the requested workspace id is only a selector,
 * never proof of access.
 */
export async function getTenantWorkspaces(
  supabase: SupabaseClient,
  userId: string,
  requestedWorkspaceId?: string,
): Promise<{ workspaces: TenantWorkspace[]; activeWorkspace: TenantWorkspace | null }> {
  const { data, error } = await supabase
    .from('workspace_memberships')
    .select('role, status, workspace:workspaces(id, name, slug, status)')
    .eq('user_id', userId)
    .eq('status', 'active')

  if (error) {
    console.error('[workspace] Tenant membership lookup failed', {
      userId,
      code: error.code,
      message: error.message,
    })
    throw new Error('TENANT_WORKSPACE_LOOKUP_UNAVAILABLE')
  }

  return resolveTenantWorkspaces(data ?? [], requestedWorkspaceId) as {
    workspaces: TenantWorkspace[]
    activeWorkspace: TenantWorkspace | null
  }
}
