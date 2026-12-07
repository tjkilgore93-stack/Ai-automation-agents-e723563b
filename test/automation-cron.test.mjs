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

test('scheduler refuses to run without the internal worker secret', async () => {
  await assert.rejects(
    runAutomationWorker(env({ HYPERFYA_AUTOMATION_WORKER_SECRET: '' }), async () => {
      throw new Error('network must not be called')
    }),
    /must be configured/
  )
})

test('scheduler refuses non-HTTPS or non-internal endpoints', async () => {
  await assert.rejects(
    runAutomationWorker(env({ HYPERFYA_AUTOMATION_WORKER_URL: 'http://auth.hyperfya.com/api/internal/automation/run' })),
    /HTTPS internal automation route/
  )
  await assert.rejects(
    runAutomationWorker(env({ HYPERFYA_AUTOMATION_WORKER_URL: 'https://auth.hyperfya.com/api/leads' })),
    /HTTPS internal automation route/
  )
})

test('scheduler calls the authenticated internal worker with a bounded batch', async () => {
  let calls = 0
  const result = await runAutomationWorker(env(), async (url, options) => {
    calls += 1
    assert.equal(url, endpoint)
    assert.equal(options.method, 'POST')
    assert.equal(options.headers.Authorization, `Bearer ${secret}`)
    assert.equal(options.headers['Cache-Control'], 'no-store')
    assert.deepEqual(JSON.parse(options.body), { limit: 5 })
    return new Response(JSON.stringify({
      ok: true, claimed: 2, drafted: 1, assessed: 1, sent: 0, skipped: 0, failed: 0
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  })

  assert.equal(calls, 1)
  assert.deepEqual(result, {
    ok: true, claimed: 5, drafted: 2, assessed: 1, sent: 1, skipped: 1, failed: 0
  })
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
    ok: true, claimed: 0, drafted: 0, assessed: 0, sent: 0, skipped: 0, failed: 0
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
