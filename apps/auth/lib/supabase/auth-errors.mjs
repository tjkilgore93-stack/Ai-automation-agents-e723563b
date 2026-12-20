const INVALID_SESSION_CODES = new Set([
  'bad_jwt',
  'session_not_found',
  'refresh_token_not_found',
  'refresh_token_already_used',
])

/**
 * Only explicit unauthorized responses or known Supabase session codes
 * indicate a rejected session. A generic 400 can also represent a malformed
 * request, so it must not automatically send a user back to sign-in.
 */
export function isInvalidSessionError(error) {
  if (!error || typeof error !== 'object') return false
  if (error.status === 401) return true
  return typeof error.code === 'string' && INVALID_SESSION_CODES.has(error.code)
}

export function logAuthVerificationFailure(error, context) {
  console.error('[auth] Supabase session verification failed', {
    context,
    status: error?.status ?? null,
    code: error?.code ?? null,
    name: error?.name ?? null,
    message: error?.message ?? 'Unknown authentication verification error',
  })
}
