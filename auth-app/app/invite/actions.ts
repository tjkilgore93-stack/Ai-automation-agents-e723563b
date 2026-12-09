'use server'

import { createHash } from 'node:crypto'
import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { createClient as createSupabaseClient } from '@supabase/supabase-js'

export async function acceptWorkspaceInvitation(formData: FormData) {
  const token = String(formData.get('token') || '')
  const requestId = String(formData.get('request_id') || '')
  if (!/^[A-Za-z0-9_-]{40,60}$/.test(token) || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId)) {
    redirect('/invite/accept?error=invalid')
  }

  const supabase = await createClient()
  const { data: claimsData, error: claimsError } = await supabase.auth.getClaims()
  const userId = claimsData?.claims?.sub
  if (claimsError || typeof userId !== 'string' || !userId) {
    const next = '/invite/accept?token=' + encodeURIComponent(token)
    redirect('/login?next=' + encodeURIComponent(next))
  }

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) throw new Error('TRUSTED_DATABASE_CONFIGURATION_MISSING')
  const admin = createSupabaseClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } })
  const { data: authUserData, error: authUserError } = await admin.auth.admin.getUserById(userId)
  const confirmedEmail = authUserData.user?.email
  if (authUserError || !confirmedEmail || !authUserData.user?.email_confirmed_at) {
    redirect('/invite/accept?error=unconfirmed')
  }

  const tokenHash = createHash('sha256').update(token).digest('hex')
  const { data, error } = await admin.rpc('accept_workspace_invitation', {
    p_token_hash: tokenHash,
    p_user_id: userId,
    p_user_email: confirmedEmail.toLowerCase(),
    p_request_id: requestId,
  })
  if (error) {
    console.error('[workspace] Invitation acceptance failed', { code: error.code })
    redirect('/invite/accept?error=invalid')
  }
  const accepted = Array.isArray(data) ? data[0] : data
  if (!accepted?.workspace_id) redirect('/invite/accept?error=invalid')
  redirect('/dashboard?workspace=' + encodeURIComponent(accepted.workspace_id) + '&message=joined')
}
