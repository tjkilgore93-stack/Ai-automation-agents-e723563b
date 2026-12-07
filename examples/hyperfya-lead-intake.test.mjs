import test from 'node:test'
import assert from 'node:assert/strict'
import { forwardLeadToHyperfya } from './hyperfya-lead-intake.mjs'

const env = {
  NODE_ENV: 'production',
  HYPERFYA_CRM_INTAKE_URL: 'https://auth.hyperfya.com/api/integrations/lead-intake',
  HYPERFYA_LEAD_INGEST_SECRET: 'x'.repeat(48),
  HYPERFYA_LEAD_SOURCE_TOKEN: 'y'.repeat(48),
}

test('forwards only server-side credentials and the approved intake contract', async () => {
  let captured
  const result = await forwardLeadToHyperfya({
    firstName: 'Jamie',
    lastName: 'Lee',
    email: 'jamie@example.com',
    serviceRequested: 'HVAC repair',
    message: 'No heat',
    consent: true,
    marketingConsent: false,
    aiProcessingConsent: false,
    workspaceId: 'must-not-be-forwarded',
  }, {
    idempotencyKey: 'website-lead-0123456789',
    origin: 'https://hvac.example',
    env,
    fetchImpl: async (url, options) => {
      captured = { url, options, body: JSON.parse(options.body) }
      return new Response(JSON.stringify({ leadId: '12121212-1212-4121-8121-121212121212' }), {
        status: 201,
        headers: { 'content-type': 'application/json' },
      })
    },
  })
  assert.equal(result.ok, true)
  assert.equal(captured.url, env.HYPERFYA_CRM_INTAKE_URL)
  assert.equal(captured.options.headers.Authorization, 'Bearer ' + env.HYPERFYA_LEAD_INGEST_SECRET)
  assert.equal(captured.options.headers.Origin, 'https://hvac.example')
  assert.equal(captured.options.headers['Idempotency-Key'], 'website-lead-0123456789')
  assert.equal(captured.body.sourceToken, env.HYPERFYA_LEAD_SOURCE_TOKEN)
  assert.equal(captured.body.consent, true)
  assert.equal(captured.body.aiProcessingConsent, false)
  assert.equal('workspaceId' in captured.body, false)
})

test('requires explicit service-response consent and a stable idempotency key', async () => {
  await assert.rejects(
    forwardLeadToHyperfya({ consent: false }, { idempotencyKey: 'website-lead-0123456789', origin: 'https://hvac.example', env }),
    /SERVICE_RESPONSE_CONSENT_REQUIRED/,
  )
  await assert.rejects(
    forwardLeadToHyperfya({ consent: true }, { idempotencyKey: 'short', origin: 'https://hvac.example', env }),
    /IDEMPOTENCY_KEY_REQUIRED/,
  )
})

test('rejects non-origin URLs and insecure production origins', async () => {
  await assert.rejects(
    forwardLeadToHyperfya({ consent: true }, { idempotencyKey: 'website-lead-0123456789', origin: 'https://hvac.example/path', env }),
    /INVALID_ORIGIN/,
  )
  await assert.rejects(
    forwardLeadToHyperfya({ consent: true }, { idempotencyKey: 'website-lead-0123456789', origin: 'http://hvac.example', env }),
    /INVALID_ORIGIN/,
  )
})

test('fails closed when server-side source credentials are missing', async () => {
  await assert.rejects(
    forwardLeadToHyperfya({ consent: true }, {
      idempotencyKey: 'website-lead-0123456789',
      origin: 'https://hvac.example',
      env: { NODE_ENV: 'production' },
    }),
    /HYPERFYA_CRM_NOT_CONFIGURED/,
  )
})

test('returns a safe adapter failure without exposing request credentials', async () => {
  const result = await forwardLeadToHyperfya({ consent: true }, {
    idempotencyKey: 'website-lead-0123456789',
    origin: 'https://hvac.example',
    env,
    fetchImpl: async () => new Response(JSON.stringify({ error: 'source_rate_limit_exceeded' }), {
      status: 429,
      headers: { 'content-type': 'application/json' },
    }),
  })
  assert.deepEqual(result, { ok: false, status: 429, error: 'source_rate_limit_exceeded' })
  assert.equal(JSON.stringify(result).includes(env.HYPERFYA_LEAD_INGEST_SECRET), false)
})
