import { proxyAuthRequest } from './_lib/authProxy.mjs'

export async function onRequest(context) {
  const pathname = new URL(context.request.url).pathname
  if (pathname === '/_next' || pathname.startsWith('/_next/')) {
    return proxyAuthRequest(context)
  }
  return context.next()
}
