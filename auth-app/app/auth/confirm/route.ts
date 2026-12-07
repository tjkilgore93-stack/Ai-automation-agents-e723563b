import { type EmailOtpType } from '@supabase/supabase-js'
import { NextResponse, type NextRequest } from 'next/server'
import { getTrustedAuthOrigin } from '@/lib/auth/preview-origin.mjs'
import { createClient } from '@/lib/supabase/server'

const allowedTypes = new Set<EmailOtpType>(['signup', 'email', 'magiclink', 'recovery', 'invite', 'email_change'])

function callbackResponse(path: string, request: NextRequest) {
  const baseOrigin = getTrustedAuthOrigin(request.headers, process.env.NEXT_PUBLIC_SITE_URL)
  if (!baseOrigin) {
    return NextResponse.json(
      { error: 'Authentication callback is not configured.' },
      { status: 503, headers: { 'Cache-Control': 'private, no-store, max-age=0' } },
    )
  }

  const response = NextResponse.redirect(new URL(path, baseOrigin))
  response.headers.set('Cache-Control', 'private, no-store, max-age=0')
  return response
}

export async function GET(request: NextRequest) {
  const rawNext = request.nextUrl.searchParams.get('next') || '/dashboard'
  const nextPath = rawNext.startsWith('/') && !rawNext.startsWith('//') && !rawNext.includes('\\') ? rawNext : '/dashboard'
  const tokenHash = request.nextUrl.searchParams.get('token_hash')
  const rawType = request.nextUrl.searchParams.get('type')
  if (!tokenHash || !rawType || !allowedTypes.has(rawType as EmailOtpType)) {
    return callbackResponse('/login?error=confirmation', request)
  }

  const supabase = await createClient()
  const { error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type: rawType as EmailOtpType })
  if (error) return callbackResponse('/login?error=confirmation', request)
  return callbackResponse(nextPath, request)
}
