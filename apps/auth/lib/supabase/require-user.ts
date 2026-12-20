import { redirect } from 'next/navigation'
import type { SupabaseClient } from '@supabase/supabase-js'
import { isInvalidSessionError, logAuthVerificationFailure } from './auth-errors.mjs'

export async function requireVerifiedUser(supabase: SupabaseClient): Promise<{ userId: string; claims: Record<string, unknown> }> {
  const { data, error } = await supabase.auth.getClaims()

  if (error) {
    if (isInvalidSessionError(error)) redirect('/login')
    logAuthVerificationFailure(error, 'server-component')
    throw new Error('AUTH_VERIFICATION_UNAVAILABLE')
  }

  const claims = data?.claims as Record<string, unknown> | undefined
  const userId = claims?.sub
  if (typeof userId !== 'string' || !userId) redirect('/login')

  return { userId, claims }
}
