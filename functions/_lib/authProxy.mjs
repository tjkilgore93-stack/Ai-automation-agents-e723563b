export async function proxyAuthRequest(context) {
  const service = context.env?.AUTH_SERVICE
  if (!service || typeof service.fetch !== 'function') {
    return new Response('Authentication service is not configured.', {
      status: 502,
      headers: { 'cache-control': 'no-store', 'content-type': 'text/plain; charset=utf-8' },
    })
  }

  const incomingUrl = new URL(context.request.url)
  const headers = new Headers(context.request.headers)
  headers.set('X-Forwarded-Host', incomingUrl.host)
  headers.set('X-Forwarded-Proto', 'https')

  // Keep the incoming URL and Origin intact. Manual redirects let the auth
  // service own redirect handling, and returning its Response unchanged keeps
  // every Set-Cookie header/cookie chunk intact.
  const proxiedRequest = new Request(context.request, {
    headers,
    redirect: 'manual',
  })
  return service.fetch(proxiedRequest)
}
