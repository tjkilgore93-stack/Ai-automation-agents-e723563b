import { type EmailOtpType } from '@supabase/supabase-js'
import { NextResponse, type NextRequest } from 'next/server'
import { createClient } from '@/lib/supabase/server'

const allowedTypes = new Set<EmailOtpType>(['signup', 'email', 'magiclink', 'recovery', 'invite', 'email_change'])

function callbackResponse(path: string) {
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL
  if (!siteUrl) {
    return NextResponse.json(
      { error: 'Authentication callback is not configured.' },
      { status: 503, headers: { 'Cache-Control': 'private, no-store, max-age=0' } },
    )
  }

  let base: URL
  try {
    base = new URL(siteUrl)
    const isLocal = base.hostname === 'localhost' || base.hostname === '127.0.0.1'
    if (base.protocol !== 'https:' && !isLocal) throw new Error('Invalid callback origin')
  } catch {
    return NextResponse.json(
      { error: 'Authentication callback configuration is invalid.' },
      { status: 503, headers: { 'Cache-Control': 'private, no-store, max-age=0' } },
    )
  }

  const response = NextResponse.redirect(new URL(path, base.origin))
  response.headers.set('Cache-Control', 'private, no-store, max-age=0')
  return response
}

export async function GET(request: NextRequest) {
  const rawNext = request.nextUrl.searchParams.get('next') || '/dashboard'
  const nextPath = rawNext.startsWith('/') && !rawNext.startsWith('//') && !rawNext.includes('\\\\') ? rawNext : '/dashboard'
  const tokenHash = request.nextUrl.searchParams.get('token_hash')
  const rawType = request.nextUrl.searchParams.get('type')
  if (!tokenHash || !rawType || !allowedTypes.has(rawType as EmailOtpType)) {
    return callbackResponse('/login?error=confirmation')
  }

  const supabase = await createClient()
  const { error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type: rawType as EmailOtpType })
  if (error) return callbackResponse('/login?error=confirmation')
  return callbackResponse(nextPath)
}
