'use server'

import { redirect } from 'next/navigation'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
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


function validUuid(value: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
}

function trustedAdmin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) throw new Error('TRUSTED_DATABASE_CONFIGURATION_MISSING')
  return createSupabaseClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
  })
}

export async function createWorkspaceInvitation(formData: FormData) {
  const workspaceId = String(formData.get('workspace_id') || '')
  const email = String(formData.get('email') || '').trim().toLowerCase()
  const role = String(formData.get('role') || '')
  const requestId = String(formData.get('request_id') || '')
  if (!validUuid(workspaceId) || !validUuid(requestId)) redirect('/dashboard/team?error=invalid')
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 320) redirect('/dashboard/team?error=email')
  if (role !== 'employee' && role !== 'customer') redirect('/dashboard/team?error=role')

  const supabase = await createClient()
  const { userId } = await requireVerifiedUser(supabase)
  const { data: owner, error: ownerError } = await supabase
    .from('workspace_memberships')
    .select('id')
    .eq('workspace_id', workspaceId)
    .eq('user_id', userId)
    .eq('role', 'owner')
    .eq('status', 'active')
    .maybeSingle()
  if (ownerError) throw new Error('WORKSPACE_OWNER_LOOKUP_UNAVAILABLE')
  if (!owner) redirect('/dashboard/team?error=forbidden')

  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL
  const resendKey = process.env.RESEND_API_KEY
  const fromEmail = process.env.RESEND_FROM_EMAIL
  if (!siteUrl || !resendKey || !fromEmail) redirect('/dashboard/team?error=mail-config')
  let base: URL
  try {
    base = new URL(siteUrl)
    if (base.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(base.hostname)) throw new Error('Invalid site origin')
  } catch {
    redirect('/dashboard/team?error=site-config')
  }

  const rawToken = randomBytes(32).toString('base64url')
  const tokenHash = createHash('sha256').update(rawToken).digest('hex')
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString()
  const admin = trustedAdmin()
  const { data, error } = await admin.rpc('create_workspace_invitation', {
    p_workspace_id: workspaceId,
    p_actor_user_id: userId,
    p_email: email,
    p_role: role,
    p_token_hash: tokenHash,
    p_expires_at: expiresAt,
    p_request_id: requestId,
  })
  if (error) {
    console.error('[workspace] Invitation creation failed', { code: error.code })
    if (error.code === '54000') redirect('/dashboard/team?error=invite-rate-limit')
    redirect('/dashboard/team?error=invite-create')
  }

  const invitation = Array.isArray(data) ? data[0] : data
  if (!invitation?.invitation_id) redirect('/dashboard/team?error=invite-create')
  if (invitation.already_created) redirect('/dashboard/team?message=already-invited')
  const acceptUrl = new URL('/invite/accept', base.origin)
  acceptUrl.searchParams.set('token', rawToken)

  let mailResponse: Response
  try {
    mailResponse = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      signal: AbortSignal.timeout(10000),
      headers: { Authorization: `Bearer ${resendKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: fromEmail,
        to: [email],
        subject: 'You are invited to a Hyperfya workspace',
        text: \`You have been invited to join a Hyperfya workspace as a \${role}. Accept your invitation within 7 days: \${acceptUrl.toString()}\n\nIf you were not expecting this invitation, you can ignore this email.\`,
        html: `<p>You have been invited to join a Hyperfya workspace as a <strong>${role}</strong>.</p><p><a href="${acceptUrl.toString()}">Accept your invitation</a></p><p>This invitation expires in 7 days. If you were not expecting it, you can ignore this email.</p>`,
      }),
    })
  } catch {
    console.error('[workspace] Invitation email delivery failed')
    await admin.rpc('revoke_workspace_invitation', { p_workspace_id: workspaceId, p_invitation_id: invitation.invitation_id, p_actor_user_id: userId, p_request_id: randomUUID() })
    redirect('/dashboard/team?error=invite-email-revoked')
  }
  if (!mailResponse.ok) {
    console.error('[workspace] Invitation email provider rejected the request', { status: mailResponse.status })
    await admin.rpc('revoke_workspace_invitation', { p_workspace_id: workspaceId, p_invitation_id: invitation.invitation_id, p_actor_user_id: userId, p_request_id: randomUUID() })
    redirect('/dashboard/team?error=invite-email-revoked')
  }
  redirect('/dashboard/team?message=invited')
}

export async function revokeWorkspaceInvitation(formData: FormData) {
  const workspaceId = String(formData.get('workspace_id') || '')
  const invitationId = String(formData.get('invitation_id') || '')
  const requestId = String(formData.get('request_id') || '')
  if (!validUuid(workspaceId) || !validUuid(invitationId) || !validUuid(requestId)) redirect('/dashboard/team?error=invalid')

  const supabase = await createClient()
  const { userId } = await requireVerifiedUser(supabase)
  const { data: owner, error: ownerError } = await supabase
    .from('workspace_memberships')
    .select('id')
    .eq('workspace_id', workspaceId)
    .eq('user_id', userId)
    .eq('role', 'owner')
    .eq('status', 'active')
    .maybeSingle()
  if (ownerError) throw new Error('WORKSPACE_OWNER_LOOKUP_UNAVAILABLE')
  if (!owner) redirect('/dashboard/team?error=forbidden')

  const { error } = await trustedAdmin().rpc('revoke_workspace_invitation', {
    p_workspace_id: workspaceId,
    p_invitation_id: invitationId,
    p_actor_user_id: userId,
    p_request_id: requestId,
  })
  if (error) {
    console.error('[workspace] Invitation revocation failed', { code: error.code })
    redirect('/dashboard/team?error=invite-revoke')
  }
  redirect('/dashboard/team?message=revoked')
}


export async function setWorkspaceMemberStatus(formData: FormData) {
  const workspaceId = String(formData.get('workspace_id') || '')
  const targetUserId = String(formData.get('target_user_id') || '')
  const newStatus = String(formData.get('new_status') || '')
  const requestId = String(formData.get('request_id') || '')
  if (!validUuid(workspaceId) || !validUuid(targetUserId) || !validUuid(requestId)) redirect('/dashboard/team?error=invalid')
  if (newStatus !== 'active' && newStatus !== 'suspended') redirect('/dashboard/team?error=invalid')

  const supabase = await createClient()
  const { userId } = await requireVerifiedUser(supabase)
  const { data: owner, error: ownerError } = await supabase
    .from('workspace_memberships')
    .select('id')
    .eq('workspace_id', workspaceId)
    .eq('user_id', userId)
    .eq('role', 'owner')
    .eq('status', 'active')
    .maybeSingle()
  if (ownerError) throw new Error('WORKSPACE_OWNER_LOOKUP_UNAVAILABLE')
  if (!owner) redirect('/dashboard/team?error=forbidden')

  const { error } = await trustedAdmin().rpc('set_workspace_membership_status', {
    p_workspace_id: workspaceId,
    p_target_user_id: targetUserId,
    p_new_status: newStatus,
    p_actor_user_id: userId,
    p_request_id: requestId,
  })
  if (error) {
    console.error('[workspace] Membership status update failed', { code: error.code })
    redirect('/dashboard/team?error=member-update')
  }
  redirect('/dashboard/team?message=member-updated')
}
