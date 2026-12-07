import { createHash, createHmac } from 'node:crypto'
import { createClient as createSupabaseClient } from '@supabase/supabase-js'
import { hashPublicClientIp, hashPublicSourceKey, normalizePublicLeadInput } from '@/lib/crm/public-intake-validation.mjs'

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

function createAdminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) throw new Error('PUBLIC_INTAKE_DATABASE_CONFIGURATION_MISSING')
  return createSupabaseClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
  })
}

export async function POST(request: Request) {
  const contentType = request.headers.get('content-type') || ''
  if (!contentType.toLowerCase().includes('application/json')) {
    return json(415, { error: 'application_json_required' })
  }

  let raw: string
  try {
    raw = await request.text()
  } catch {
    return json(400, { error: 'invalid_body' })
  }
  if (new TextEncoder().encode(raw).byteLength > 12_000) return json(413, { error: 'payload_too_large' })

  let body: unknown
  try {
    body = JSON.parse(raw)
  } catch {
    return json(400, { error: 'invalid_json' })
  }

  const parsed = normalizePublicLeadInput(body)
  if (!parsed.ok) return json(400, { error: parsed.error })

  const sourceHash = hashPublicSourceKey(parsed.data.sourceKey)
  const suppliedIp = request.headers.get('cf-connecting-ip')
    || request.headers.get('x-forwarded-for')?.split(',')[0]
    || 'unknown'
  const ipHash = hashPublicClientIp(parsed.data.sourceKey, suppliedIp)

  let admin: ReturnType<typeof createAdminClient>
  try {
    admin = createAdminClient()
  } catch {
    return json(503, { error: 'lead_intake_unavailable' })
  }

  const { data, error } = await admin.rpc('create_public_workspace_lead', {
    p_source_key_hash: sourceHash,
    p_request_id: parsed.data.requestId,
    p_ip_hash: ipHash,
    p_first_name: parsed.data.firstName,
    p_last_name: parsed.data.lastName,
    p_email: parsed.data.email,
    p_phone: parsed.data.phone,
    p_company: parsed.data.company,
    p_service_requested: parsed.data.serviceRequested,
    p_message: parsed.data.message,
    p_email_service_response_consent: parsed.data.emailServiceResponseConsent,
    p_email_marketing_consent: parsed.data.emailMarketingConsent,
  })

  if (error) {
    console.error('[public-lead-intake] Request rejected', { code: error.code })
    if (error.code === '42501') return json(401, { error: 'invalid_or_disabled_source' })
    if (error.code === '22023' || error.code === '23514') return json(400, { error: 'invalid_lead' })
    return json(503, { error: 'lead_intake_unavailable' })
  }

  const result = Array.isArray(data) ? data[0] : null
  if (!result) return json(503, { error: 'lead_intake_unavailable' })
  if (result.result_rate_limited) return json(429, { error: 'rate_limited' })
  if (typeof result.result_lead_id !== 'string' || typeof result.result_workspace_id !== 'string') {
    return json(503, { error: 'lead_intake_unavailable' })
  }

  return json(result.result_duplicate ? 200 : 201, {
    leadId: result.result_lead_id,
    workspaceId: result.result_workspace_id,
    duplicate: Boolean(result.result_duplicate),
  })
}
