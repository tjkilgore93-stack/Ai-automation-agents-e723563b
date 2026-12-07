import test from 'node:test'
import assert from 'node:assert/strict'
import { proxyAuthRequest } from '../../functions/_lib/authProxy.mjs'

test('fails closed when the preview service binding is absent', async () => {
  const request = new Request('https://branch.hyperfya-funnel-preview.pages.dev/login')
  const response = await proxyAuthRequest({ request, env: {} })
  assert.equal(response.status, 502)
})

test('overwrites forwarded host, sets HTTPS, preserves Origin, URL and manual redirects', async () => {
  const request = new Request('https://branch.hyperfya-funnel-preview.pages.dev/api/auth/leads?limit=5', {
    headers: {
      origin: 'https://branch.hyperfya-funnel-preview.pages.dev',
      'x-forwarded-host': 'attacker.example',
      'x-forwarded-proto': 'http',
    },
  })
  let captured
  const upstreamResponse = new Response('upstream', { status: 307 })
  const service = {
    async fetch(proxiedRequest) {
      captured = proxiedRequest
      return upstreamResponse
    },
  }
  const response = await proxyAuthRequest({ request, env: { AUTH_SERVICE: service } })
  assert.equal(response, upstreamResponse)
  assert.equal(captured.url, request.url)
  assert.equal(captured.headers.get('x-forwarded-host'), 'branch.hyperfya-funnel-preview.pages.dev')
  assert.equal(captured.headers.get('x-forwarded-proto'), 'https')
  assert.equal(captured.headers.get('origin'), 'https://branch.hyperfya-funnel-preview.pages.dev')
  assert.equal(captured.redirect, 'manual')
})

test('returns the upstream response object unchanged for cookie preservation', async () => {
  const request = new Request('https://branch.hyperfya-funnel-preview.pages.dev/auth/confirm')
  const upstreamResponse = new Response(null, {
    status: 302,
    headers: [['location', '/dashboard'], ['set-cookie', 'sb-auth-token.0=chunk-a; Path=/; HttpOnly']],
  })
  const service = { async fetch() { return upstreamResponse } }
  const response = await proxyAuthRequest({ request, env: { AUTH_SERVICE: service } })
  assert.equal(response, upstreamResponse)
  assert.equal(response.headers.get('set-cookie'), upstreamResponse.headers.get('set-cookie'))
})
