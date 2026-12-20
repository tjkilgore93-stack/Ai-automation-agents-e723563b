type AuthErrorLike = {
  status?: unknown
  code?: unknown
  name?: unknown
  message?: unknown
} | null | undefined

export function isInvalidSessionError(error: AuthErrorLike): boolean
export function logAuthVerificationFailure(error: AuthErrorLike, context: string): void
