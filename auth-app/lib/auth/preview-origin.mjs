const PREVIEW_HOST = /^(?:[a-z0-9-]+\.)?hyperfya-funnel-preview\.pages\.dev$/i

export function getTrustedAuthOrigin(requestHeaders, fallbackSiteUrl) {
  const forwardedHost = requestHeaders.get('x-forwarded-host')?.trim().toLowerCase()
  const forwardedProto = requestHeaders.get('x-forwarded-proto')?.trim().toLowerCase()

  if (forwardedHost && PREVIEW_HOST.test(forwardedHost) && forwardedProto === 'https') {
    return `https://${forwardedHost}`
  }

  if (!fallbackSiteUrl) return null
  try {
    const fallback = new URL(fallbackSiteUrl)
    const isLocal = fallback.hostname === 'localhost' || fallback.hostname === '127.0.0.1'
    if (fallback.protocol !== 'https:' && !isLocal) return null
    return fallback.origin
  } catch {
    return null
  }
}
