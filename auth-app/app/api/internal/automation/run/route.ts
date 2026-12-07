import { timingSafeEqual } from 'node:crypto'
import { createClient as createSupabaseClient } from '@supabase/supabase-js'
import { renderMessageTemplate } from '@/lib/automation/message-template.mjs'

export const dynamic = 'force-dynamic'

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

function constantTimeSecretMatch(expected: string, supplied: string) {
  const expectedBytes = Buffer.from(expected)
  const suppliedBytes = Buffer.from(supplied)
  if (expectedBytes.length === 0 || expectedBytes.length !== suppliedBytes.length) return false
  return timingSafeEqual(expectedBytes, suppliedBytes)
}

function createAdminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) throw new Error('AUTOMATION_DATABASE_CONFIGURATION_MISSING')
  return createSupabaseClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
  })
}

async function complete(admin: ReturnType<typeof createAdminClient>, job: Record<string, any>, result: Record<string, unknown>) {
  const { data, error } = await admin.rpc('complete_automation_job', {
    p_workspace_id: job.workspace_id,
    p_job_id: job.id,
    p_result: result,
  })
  if (error || data !== true) throw new Error('AUTOMATION_JOB_COMPLETION_FAILED')
}

async function processResponseDraft(admin: ReturnType<typeof createAdminClient>, job: Record<string, any>) {
  const { data: lead, error: leadError } = await admin.from('leads')
    .select('id,workspace_id,first_name,email,service_requested')
    .eq('workspace_id', job.workspace_id)
    .eq('id', job.lead_id)
    .maybeSingle()
  if (leadError) throw new Error('LEAD_LOOKUP_FAILED')
  if (!lead) {
    await complete(admin, job, { status: 'skipped', reason: 'LEAD_NOT_FOUND' })
    return 'skipped'
  }
  if (!lead.email) {
    await complete(admin, job, { status: 'skipped', reason: 'NO_EMAIL_CONTACT' })
    return 'skipped'
  }

  const { data: consent, error: consentError } = await admin.from('lead_consents')
    .select('granted')
    .eq('workspace_id', job.workspace_id)
    .eq('lead_id', job.lead_id)
    .eq('channel', 'email')
    .eq('purpose', 'service_response')
    .order('captured_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (consentError) throw new Error('CONSENT_LOOKUP_FAILED')
  if (!consent?.granted) {
    await complete(admin, job, { status: 'skipped', reason: 'SERVICE_RESPONSE_CONSENT_NOT_GRANTED' })
    return 'skipped'
  }

  const [{ data: workspace, error: workspaceError }, { data: template, error: templateError }] = await Promise.all([
    admin.from('workspaces').select('name').eq('id', job.workspace_id).maybeSingle(),
    admin.from('message_templates').select('id,subject,body,requires_approval')
      .eq('workspace_id', job.workspace_id)
      .eq('channel', 'email')
      .eq('purpose', 'service_response')
      .eq('status', 'active')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
  ])
  if (workspaceError) throw new Error('WORKSPACE_LOOKUP_FAILED')
  if (templateError) throw new Error('MESSAGE_TEMPLATE_LOOKUP_FAILED')
  if (!template) {
    await complete(admin, job, { status: 'skipped', reason: 'NO_ACTIVE_RESPONSE_TEMPLATE' })
    return 'skipped'
  }

  const rendered = renderMessageTemplate(template, lead, workspace || { name: 'our team' })
  const { data: existing, error: existingError } = await admin.from('message_deliveries')
    .select('id')
    .eq('workspace_id', job.workspace_id)
    .eq('idempotency_key', job.id)
    .maybeSingle()
  if (existingError) throw new Error('MESSAGE_IDEMPOTENCY_LOOKUP_FAILED')

  let deliveryId = existing?.id
  if (!deliveryId) {
    const { data: delivery, error: deliveryError } = await admin.from('message_deliveries')
      .insert({
        workspace_id: job.workspace_id,
        lead_id: job.lead_id,
        job_id: job.id,
        channel: 'email',
        purpose: 'service_response',
        recipient: lead.email,
        subject: rendered.subject,
        body: rendered.body,
        status: 'pending_approval',
        idempotency_key: job.id,
      })
      .select('id')
      .single()
    if (deliveryError) {
      if (deliveryError.code === '23505') {
        const { data: duplicate } = await admin.from('message_deliveries')
          .select('id')
          .eq('workspace_id', job.workspace_id)
          .eq('idempotency_key', job.id)
          .maybeSingle()
        deliveryId = duplicate?.id
      } else {
        throw new Error('MESSAGE_DRAFT_CREATION_FAILED')
      }
    } else {
      deliveryId = delivery?.id
    }
  }

  if (!deliveryId) throw new Error('MESSAGE_DRAFT_CREATION_FAILED')
  await complete(admin, job, {
    status: 'pending_approval',
    delivery_id: deliveryId,
    approval_required: true,
  })
  return 'pending_approval'
}

export async function POST(request: Request) {
  const secret = process.env.HYPERFYA_AUTOMATION_WORKER_SECRET
  if (!secret) return json(503, { error: 'automation_worker_not_configured' })

  const authorization = request.headers.get('authorization') || ''
  const supplied = authorization.startsWith('Bearer ') ? authorization.slice(7) : ''
  if (!constantTimeSecretMatch(secret, supplied)) return json(401, { error: 'unauthorized' })

  let body: unknown = {}
  try {
    const raw = await request.text()
    if (raw) body = JSON.parse(raw)
  } catch {
    return json(400, { error: 'invalid_json' })
  }
  const limit = body && typeof body === 'object' && !Array.isArray(body) && 'limit' in body
    ? Number((body as { limit: unknown }).limit)
    : 10
  if (!Number.isInteger(limit) || limit < 1 || limit > 10) return json(400, { error: 'invalid_limit' })

  let admin: ReturnType<typeof createAdminClient>
  try {
    admin = createAdminClient()
  } catch {
    return json(503, { error: 'automation_database_unavailable' })
  }

  const { data: jobs, error } = await admin.rpc('claim_automation_jobs', { p_limit: limit })
  if (error) {
    console.error('[automation] Job claim failed', { code: error.code })
    return json(503, { error: 'automation_queue_unavailable' })
  }

  const result = { claimed: jobs?.length || 0, drafted: 0, skipped: 0, failed: 0 }
  for (const job of jobs || []) {
    try {
      if (job.job_type !== 'response_draft') {
        await complete(admin, job, { status: 'skipped', reason: 'UNSUPPORTED_JOB_TYPE' })
        result.skipped += 1
        continue
      }
      const outcome = await processResponseDraft(admin, job)
      if (outcome === 'pending_approval') result.drafted += 1
      else result.skipped += 1
    } catch {
      const retryDelay = Math.min(3600, 30 * (2 ** Math.max(0, Number(job.attempts || 1) - 1)))
      const { error: failError } = await admin.rpc('fail_automation_job', {
        p_workspace_id: job.workspace_id,
        p_job_id: job.id,
        p_error_code: 'AUTOMATION_PROCESSING_FAILED',
        p_retry_delay_seconds: retryDelay,
      })
      if (failError) console.error('[automation] Job failure state could not be persisted', { code: failError.code })
      result.failed += 1
    }
  }

  return json(200, result)
}
