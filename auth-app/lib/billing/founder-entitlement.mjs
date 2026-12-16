const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/**
 * Only call with claims from successful server-side Supabase verification.
 * The server-only configured UUID is the identity binding, not email or metadata.
 * @param {Record<string, unknown>} claims
 * @param {string | undefined} founderUserId
 */
export function getFounderEntitlement(claims, founderUserId) {
  if (typeof founderUserId !== 'string' || !UUID.test(founderUserId)) return null
  if (claims?.role !== 'authenticated' || claims.is_anonymous !== false || claims.sub !== founderUserId) return null
  return Object.freeze({
    kind: 'complimentary_founder',
    monthlyPriceCents: 0,
    requiresSubscription: false,
    checkoutAllowed: false,
    expiresAt: null,
  })
}
