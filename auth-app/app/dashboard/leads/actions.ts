'use server'

import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { requireVerifiedUser } from '@/lib/supabase/require-user'
import { getTenantWorkspaces } from '@/lib/workspace/tenant'
import { normalizeLeadInput } from '@/lib/crm/validation.mjs'

export async function createLead(formData: FormData) {
  const workspaceId = String(formData.get('workspace_id') || '')
  const parsed = normalizeLeadInput({
    workspaceId,
    firstName: String(formData.get('first_name') || ''),
    lastName: String(formData.get('last_name') || ''),
    email: String(formData.get('email') || ''),
    phone: String(formData.get('phone') || ''),
    company: String(formData.get('company') || ''),
    serviceRequested: String(formData.get('service_requested') || ''),
    message: String(formData.get('message') || ''),
  })
  if (!parsed.ok) redirect('/dashboard/leads?workspace=' + encodeURIComponent(workspaceId) + '&error=invalid')

  const supabase = await createClient()
  const { userId } = await requireVerifiedUser(supabase)
  const { activeWorkspace } = await getTenantWorkspaces(supabase, userId, workspaceId)
  if (!activeWorkspace || activeWorkspace.id !== workspaceId || !['owner', 'employee'].includes(activeWorkspace.role)) {
    redirect('/dashboard/leads?workspace=' + encodeURIComponent(workspaceId) + '&error=forbidden')
  }

  const { error } = await supabase.rpc('create_workspace_lead', {
    p_workspace_id: activeWorkspace.id,
    p_source_id: null,
    p_first_name: parsed.data.firstName,
    p_last_name: parsed.data.lastName,
    p_email: parsed.data.email,
    p_phone: parsed.data.phone,
    p_company: parsed.data.company,
    p_service_requested: parsed.data.serviceRequested,
    p_message: parsed.data.message,
  })
  if (error) {
    console.error('[crm] Manual lead creation failed', { code: error.code })
    redirect('/dashboard/leads?workspace=' + encodeURIComponent(workspaceId) + '&error=create')
  }

  redirect('/dashboard/leads?message=created&workspace=' + encodeURIComponent(activeWorkspace.id))
}
