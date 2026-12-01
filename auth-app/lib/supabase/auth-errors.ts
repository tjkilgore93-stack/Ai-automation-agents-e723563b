type AuthErrorLike = {
  status?: unknown
  code?: unknown
  name?: unknown
  message?: unknown
} | null | undefined

const INVALID_SESSION_CODES = new Set([
  'bad_jwt',
  'session_not_found',
  'refresh_token_not_found',
  'refresh_token_already_used',
])

/**
 * Supabase's 400/401 auth responses indicate a rejected session. Errors with
 * no HTTP status (network/DNS/timeouts) and 5xx/429 responses are operational
 * failures and must not be presented as a sign-in problem.
 */
export function isInvalidSessionError(error: AuthErrorLike): boolean {
  if (!error || typeof error !== 'object') return false
  if (error.status === 400 || error.status === 401) return true
  return typeof error.code === 'string' && INVALID_SESSION_CODES.has(error.code)
}

export function logAuthVerificationFailure(error: AuthErrorLike, context: string): void {
  console.error('[auth] Supabase session verification failed', {
    context,
    status: error?.status ?? null,
    code: error?.code ?? null,
    name: error?.name ?? null,
    message: error?.message ?? 'Unknown authentication verification error',
  })
}
