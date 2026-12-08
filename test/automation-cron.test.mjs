import test from 'node:test'
import assert from 'node:assert/strict'
import worker, { runAutomationWorker } from '../automation-cron/src/index.mjs'

const endpoint = 'https://auth.hyperfya.com/api/internal/automation/run'
const secret = 'test-automation-worker-secret-at-least-32-bytes'

function env(overrides = {}) {
  return {
    HYPERFYA_AUTOMATION_WORKER_URL: endpoint,
    HYPERFYA_AUTOMATION_WORKER_SECRET: secret,
    HYPERFYA_AUTOMATION_BATCH_SIZE: '2',
    ...overrides
  }
}

const routeResponse = {
  claimed: 2, drafted: 1, assessed: 1, sent: 0, skipped: 0, failed: 0
}

test('scheduler refuses to run without the internal worker secret', async () => {
  await assert.rejects(
    runAutomationWorker(env({ HYPERFYA_AUTOMATION_WORKER_SECRET: '' }), async () => {
      throw new Error('network must not be called')
    }),
    /must be configured/
  )
})

test('scheduler refuses endpoints outside the exact approved auth origin and route', async () => {
  for (const HYPERFYA_AUTOMATION_WORKER_URL of [
    'http://auth.hyperfya.com/api/internal/automation/run',
    'https://attacker.example/api/internal/automation/run',
    'https://auth.hyperfya.com:8443/api/internal/automation/run',
    'https://user:pass@auth.hyperfya.com/api/internal/automation/run',
    'https://auth.hyperfya.com/api/leads',
    'https://auth.hyperfya.com/api/internal/automation/run?debug=1'
  ]) {
    await assert.rejects(
      runAutomationWorker(env({ HYPERFYA_AUTOMATION_WORKER_URL }), async () => {
        throw new Error('network must not be called')
      }),
      /approved HTTPS auth origin/
    )
  }
})

test('scheduler calls the authenticated internal worker using the real route response contract', async () => {
  let calls = 0
  const result = await runAutomationWorker(env(), async (url, options) => {
    calls += 1
    assert.equal(url, endpoint)
    assert.equal(options.method, 'POST')
    assert.equal(options.redirect, 'error')
    assert.equal(options.headers.Authorization, `Bearer ${secret}`)
    assert.equal(options.headers['Cache-Control'], 'no-store')
    assert.deepEqual(JSON.parse(options.body), { limit: 2 })
    return new Response(JSON.stringify(routeResponse), {
      status: 200, headers: { 'Content-Type': 'application/json' }
    })
  })

  assert.equal(calls, 1)
  assert.deepEqual(result, { ok: true, ...routeResponse })
})

test('scheduler rejects malformed successful responses instead of reporting a false success', async () => {
  await assert.rejects(
    runAutomationWorker(env(), async () => new Response(JSON.stringify({
      claimed: 'not-a-number', drafted: 0, assessed: 0, sent: 0, skipped: 0, failed: 0
    }), { status: 200 })),
    /invalid response/
  )
})

test('scheduler rejects batch sizes outside the enforced 1–2 range', async () => {
  for (const HYPERFYA_AUTOMATION_BATCH_SIZE of ['0', '3', '1.5', 'not-a-number']) {
    await assert.rejects(
      runAutomationWorker(env({ HYPERFYA_AUTOMATION_BATCH_SIZE }), async () => {
        throw new Error('network must not be called')
      }),
      /between 1 and 2/
    )
  }
})

test('scheduler fails closed when the internal worker rejects the batch', async () => {
  await assert.rejects(
    runAutomationWorker(env(), async () => new Response('unavailable', { status: 503 })),
    /returned HTTP 503/
  )
})

test('scheduled handler invokes the configured worker and the HTTP surface stays closed', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => new Response(JSON.stringify({
    claimed: 0, drafted: 0, assessed: 0, sent: 0, skipped: 0, failed: 0
  }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  try {
    const result = await worker.scheduled({}, env(), {})
    assert.equal(result.ok, true)
  } finally {
    globalThis.fetch = originalFetch
  }
  const response = await worker.fetch(new Request('https://scheduler.invalid/'), env())
  assert.equal(response.status, 404)
})
