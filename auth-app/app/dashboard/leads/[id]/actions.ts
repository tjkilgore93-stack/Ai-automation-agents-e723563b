'use server'

import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { requireVerifiedUser } from '@/lib/supabase/require-user'
import { getTenantWorkspaces } from '@/lib/workspace/tenant'
import { isUuid } from '@/lib/crm/validation.mjs'

const statuses = new Set(['new', 'contacted', 'qualified', 'booked', 'won', 'lost', 'disqualified'])

async function authorizedWorkspace(workspaceId: string, leadId: string) {
  const supabase = await createClient()
  const { userId } = await requireVerifiedUser(supabase)
  const { activeWorkspace } = await getTenantWorkspaces(supabase, userId, workspaceId)
  if (!activeWorkspace || activeWorkspace.id !== workspaceId || !['owner', 'employee'].includes(activeWorkspace.role)) {
    redirect('/dashboard/leads?error=forbidden')
  }
  return { supabase, activeWorkspace, leadId }
}

export async function updateLeadStatus(formData: FormData) {
  const workspaceId = String(formData.get('workspace_id') || '')
  const leadId = String(formData.get('lead_id') || '')
  const status = String(formData.get('status') || '')
  if (!isUuid(workspaceId) || !isUuid(leadId) || !statuses.has(status)) {
    redirect('/dashboard/leads/' + encodeURIComponent(leadId) + '?workspace=' + encodeURIComponent(workspaceId) + '&error=invalid')
  }

  const { supabase, activeWorkspace } = await authorizedWorkspace(workspaceId, leadId)
  const { error } = await supabase.rpc('update_workspace_lead_status', {
    p_workspace_id: activeWorkspace.id,
    p_lead_id: leadId,
    p_new_status: status,
  })
  if (error) {
    console.error('[crm] Lead status update failed', { code: error.code })
    redirect('/dashboard/leads/' + leadId + '?workspace=' + encodeURIComponent(workspaceId) + '&error=status')
  }
  redirect('/dashboard/leads/' + leadId + '?workspace=' + encodeURIComponent(workspaceId) + '&message=status')
}

export async function addLeadNote(formData: FormData) {
  const workspaceId = String(formData.get('workspace_id') || '')
  const leadId = String(formData.get('lead_id') || '')
  const body = String(formData.get('body') || '').trim()
  if (!isUuid(workspaceId) || !isUuid(leadId) || body.length < 1 || body.length > 10000) {
    redirect('/dashboard/leads/' + encodeURIComponent(leadId) + '?workspace=' + encodeURIComponent(workspaceId) + '&error=note')
  }

  const { supabase, activeWorkspace } = await authorizedWorkspace(workspaceId, leadId)
  const { error } = await supabase.rpc('add_workspace_lead_note', {
    p_workspace_id: activeWorkspace.id,
    p_lead_id: leadId,
    p_body: body,
  })
  if (error) {
    console.error('[crm] Lead note creation failed', { code: error.code })
    redirect('/dashboard/leads/' + leadId + '?workspace=' + encodeURIComponent(workspaceId) + '&error=note')
  }
  redirect('/dashboard/leads/' + leadId + '?workspace=' + encodeURIComponent(workspaceId) + '&message=note')
}
