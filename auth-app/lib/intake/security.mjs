import { createHash, timingSafeEqual } from 'node:crypto'

export function hashSourceToken(token) {
  if (typeof token !== 'string' || token.length < 32 || token.length > 128) return null
  return createHash('sha256').update(token).digest('hex')
}

export function constantTimeSecretMatch(expected, supplied) {
  if (typeof expected !== 'string' || typeof supplied !== 'string') return false
  const expectedBytes = Buffer.from(expected)
  const suppliedBytes = Buffer.from(supplied)
  return expectedBytes.length >= 32
    && expectedBytes.length === suppliedBytes.length
    && timingSafeEqual(expectedBytes, suppliedBytes)
}

export function isValidIdempotencyKey(value) {
  return typeof value === 'string' && value.length >= 16 && value.length <= 200
    && /^[A-Za-z0-9._:/-]+$/.test(value)
}

export function normalizeAllowedOrigins(value) {
  if (!Array.isArray(value) || value.length < 1 || value.length > 10) return null
  const origins = []
  for (const item of value) {
    if (typeof item !== 'string' || item.length > 255) return null
    try {
      const url = new URL(item)
      if (!['http:', 'https:'].includes(url.protocol) || url.origin !== item || url.username || url.password) return null
      if (!origins.includes(url.origin)) origins.push(url.origin)
    } catch {
      return null
    }
  }
  return origins
}
