import { constantTimeSecretMatch, hashSourceToken, isValidIdempotencyKey } from '@/lib/intake/security.mjs'
import { createClient as createSupabaseClient } from '@supabase/supabase-js'
import { isUuid, normalizeLeadContact } from '@/lib/crm/validation.mjs'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

function json(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store, max-age=0',
      'x-content-type-options': 'nosniff',
    },
  })
}


export async function POST(request: Request) {
  const expectedSecret = process.env.HYPERFYA_LEAD_INGEST_SECRET
  if (!expectedSecret) return json(503, { error: 'lead_intake_not_configured' })
  const authorization = request.headers.get('authorization') || ''
  const suppliedSecret = authorization.startsWith('Bearer ') ? authorization.slice(7) : ''
  if (!constantTimeSecretMatch(expectedSecret, suppliedSecret)) return json(401, { error: 'unauthorized' })

  const origin = request.headers.get('origin')
  if (!origin || origin.length > 255) return json(400, { error: 'origin_required' })

  const idempotencyKey = request.headers.get('idempotency-key') || ''
  if (!isValidIdempotencyKey(idempotencyKey)) return json(400, { error: 'idempotency_key_required' })

  const contentType = request.headers.get('content-type') || ''
  if (!contentType.toLowerCase().includes('application/json')) return json(415, { error: 'application_json_required' })

  let rawBody: string
  try { rawBody = await request.text() } catch { return json(400, { error: 'invalid_body' }) }
  if (new TextEncoder().encode(rawBody).byteLength > 12_000) return json(413, { error: 'payload_too_large' })

  let body: unknown
  try { body = JSON.parse(rawBody) } catch { return json(400, { error: 'invalid_json' }) }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return json(400, { error: 'invalid_body' })
  const input = body as Record<string, unknown>
  const sourceKeyHash = hashSourceToken(input.sourceToken)
  if (!sourceKeyHash) return json(400, { error: 'invalid_source_token' })
  if (input.consent !== true) return json(400, { error: 'service_response_consent_required' })
  if (input.marketingConsent !== undefined && typeof input.marketingConsent !== 'boolean') {
    return json(400, { error: 'invalid_marketing_consent' })
  }
  if (input.marketingConsentRevoked !== undefined && typeof input.marketingConsentRevoked !== 'boolean') {
    return json(400, { error: 'invalid_marketing_consent_revocation' })
  }
  if (input.marketingConsentRevoked === true && input.marketingConsent !== false) {
    return json(400, { error: 'marketing_consent_revocation_requires_false_consent' })
  }
  if (input.aiProcessingConsent !== undefined && typeof input.aiProcessingConsent !== 'boolean') {
    return json(400, { error: 'invalid_ai_processing_consent' })
  }

  const contact = normalizeLeadContact(input)
  if (!contact.ok) return json(400, { error: contact.error })

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!supabaseUrl || !serviceRoleKey) return json(503, { error: 'lead_intake_unavailable' })

  const admin = createSupabaseClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
  })
  const { data, error } = await admin.rpc('create_integrated_workspace_lead', {
    p_source_key_hash: sourceKeyHash,
    p_idempotency_key: idempotencyKey,
    p_origin: origin,
    p_first_name: contact.data.firstName,
    p_last_name: contact.data.lastName,
    p_email: contact.data.email,
    p_phone: contact.data.phone,
    p_company: contact.data.company,
    p_service_requested: contact.data.serviceRequested,
    p_message: contact.data.message,
    p_service_consent: true,
    p_marketing_consent: input.marketingConsent === true,
    p_marketing_consent_revoked: input.marketingConsentRevoked === true,
    p_ai_processing_consent: input.aiProcessingConsent === true,
  })
  if (error) {
    console.error('[intake] Integrated lead capture failed', { code: error.code })
    if (error.code === '42501') return json(403, { error: 'intake_source_unavailable' })
    if (error.code === '22023') return json(400, { error: 'invalid_lead' })
    return json(500, { error: 'lead_intake_unavailable' })
  }
  if (data === null) return json(429, { error: 'source_rate_limit_exceeded' })
  if (typeof data !== 'string' || !isUuid(data)) return json(500, { error: 'lead_intake_unavailable' })
  return json(201, { leadId: data })
}
