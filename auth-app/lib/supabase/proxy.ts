import { createServerClient } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'
import { isInvalidSessionError, logAuthVerificationFailure } from './auth-errors.mjs'

function redirectWithSessionCookies(response: NextResponse, destination: URL) {
  const redirectResponse = NextResponse.redirect(destination)

  // Supabase may refresh or clear auth cookies while getClaims() runs.
  // Preserve those cookies when returning a redirect instead of the
  // original response, or the browser can retain a stale session.
  for (const cookie of response.cookies.getAll()) {
    redirectResponse.cookies.set(cookie)
  }

  for (const header of ['cache-control', 'expires', 'pragma']) {
    const value = response.headers.get(header)
    if (value) redirectResponse.headers.set(header, value)
  }

  redirectResponse.headers.set('Cache-Control', 'private, no-store, max-age=0')
  return redirectResponse
}

export async function updateSession(request: NextRequest) {
  let response = NextResponse.next({ request })
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
  const path = request.nextUrl.pathname
  const isPublic = path === '/' || path === '/login' || path === '/signup' || path.startsWith('/auth/') || path.startsWith('/_next/') || path === '/favicon.ico' || /\.(?:svg|png|jpg|jpeg|gif|webp|ico|css|js)$/.test(path)
  const isProtected = !isPublic

  if (!url || !key) {
    if (isProtected) {
      return NextResponse.json(
        { error: 'Authentication is temporarily unavailable. Please try again.' },
        { status: 503, headers: { 'Cache-Control': 'private, no-store, max-age=0' } },
      )
    }
    response.headers.set('Cache-Control', 'private, no-store, max-age=0')
    return response
  }

  const supabase = createServerClient(url, key, {
    cookies: {
      getAll() { return request.cookies.getAll() },
      setAll(cookiesToSet) {
        for (const { name, value } of cookiesToSet) request.cookies.set(name, value)
        response = NextResponse.next({ request })
        for (const { name, value, options } of cookiesToSet) response.cookies.set(name, value, options)
      },
    },
  })

  const { data, error } = await supabase.auth.getClaims()
  if (error && !isInvalidSessionError(error)) {
    logAuthVerificationFailure(error, 'request-proxy')
    if (isProtected) {
      return NextResponse.json(
        { error: 'Authentication is temporarily unavailable. Please try again.' },
        { status: 503, headers: { 'Cache-Control': 'private, no-store, max-age=0' } },
      )
    }
    response.headers.set('Cache-Control', 'private, no-store, max-age=0')
    return response
  }

  const hasUser = !error && Boolean(data?.claims?.sub)
  if (!hasUser && isProtected) {
    if (path === '/api' || path.startsWith('/api/')) {
      return NextResponse.json(
        { error: 'Authentication required.' },
        { status: 401, headers: { 'Cache-Control': 'private, no-store, max-age=0' } },
      )
    }
    const destination = new URL('/login', request.url)
    if (path.startsWith('/dashboard')) destination.searchParams.set('next', path)
    return redirectWithSessionCookies(response, destination)
  }

  if (hasUser && (path === '/login' || path === '/signup')) {
    return redirectWithSessionCookies(response, new URL('/dashboard', request.url))
  }

  response.headers.set('Cache-Control', 'private, no-store, max-age=0')
  return response
}
