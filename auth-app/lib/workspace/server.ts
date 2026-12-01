import type { SupabaseClient } from '@supabase/supabase-js'
import { getWorkspaceRole, type WorkspaceRole } from './access.mjs'

/**
 * Resolve the live role from a row the authenticated user can only read for
 * themselves. The database grants authenticated users SELECT only; trusted
 * administrative provisioning is required for role changes.
 */
export async function getCurrentWorkspaceRole(
  supabase: SupabaseClient,
  userId: string,
): Promise<WorkspaceRole | null> {
  const { data, error } = await supabase
    .from('workspace_roles')
    .select('role, status')
    .eq('user_id', userId)
    .maybeSingle()

  if (error) {
    console.error('[workspace] Live role lookup failed', {
      userId,
      code: error.code,
      message: error.message,
    })
    throw new Error('WORKSPACE_ROLE_LOOKUP_UNAVAILABLE')
  }

  return getWorkspaceRole(data)
}
