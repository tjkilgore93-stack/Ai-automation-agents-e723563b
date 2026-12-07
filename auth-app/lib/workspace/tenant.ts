import type { SupabaseClient } from '@supabase/supabase-js'

export type TenantWorkspace = {
  id: string
  name: string
  slug: string
  role: 'admin' | 'employee' | 'customer'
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

  const workspaces: TenantWorkspace[] = (data ?? []).flatMap((membership: any) => {
    const workspace = Array.isArray(membership.workspace)
      ? membership.workspace[0]
      : membership.workspace
    if (
      membership.status !== 'active' ||
      !workspace ||
      workspace.status !== 'active' ||
      typeof workspace.id !== 'string' ||
      typeof workspace.name !== 'string' ||
      typeof workspace.slug !== 'string' ||
      !['admin', 'employee', 'customer'].includes(membership.role)
    ) return []

    return [{
      id: workspace.id,
      name: workspace.name,
      slug: workspace.slug,
      role: membership.role,
    }]
  })

  const activeWorkspace =
    workspaces.find((workspace) => workspace.id === requestedWorkspaceId) ??
    workspaces[0] ??
    null

  return { workspaces, activeWorkspace }
}
