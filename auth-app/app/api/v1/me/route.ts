import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { getActiveOrganizations } from '@/lib/organizations/server'
import { getFounderEntitlement } from '@/lib/billing/founder-entitlement.mjs'
import { isInvalidSessionError, logAuthVerificationFailure } from '@/lib/supabase/auth-errors.mjs'

export const dynamic = 'force-dynamic'

export async function GET() {
  try {
    const supabase = await createClient()
    const { data, error } = await supabase.auth.getClaims()
    const claims = (data?.claims as Record<string, unknown> | undefined) || {}
    if (error && !isInvalidSessionError(error)) {
      logAuthVerificationFailure(error, 'api-me')
      return NextResponse.json({ error: 'Authentication is temporarily unavailable.' }, { status: 503 })
    }
    const userId = claims.sub

    if (error || typeof userId !== 'string' || !userId) {
      return NextResponse.json({ error: 'Authentication required.' }, { status: 401 })
    }

    const organizations = await getActiveOrganizations(supabase, userId)
    const email = typeof claims.email === 'string' ? claims.email : null

    return NextResponse.json({
      ok: true,
      user: { id: userId, email },
      organizations,
      founderEntitlement: getFounderEntitlement(claims, process.env.HYPERFYA_FOUNDER_USER_ID),
    }, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    console.error('[api-me] Request failed', error)
    return NextResponse.json({ error: 'The request could not be completed.' }, { status: 503 })
  }
}
