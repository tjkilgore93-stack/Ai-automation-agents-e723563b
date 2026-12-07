'use server'

import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { requireVerifiedUser } from '@/lib/supabase/require-user'
import { getCurrentWorkspaceRole } from '@/lib/workspace/server'
import { slugifyWorkspaceName } from '@/lib/workspace/slug.mjs'
import { createClient as createSupabaseClient } from '@supabase/supabase-js'

export async function updateProfile(formData: FormData) {
  const displayName = String(formData.get('display_name') || '').trim().slice(0, 120)
  const supabase = await createClient()
  const { userId } = await requireVerifiedUser(supabase)
  const { error } = await supabase.from('profiles').upsert({ id: userId, display_name: displayName }, { onConflict: 'id' })
  if (error) redirect('/dashboard?error=profile')
  redirect('/dashboard?message=saved')
}

export async function createWorkspace(formData: FormData) {
  const name = String(formData.get('workspace_name') || '').trim()
  const requestId = String(formData.get('request_id') || '')
  if (name.length < 2 || name.length > 120) redirect('/dashboard?error=workspace-name')
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId)) redirect('/dashboard?error=workspace-request')

  const supabase = await createClient()
  const { userId } = await requireVerifiedUser(supabase)
  const role = await getCurrentWorkspaceRole(supabase, userId)
  if (role !== 'founder') redirect('/dashboard?error=workspace-forbidden')

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!supabaseUrl || !serviceRoleKey) {
    console.error('[workspace] Provisioning configuration is unavailable')
    redirect('/dashboard?error=workspace-configuration')
  }

  const slug = slugifyWorkspaceName(name)
  if (!slug) redirect('/dashboard?error=workspace-name')

  const admin = createSupabaseClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
  })
  const { data, error } = await admin.rpc('provision_tenant_workspace', {
    p_name: name,
    p_slug: slug,
    p_founder_user_id: userId,
    p_request_id: requestId,
  })

  if (error) {
    console.error('[workspace] Trusted provisioning failed', {
      code: error.code,
      message: error.message,
    })
    if (error.code === '23505') redirect('/dashboard?error=workspace-exists')
    redirect('/dashboard?error=workspace-create')
  }

  const created = Array.isArray(data) ? data[0] : data
  if (!created?.workspace_id) redirect('/dashboard?error=workspace-create')
  redirect('/dashboard?message=workspace-created&workspace=' + encodeURIComponent(created.workspace_id))
}
