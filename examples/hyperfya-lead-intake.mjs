const IDEMPOTENCY_KEY = /^[A-Za-z0-9._:/-]{16,200}$/

export async function forwardLeadToHyperfya(lead, {
  idempotencyKey,
  origin,
  fetchImpl = fetch,
  env = process.env,
} = {}) {
  if (!lead || typeof lead !== 'object' || Array.isArray(lead)) {
    throw new Error('INVALID_LEAD')
  }
  if (lead.consent !== true) throw new Error('SERVICE_RESPONSE_CONSENT_REQUIRED')
  if (typeof idempotencyKey !== 'string' || !IDEMPOTENCY_KEY.test(idempotencyKey)) {
    throw new Error('IDEMPOTENCY_KEY_REQUIRED')
  }
  if (typeof origin !== 'string' || origin.length > 255) throw new Error('ORIGIN_REQUIRED')
  let parsedOrigin
  try {
    parsedOrigin = new URL(origin)
  } catch {
    throw new Error('INVALID_ORIGIN')
  }
  if (!['http:', 'https:'].includes(parsedOrigin.protocol) || parsedOrigin.origin !== origin
    || (env.NODE_ENV === 'production' && parsedOrigin.protocol !== 'https:')) {
    throw new Error('INVALID_ORIGIN')
  }

  const endpoint = env.HYPERFYA_CRM_INTAKE_URL
  const secret = env.HYPERFYA_LEAD_INGEST_SECRET
  const sourceToken = env.HYPERFYA_LEAD_SOURCE_TOKEN
  if (!endpoint || typeof secret !== 'string' || Buffer.byteLength(secret) < 32
    || typeof sourceToken !== 'string' || sourceToken.length < 32 || sourceToken.length > 128) {
    throw new Error('HYPERFYA_CRM_NOT_CONFIGURED')
  }
  let endpointUrl
  try {
    endpointUrl = new URL(endpoint)
  } catch {
    throw new Error('HYPERFYA_CRM_NOT_CONFIGURED')
  }
  if (!['https:', ...(env.NODE_ENV === 'production' ? [] : ['http:'])].includes(endpointUrl.protocol)
    || endpointUrl.username || endpointUrl.password) {
    throw new Error('HYPERFYA_CRM_NOT_CONFIGURED')
  }

  const response = await fetchImpl(endpointUrl.toString(), {
    method: 'POST',
    signal: AbortSignal.timeout(5000),
    headers: {
      Authorization: 'Bearer ' + secret,
      Origin: origin,
      'Idempotency-Key': idempotencyKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      sourceToken,
      firstName: lead.firstName ?? null,
      lastName: lead.lastName ?? null,
      email: lead.email ?? null,
      phone: lead.phone ?? null,
      company: lead.company ?? null,
      serviceRequested: lead.serviceRequested ?? null,
      message: lead.message ?? null,
      consent: true,
      marketingConsent: lead.marketingConsent === true,
      aiProcessingConsent: lead.aiProcessingConsent === true,
    }),
  })
  const result = await response.json().catch(() => null)
  if (response.status === 201 && typeof result?.leadId === 'string') {
    return { ok: true, status: 201, leadId: result.leadId }
  }
  return {
    ok: false,
    status: response.status,
    error: typeof result?.error === 'string' ? result.error : 'LEAD_INTAKE_FAILED',
  }
}
