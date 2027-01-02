import { createServerClient } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'
import { isInvalidSessionError, logAuthVerificationFailure } from './auth-errors.mjs'

export async function updateSession(request: NextRequest) {
  let response = NextResponse.next({ request })

  // Session refresh or cleanup can set cookies before a redirect or error.
  // Preserve those mutations on every outgoing response, including JSON errors.
  function finish(result = response) {
    if (result !== response) {
      for (const { name, value, ...options } of response.cookies.getAll()) {
        result.cookies.set(name, value, options)
      }
    }
    result.headers.set('Cache-Control', 'private, no-store, max-age=0')
    result.headers.set('Pragma', 'no-cache')
    result.headers.set('Expires', '0')
    return result
  }
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
  const path = request.nextUrl.pathname
  const isPublic = path === '/' || path === '/login' || path === '/signup' || path.startsWith('/auth/') || path.startsWith('/_next/') || path === '/favicon.ico' || /\.(?:svg|png|jpg|jpeg|gif|webp|ico|css|js)$/.test(path)
  const isProtected = !isPublic

  if (!url || !key) {
    if (isProtected) {
      return finish(NextResponse.json(
        { error: 'Authentication is temporarily unavailable. Please try again.' },
        { status: 503 },
      ))
    }
    return finish()
  }

  const supabase = createServerClient(url, key, {
    cookies: {
      getAll() { return request.cookies.getAll() },
      setAll(cookiesToSet) {
        for (const { name, value } of cookiesToSet) request.cookies.set(name, value)
        const previousCookies = response.cookies.getAll()
        response = NextResponse.next({ request })
        for (const { name, value, ...options } of previousCookies) {
          response.cookies.set(name, value, options)
        }
        for (const { name, value, options } of cookiesToSet) response.cookies.set(name, value, options)
      },
    },
  })

  const { data, error } = await supabase.auth.getClaims()
  if (error && !isInvalidSessionError(error)) {
    logAuthVerificationFailure(error, 'request-proxy')
    if (isProtected) {
      return finish(NextResponse.json(
        { error: 'Authentication is temporarily unavailable. Please try again.' },
        { status: 503 },
      ))
    }
    return finish()
  }

  const userId = data?.claims?.sub
  const hasUser = !error && typeof userId === 'string' && userId.length > 0
  if (!hasUser && isProtected) {
    if (path === '/api' || path.startsWith('/api/')) {
      return finish(NextResponse.json(
        { error: 'Authentication required.' },
        { status: 401 },
      ))
    }
    const destination = new URL('/login', request.url)
    if (path.startsWith('/dashboard')) destination.searchParams.set('next', path)
    return finish(NextResponse.redirect(destination))
  }

  if (hasUser && (path === '/login' || path === '/signup')) {
    return finish(NextResponse.redirect(new URL('/dashboard', request.url)))
  }

  return finish()
}
