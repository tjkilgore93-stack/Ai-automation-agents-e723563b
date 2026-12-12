import type { SupabaseClient } from '@supabase/supabase-js'
import { normalizeOrganizationRecord } from './access.mjs'

export async function getActiveOrganizations(
  supabase: SupabaseClient,
  userId: string,
) {
  const { data, error } = await supabase
    .from('organization_memberships')
    .select('status, role, organization:organizations(id, name)')
    .eq('user_id', userId)
    .eq('status', 'active')
    .order('created_at', { ascending: true })

  if (error) {
    if (error.code === 'PGRST205' || error.code === '42P01') {
      return []
    }
    console.error('[organizations] Active organization lookup failed', {
      userId,
      code: error.code,
      message: error.message,
    })
    throw new Error('ORGANIZATION_LOOKUP_UNAVAILABLE')
  }

  return (data || [])
    .map((row: any) => normalizeOrganizationRecord({
      id: row.organization?.id,
      name: row.organization?.name,
      role: row.role,
      status: row.status,
    }))
    .filter(Boolean)
}
