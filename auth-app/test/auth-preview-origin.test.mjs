import test from 'node:test'
import assert from 'node:assert/strict'
import { getTrustedAuthOrigin } from '../lib/auth/preview-origin.mjs'

test('accepts the exact Pages project hostname', () => {
  const headers = new Headers({
    'x-forwarded-host': 'hyperfya-funnel-preview.pages.dev',
    'x-forwarded-proto': 'https',
  })
  assert.equal(getTrustedAuthOrigin(headers, 'https://hyperfya.com'), 'https://hyperfya-funnel-preview.pages.dev')
})

test('accepts a single branch subdomain of the exact Pages project', () => {
  const headers = new Headers({
    'x-forwarded-host': 'feat-auth-wiring.hyperfya-funnel-preview.pages.dev',
    'x-forwarded-proto': 'https',
  })
  assert.equal(getTrustedAuthOrigin(headers, 'https://hyperfya.com'), 'https://feat-auth-wiring.hyperfya-funnel-preview.pages.dev')
})

test('rejects a spoofed host and falls back to the configured site origin', () => {
  const headers = new Headers({
    'x-forwarded-host': 'attacker.example',
    'x-forwarded-proto': 'https',
  })
  assert.equal(getTrustedAuthOrigin(headers, 'https://hyperfya.com/path'), 'https://hyperfya.com')
})

test('rejects suffix-confusion preview hosts and insecure forwarding', () => {
  const headers = new Headers({
    'x-forwarded-host': 'hyperfya-funnel-preview.pages.dev.attacker.example',
    'x-forwarded-proto': 'https',
  })
  assert.equal(getTrustedAuthOrigin(headers), null)
  headers.set('x-forwarded-host', 'hyperfya-funnel-preview.pages.dev')
  headers.set('x-forwarded-proto', 'http')
  assert.equal(getTrustedAuthOrigin(headers), null)
})

test('allows localhost only as a development fallback', () => {
  assert.equal(getTrustedAuthOrigin(new Headers(), 'http://localhost:3000'), 'http://localhost:3000')
  assert.equal(getTrustedAuthOrigin(new Headers(), 'http://example.com'), null)
})
