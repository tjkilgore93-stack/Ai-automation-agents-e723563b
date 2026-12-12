import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { getActiveOrganizations } from '@/lib/organizations/server'

export const dynamic = 'force-dynamic'

export async function GET() {
  try {
    const supabase = await createClient()
    const { data, error } = await supabase.auth.getClaims()
    const claims = data?.claims as Record<string, unknown> | undefined
    const userId = claims?.sub

    if (error || typeof userId !== 'string' || !userId) {
      return NextResponse.json({ error: 'Authentication required.' }, { status: 401 })
    }

    const organizations = await getActiveOrganizations(supabase, userId)
    const email = typeof claims.email === 'string' ? claims.email : null

    return NextResponse.json({
      ok: true,
      user: { id: userId, email },
      organizations,
    })
  } catch (error) {
    if (error instanceof Error && error.message === 'UNAUTHORIZED') {
      return NextResponse.json({ error: 'Authentication required.' }, { status: 401 })
    }
    return NextResponse.json({ error: 'The request could not be completed.' }, { status: 503 })
  }
}
