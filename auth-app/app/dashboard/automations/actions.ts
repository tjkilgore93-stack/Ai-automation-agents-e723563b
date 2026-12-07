'use server'

import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { requireVerifiedUser } from '@/lib/supabase/require-user'
import { getTenantWorkspaces } from '@/lib/workspace/tenant'
import { isUuid } from '@/lib/crm/validation.mjs'

async function ownerContext(workspaceId: string) {
  if (!isUuid(workspaceId)) redirect('/dashboard?error=workspace')
  const supabase = await createClient()
  const { userId } = await requireVerifiedUser(supabase)
  const { activeWorkspace } = await getTenantWorkspaces(supabase, userId, workspaceId)
  if (!activeWorkspace || activeWorkspace.id !== workspaceId || activeWorkspace.role !== 'owner') {
    redirect('/dashboard')
  }
  return { supabase, activeWorkspace }
}

function back(workspaceId: string, result: string): never {
  redirect('/dashboard/automations?workspace=' + encodeURIComponent(workspaceId) + '&result=' + encodeURIComponent(result))
}

export async function setWorkflowEnabled(formData: FormData) {
  const workspaceId = String(formData.get('workspace_id') || '')
  const workflowId = String(formData.get('workflow_id') || '')
  const enabled = String(formData.get('enabled') || '')
  if (!isUuid(workflowId) || !['true', 'false'].includes(enabled)) back(workspaceId, 'invalid')
  const { supabase } = await ownerContext(workspaceId)
  const { data: workflow, error: workflowLookupError } = await supabase.from('automation_workflows')
    .select('job_type')
    .eq('workspace_id', workspaceId)
    .eq('id', workflowId)
    .maybeSingle()
  if (workflowLookupError || !workflow) back(workspaceId, 'workflow-error')
  if (enabled === 'true' && workflow.job_type === 'qualification_summary' && !process.env.OPENAI_API_KEY) {
    back(workspaceId, 'ai-provider-required')
  }
  const { data, error } = await supabase.from('automation_workflows')
    .update({ enabled: enabled === 'true' })
    .eq('workspace_id', workspaceId)
    .eq('id', workflowId)
    .select('id')
    .maybeSingle()
  if (error || !data) back(workspaceId, 'workflow-error')
  back(workspaceId, 'workflow-updated')
}

export async function updateMessageTemplate(formData: FormData) {
  const workspaceId = String(formData.get('workspace_id') || '')
  const templateId = String(formData.get('template_id') || '')
  const subject = String(formData.get('subject') || '').trim()
  const body = String(formData.get('body') || '').trim()
  const status = String(formData.get('status') || '')
  if (!isUuid(templateId) || subject.length > 200 || body.length < 1 || body.length > 10000 || !['draft', 'active', 'archived'].includes(status)) {
    back(workspaceId, 'template-invalid')
  }
  const { supabase } = await ownerContext(workspaceId)
  const { data, error } = await supabase.from('message_templates')
    .update({ subject: subject || null, body, status })
    .eq('workspace_id', workspaceId)
    .eq('id', templateId)
    .select('id')
    .maybeSingle()
  if (error || !data) back(workspaceId, 'template-error')
  back(workspaceId, 'template-updated')
}

export async function approveMessage(formData: FormData) {
  const workspaceId = String(formData.get('workspace_id') || '')
  const deliveryId = String(formData.get('delivery_id') || '')
  if (!isUuid(deliveryId)) back(workspaceId, 'invalid')
  const { supabase } = await ownerContext(workspaceId)
  const { error } = await supabase.rpc('approve_workspace_message_delivery', {
    p_workspace_id: workspaceId,
    p_delivery_id: deliveryId,
  })
  if (error) {
    console.error('[automation] Message approval failed', { code: error.code })
    back(workspaceId, error.message === 'CONSENT_REQUIRED' ? 'consent-required' : 'approval-error')
  }
  back(workspaceId, 'approved')
}

export async function rejectMessage(formData: FormData) {
  const workspaceId = String(formData.get('workspace_id') || '')
  const deliveryId = String(formData.get('delivery_id') || '')
  if (!isUuid(deliveryId)) back(workspaceId, 'invalid')
  const { supabase } = await ownerContext(workspaceId)
  const { error } = await supabase.rpc('reject_workspace_message_delivery', {
    p_workspace_id: workspaceId,
    p_delivery_id: deliveryId,
  })
  if (error) {
    console.error('[automation] Message rejection failed', { code: error.code })
    back(workspaceId, 'rejection-error')
  }
  back(workspaceId, 'rejected')
}
