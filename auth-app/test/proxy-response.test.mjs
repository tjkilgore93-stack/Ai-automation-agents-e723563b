import test, { beforeEach, afterEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { pathToFileURL } from 'node:url'

const BASE = 'https://hyperfya.invalid'
const ENV_URL = 'NEXT_PUBLIC_SUPABASE_URL'
const ENV_KEY = 'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY'
const previousEnv = [process.env[ENV_URL], process.env[ENV_KEY]]
let fixture

class CookieJar {
  #values = new Map()
  set(name, value, options = {}) {
    this.#values.set(name, { name, value, ...options })
  }
  getAll() {
    return [...this.#values.values()].map(cookie => ({ ...cookie }))
  }
}

class ResponseFixture {
  constructor(kind, status, headers = {}) {
    this.kind = kind
    this.status = status
    this.headers = new Headers(headers)
    this.cookies = new CookieJar()
  }
  static next({ request } = {}) {
    const response = new ResponseFixture('next', 200)
    response.request = request
    return response
  }
  static json(body, init = {}) {
    const response = new ResponseFixture('json', init.status ?? 200, init.headers)
    response.body = body
    return response
  }
  static redirect(destination) {
    const response = new ResponseFixture('redirect', 307)
    response.headers.set('Location', destination.toString())
    return response
  }
}

// Load the actual TypeScript proxy with deterministic SDK and response doubles.
// No credentials, networking, installed production dependencies or service calls.
const symbol = Symbol.for('hyperfya.auth.proxy.fixture')
globalThis[symbol] = {
  NextResponse: ResponseFixture,
  createServerClient(url, key, { cookies }) {
    assert.equal(url, 'https://supabase.invalid')
    assert.equal(key, 'synthetic-publishable-key')
    fixture.clients++
    return {
      auth: {
        async getClaims() {
          for (const batch of fixture.batches) cookies.setAll(batch)
          return { data: fixture.data, error: fixture.error }
        },
      },
    }
  },
}
const modules = {
  'next/server': 'export const NextResponse = globalThis[Symbol.for("hyperfya.auth.proxy.fixture")].NextResponse',
  '@supabase/ssr': 'export const createServerClient = globalThis[Symbol.for("hyperfya.auth.proxy.fixture")].createServerClient',
}
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (Object.hasOwn(modules, specifier)) {
      return { url: 'data:text/javascript,' + encodeURIComponent(modules[specifier]), shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
})
const source = process.env.HF_PROXY_SOURCE
  ? pathToFileURL(process.env.HF_PROXY_SOURCE)
  : new URL('../lib/supabase/proxy.ts', import.meta.url)
const { updateSession } = await import(source.href)

beforeEach(() => {
  process.env[ENV_URL] = 'https://supabase.invalid'
  process.env[ENV_KEY] = 'synthetic-publishable-key'
  fixture = { data: { claims: { sub: 'synthetic-user' } }, error: null, batches: [], clients: 0 }
})
afterEach(() => {
  for (const [index, key] of [ENV_URL, ENV_KEY].entries()) {
    if (previousEnv[index] === undefined) delete process.env[key]
    else process.env[key] = previousEnv[index]
  }
})
after(() => {
  hooks.deregister()
  delete globalThis[symbol]
})

function request(path) {
  const nextUrl = new URL(path, BASE)
  return { url: nextUrl.toString(), nextUrl, cookies: new CookieJar() }
}
const refresh = {
  name: 'synthetic-session',
  value: 'refreshed-fixture',
  options: { path: '/', httpOnly: true, secure: true, sameSite: 'lax' },
}
const clear = { ...refresh, value: '', options: { ...refresh.options, maxAge: 0 } }

function expectCookie(response, cookie) {
  assert.deepEqual(
    response.cookies.getAll().find(x => x.name === cookie.name),
    { name: cookie.name, value: cookie.value, ...cookie.options },
  )
}
function expectPrivate(response) {
  assert.equal(response.headers.get('Cache-Control'), 'private, no-store, max-age=0')
  assert.equal(response.headers.get('Pragma'), 'no-cache')
  assert.equal(response.headers.get('Expires'), '0')
}

test('signed-in redirect preserves refreshed cookies and cache controls', async () => {
  fixture.batches = [[refresh]]
  const response = await updateSession(request('/login'))
  assert.equal(response.kind, 'redirect')
  assert.equal(response.headers.get('Location'), BASE + '/dashboard')
  expectCookie(response, refresh)
  expectPrivate(response)
})

test('protected page redirect preserves rejected-session cookie cleanup', async () => {
  fixture.data = null
  fixture.error = { status: 401, code: 'session_not_found' }
  fixture.batches = [[clear]]
  const response = await updateSession(request('/dashboard'))
  assert.equal(response.kind, 'redirect')
  assert.equal(new URL(response.headers.get('Location')).pathname, '/login')
  expectCookie(response, clear)
  expectPrivate(response)
})

test('protected API denial preserves rejected-session cookie cleanup', async () => {
  fixture.data = null
  fixture.error = { status: 401, code: 'session_not_found' }
  fixture.batches = [[clear]]
  const response = await updateSession(request('/api/v1/me'))
  assert.equal(response.status, 401)
  expectCookie(response, clear)
  expectPrivate(response)
})

test('temporary verification failure preserves cookie state and returns a private response', async () => {
  fixture.data = null
  fixture.error = { status: 503, name: 'SyntheticError', message: 'synthetic fixture' }
  fixture.batches = [[clear]]
  const response = await updateSession(request('/dashboard'))
  assert.equal(response.status, 503)
  expectCookie(response, clear)
  expectPrivate(response)
})

test('a public page remains available when verification is temporarily unavailable', async () => {
  fixture.data = null
  fixture.error = { status: 503, name: 'SyntheticError', message: 'synthetic fixture' }
  const response = await updateSession(request('/login'))
  assert.equal(response.kind, 'next')
  expectPrivate(response)
})

test('missing public configuration preserves public page access and skips the SDK', async () => {
  delete process.env[ENV_URL]
  const response = await updateSession(request('/'))
  assert.equal(response.kind, 'next')
  assert.equal(fixture.clients, 0)
  expectPrivate(response)
})

test('missing protected configuration returns 503 without constructing the SDK', async () => {
  delete process.env[ENV_KEY]
  const response = await updateSession(request('/dashboard'))
  assert.equal(response.status, 503)
  assert.equal(fixture.clients, 0)
  expectPrivate(response)
})

test('successful protected requests keep cookie changes from successive refresh callbacks', async () => {
  const second = { ...refresh, name: 'synthetic-session-part' }
  fixture.batches = [[refresh], [second]]
  const req = request('/dashboard')
  const response = await updateSession(req)
  assert.equal(response.kind, 'next')
  expectCookie(response, refresh)
  expectCookie(response, second)
  assert.equal(req.cookies.getAll().length, 2)
  expectPrivate(response)
})

test('the proxy requires a nonempty string identity consistently with server guards', async () => {
  fixture.data = { claims: { sub: 123 } }
  const response = await updateSession(request('/dashboard'))
  assert.equal(response.kind, 'redirect')
  expectPrivate(response)
})
