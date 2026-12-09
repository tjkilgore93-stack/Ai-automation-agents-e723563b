import { timingSafeEqual } from 'node:crypto'
import { createClient as createSupabaseClient } from '@supabase/supabase-js'
import { renderMessageTemplate } from '@/lib/automation/message-template.mjs'
import { constantTimeSecretMatch } from '@/lib/intake/security.mjs'
import { parseAutomationJobLimit } from '@/lib/automation/worker-limit.mjs'
import { AI_QUALIFICATION_PROMPT_VERSION, buildQualificationInput, buildQualificationRequest, parseQualificationOutput } from '@/lib/ai/qualification.mjs'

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

async function releaseAiUsageSlot(admin: ReturnType<typeof createAdminClient>, job: Record<string, any>) {
  const { error } = await admin.rpc('release_lead_ai_usage_slot_for_job', {
    p_workspace_id: job.workspace_id,
    p_job_id: job.id,
    p_attempt_number: job.attempts,
  })
  if (error) throw new Error('AI_USAGE_SLOT_RELEASE_FAILED')
}

async function processQualificationSummary(admin: ReturnType<typeof createAdminClient>, job: Record<string, any>) {
  const { data: lead, error: leadError } = await admin.from('leads')
    .select('status,first_name,last_name,service_requested,message')
    .eq('workspace_id', job.workspace_id)
    .eq('id', job.lead_id)
    .maybeSingle()
  if (leadError) throw new Error('AI_LEAD_LOOKUP_FAILED')
  if (!lead) {
    await complete(admin, job, { status: 'skipped', reason: 'LEAD_NOT_FOUND' })
    return 'skipped'
  }
  if (['booked', 'won', 'lost', 'disqualified'].includes(lead.status)) {
    await complete(admin, job, { status: 'skipped', reason: 'LEAD_NO_LONGER_OPEN' })
    return 'skipped'
  }

  const { data: consent, error: consentError } = await admin.from('lead_consents')
    .select('id,granted,channel')
    .eq('workspace_id', job.workspace_id)
    .eq('lead_id', job.lead_id)
    .eq('purpose', 'ai_processing')
    .order('captured_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (consentError) throw new Error('AI_CONSENT_LOOKUP_FAILED')
  if (!consent?.granted || !['email', 'phone', 'sms'].includes(consent.channel)) {
    await complete(admin, job, { status: 'skipped', reason: 'AI_PROCESSING_CONSENT_NOT_GRANTED' })
    return 'skipped'
  }

  const qualificationInput = buildQualificationInput(lead)
  if (!qualificationInput) {
    await complete(admin, job, { status: 'skipped', reason: 'NO_QUALIFICATION_TEXT' })
    return 'skipped'
  }

  const apiKey = process.env.OPENAI_API_KEY
  if (!apiKey) throw new Error('AI_PROVIDER_NOT_CONFIGURED')
  const model = process.env.HYPERFYA_AI_MODEL || 'gpt-6.2-sol'
  const dailyLimit = Number(process.env.HYPERFYA_AI_DAILY_LIMIT || '50')
  if (!Number.isInteger(dailyLimit) || dailyLimit < 1 || dailyLimit > 1000) {
    throw new Error('AI_DAILY_LIMIT_CONFIGURATION_INVALID')
  }
  const { data: usageSlot, error: usageError } = await admin.rpc('claim_lead_ai_usage_slot_for_job', {
    p_workspace_id: job.workspace_id,
    p_job_id: job.id,
    p_attempt_number: job.attempts,
    p_daily_limit: dailyLimit,
  })
  if (usageError) throw new Error('AI_DAILY_LIMIT_CHECK_FAILED')
  if (usageSlot !== true) {
    await complete(admin, job, { status: 'skipped', reason: 'AI_DAILY_LIMIT_REACHED', daily_limit: dailyLimit })
    return 'skipped'
  }

  // Re-read the purpose-wide consent immediately before disclosing lead text
  // to the provider. A changed consent row invalidates this queued job; a new
  // grant creates its own job through the consent trigger.
  const { data: currentConsent, error: currentConsentError } = await admin.from('lead_consents')
    .select('id,granted,channel')
    .eq('workspace_id', job.workspace_id)
    .eq('lead_id', job.lead_id)
    .eq('purpose', 'ai_processing')
    .order('captured_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (currentConsentError) {
    await releaseAiUsageSlot(admin, job)
    throw new Error('AI_CONSENT_RECHECK_FAILED')
  }
  if (!currentConsent?.granted
    || currentConsent.id !== consent.id
    || !['email', 'phone', 'sms'].includes(currentConsent.channel)) {
    await releaseAiUsageSlot(admin, job)
    await complete(admin, job, { status: 'skipped', reason: 'AI_PROCESSING_CONSENT_CHANGED_BEFORE_PROVIDER_REQUEST' })
    return 'skipped'
  }

  const { data: authorizationRows, error: authorizationError } = await admin.rpc('authorize_lead_ai_processing', {
    p_workspace_id: job.workspace_id,
    p_lead_id: job.lead_id,
    p_job_id: job.id,
    p_attempt_number: job.attempts,
    p_model: model,
  })
  if (authorizationError) {
    if (authorizationError.code === '42501') {
      await releaseAiUsageSlot(admin, job)
      await complete(admin, job, { status: 'skipped', reason: 'AI_PROCESSING_CONSENT_NOT_GRANTED' })
      return 'skipped'
    }
    await releaseAiUsageSlot(admin, job)
    throw new Error('AI_PROCESSING_AUTHORIZATION_FAILED')
  }
  const authorization = Array.isArray(authorizationRows) ? authorizationRows[0] : authorizationRows
  if (!authorization || !['email', 'phone', 'sms'].includes(authorization.authorized_channel)) {
    await releaseAiUsageSlot(admin, job)
    throw new Error('AI_PROCESSING_AUTHORIZATION_FAILED')
  }

  const response = await fetch('https://api.openai.com/v1/responses', {
    method: 'POST',
    signal: AbortSignal.timeout(20000),
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(buildQualificationRequest(model, qualificationInput)),
  })
  if (!response.ok) throw new Error('AI_PROVIDER_REQUEST_FAILED')
  const providerResponse = await response.json()
  if (providerResponse?.status !== 'completed') throw new Error('AI_PROVIDER_RESPONSE_INCOMPLETE')
  const assessment = parseQualificationOutput(providerResponse)

  const { data: assessmentId, error: saveError } = await admin.rpc('save_lead_ai_assessment', {
    p_workspace_id: job.workspace_id,
    p_lead_id: job.lead_id,
    p_channel: authorization.authorized_channel,
    p_model: model,
    p_prompt_version: AI_QUALIFICATION_PROMPT_VERSION,
    p_input_hash: qualificationInput.input_hash,
    p_summary: assessment.summary,
    p_service_category: assessment.service_category,
    p_urgency: assessment.urgency,
    p_confidence: assessment.confidence,
    p_qualification_questions: assessment.qualification_questions,
    p_recommended_next_action: assessment.recommended_next_action,
    p_response_draft: assessment.response_draft,
    p_safety_escalation: assessment.safety_escalation,
  })
  if (saveError) {
    if (saveError.code === '42501') {
      const { error: revokedRunError } = await admin.from('lead_ai_processing_runs')
        .update({ status: 'revoked_during_processing', completed_at: new Date().toISOString() })
        .eq('workspace_id', job.workspace_id)
        .eq('job_id', job.id)
        .eq('attempt_number', job.attempts)
        .in('status', ['started', 'revoked_during_processing'])
      if (revokedRunError) throw new Error('AI_PROCESSING_RUN_REVOCATION_FAILED')
      await complete(admin, job, { status: 'skipped', reason: 'AI_PROCESSING_CONSENT_REVOKED' })
      return 'skipped'
    }
    throw new Error('AI_ASSESSMENT_SAVE_FAILED')
  }
  if (typeof assessmentId !== 'string') throw new Error('AI_ASSESSMENT_SAVE_FAILED')

  const { error: processingRunError } = await admin.from('lead_ai_processing_runs')
    .update({ status: 'completed', completed_at: new Date().toISOString() })
    .eq('workspace_id', job.workspace_id)
    .eq('job_id', job.id)
    .eq('attempt_number', job.attempts)
    .eq('status', 'started')
  if (processingRunError) throw new Error('AI_PROCESSING_RUN_COMPLETION_FAILED')

  await complete(admin, job, {
    status: 'assessed',
    assessment_id: assessmentId,
    urgency: assessment.urgency,
    safety_escalation: assessment.safety_escalation,
    model,
  })
  return 'assessed'
}

async function processApprovedMessage(admin: ReturnType<typeof createAdminClient>, job: Record<string, any>) {
  const deliveryId = job.payload?.delivery_id
  if (typeof deliveryId !== 'string') {
    await complete(admin, job, { status: 'skipped', reason: 'DELIVERY_ID_MISSING' })
    return 'skipped'
  }

  const { data: delivery, error: deliveryError } = await admin.from('message_deliveries')
    .select('id,workspace_id,lead_id,channel,purpose,recipient,subject,body,status')
    .eq('workspace_id', job.workspace_id)
    .eq('id', deliveryId)
    .maybeSingle()
  if (deliveryError) throw new Error('MESSAGE_DELIVERY_LOOKUP_FAILED')
  if (!delivery || ['sent', 'cancelled', 'failed'].includes(delivery.status)) {
    await complete(admin, job, { status: 'skipped', reason: 'DELIVERY_NOT_SENDABLE' })
    return 'skipped'
  }
  if (!['approved', 'sending'].includes(delivery.status)) {
    await complete(admin, job, { status: 'skipped', reason: 'DELIVERY_NOT_APPROVED' })
    return 'skipped'
  }

  const { data: consent, error: consentError } = await admin.from('lead_consents')
    .select('granted')
    .eq('workspace_id', job.workspace_id)
    .eq('lead_id', delivery.lead_id)
    .eq('channel', delivery.channel)
    .eq('purpose', delivery.purpose)
    .order('captured_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (consentError) throw new Error('CONSENT_LOOKUP_FAILED')
  if (!consent?.granted) {
    const { error: cancelError } = await admin.from('message_deliveries')
      .update({ status: 'cancelled', failure_reason: 'CONSENT_NOT_GRANTED' })
      .eq('workspace_id', job.workspace_id)
      .eq('id', delivery.id)
    if (cancelError) throw new Error('MESSAGE_CANCELLATION_FAILED')
    await complete(admin, job, { status: 'skipped', reason: 'CONSENT_NOT_GRANTED' })
    return 'skipped'
  }

  if (delivery.channel !== 'email') {
    const { error: channelError } = await admin.from('message_deliveries')
      .update({ status: 'failed', failure_reason: 'UNSUPPORTED_CHANNEL' })
      .eq('workspace_id', job.workspace_id)
      .eq('id', delivery.id)
    if (channelError) throw new Error('MESSAGE_FAILURE_STATE_FAILED')
    await complete(admin, job, { status: 'failed', reason: 'UNSUPPORTED_CHANNEL' })
    return 'failed'
  }

  const resendKey = process.env.RESEND_API_KEY
  const fromEmail = process.env.RESEND_FROM_EMAIL
  if (!resendKey || !fromEmail) throw new Error('RESEND_CONFIGURATION_MISSING')

  const { data: sendingRow, error: sendingError } = await admin.from('message_deliveries')
    .update({ status: 'sending', failure_reason: null })
    .eq('workspace_id', job.workspace_id)
    .eq('id', delivery.id)
    .in('status', ['approved', 'sending'])
    .select('id')
    .maybeSingle()
  if (sendingError) throw new Error('MESSAGE_SENDING_STATE_FAILED')
  if (!sendingRow) {
    await complete(admin, job, { status: 'skipped', reason: 'DELIVERY_STATE_CHANGED' })
    return 'skipped'
  }

  const { data: finalConsent, error: finalConsentError } = await admin.from('lead_consents')
    .select('granted')
    .eq('workspace_id', job.workspace_id)
    .eq('lead_id', delivery.lead_id)
    .eq('channel', delivery.channel)
    .eq('purpose', delivery.purpose)
    .order('captured_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (finalConsentError) throw new Error('FINAL_CONSENT_LOOKUP_FAILED')
  if (!finalConsent?.granted) {
    const { error: cancelError } = await admin.from('message_deliveries')
      .update({ status: 'cancelled', failure_reason: 'CONSENT_NOT_GRANTED' })
      .eq('workspace_id', job.workspace_id)
      .eq('id', delivery.id)
      .eq('status', 'sending')
    if (cancelError) throw new Error('MESSAGE_CANCELLATION_FAILED')
    await complete(admin, job, { status: 'skipped', reason: 'CONSENT_NOT_GRANTED' })
    return 'skipped'
  }

  const { data: finalDeliveryState, error: finalDeliveryError } = await admin.from('message_deliveries')
    .select('status')
    .eq('workspace_id', job.workspace_id)
    .eq('id', delivery.id)
    .maybeSingle()
  if (finalDeliveryError) throw new Error('FINAL_DELIVERY_STATE_LOOKUP_FAILED')
  if (finalDeliveryState?.status !== 'sending') {
    await complete(admin, job, { status: 'skipped', reason: 'DELIVERY_CANCELLED_BEFORE_SEND' })
    return 'skipped'
  }

  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    signal: AbortSignal.timeout(15000),
    headers: {
      Authorization: `Bearer ${resendKey}`,
      'Content-Type': 'application/json',
      'Idempotency-Key': `hyperfya-delivery:${delivery.id}`,
    },
    body: JSON.stringify({
      from: fromEmail,
      to: [delivery.recipient],
      subject: delivery.subject || 'We received your request',
      text: delivery.body,
    }),
  })

  if (!response.ok) {
    if (response.status === 409 || response.status === 429 || response.status >= 500) {
      throw new Error('RESEND_RETRYABLE_FAILURE')
    }
    const { error: rejectedError } = await admin.from('message_deliveries')
      .update({ status: 'failed', failure_reason: 'RESEND_REJECTED_' + response.status })
      .eq('workspace_id', job.workspace_id)
      .eq('id', delivery.id)
    if (rejectedError) throw new Error('MESSAGE_FAILURE_STATE_FAILED')
    await complete(admin, job, { status: 'failed', reason: 'RESEND_REJECTED', provider_status: response.status })
    return 'failed'
  }

  const providerResult = await response.json() as { id?: unknown }
  if (typeof providerResult.id !== 'string' || !providerResult.id) {
    throw new Error('RESEND_RESPONSE_INVALID')
  }

  const { error: sentError } = await admin.from('message_deliveries')
    .update({
      status: 'sent',
      provider: 'resend',
      provider_message_id: providerResult.id,
      sent_at: new Date().toISOString(),
      failure_reason: null,
    })
    .eq('workspace_id', job.workspace_id)
    .eq('id', delivery.id)
  if (sentError) throw new Error('MESSAGE_SENT_STATE_FAILED')

  await complete(admin, job, { status: 'sent', provider: 'resend', provider_message_id: providerResult.id })
  return 'sent'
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

  const templateName = typeof job.payload?.template_name === 'string'
    ? job.payload.template_name
    : job.job_type === 'followup_draft' ? 'Default follow-up' : 'Default lead response'
  const [{ data: workspace, error: workspaceError }, { data: template, error: templateError }] = await Promise.all([
    admin.from('workspaces').select('name').eq('id', job.workspace_id).maybeSingle(),
    admin.from('message_templates').select('id,subject,body,requires_approval')
      .eq('workspace_id', job.workspace_id)
      .eq('name', templateName)
      .eq('channel', 'email')
      .eq('purpose', 'service_response')
      .eq('status', 'active')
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
  const limit = parseAutomationJobLimit(body)
  if (limit === null) return json(400, { error: 'invalid_limit' })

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

  const result = { claimed: jobs?.length || 0, drafted: 0, assessed: 0, sent: 0, skipped: 0, failed: 0 }
  for (const job of jobs || []) {
    try {
      if (job.job_type === 'response_draft' || job.job_type === 'followup_draft') {
        const outcome = await processResponseDraft(admin, job)
        if (outcome === 'pending_approval') result.drafted += 1
        else result.skipped += 1
        continue
      }
      if (job.job_type === 'qualification_summary') {
        const outcome = await processQualificationSummary(admin, job)
        if (outcome === 'assessed') result.assessed += 1
        else result.skipped += 1
        continue
      }
      if (job.job_type === 'send_approved_message') {
        const outcome = await processApprovedMessage(admin, job)
        if (outcome === 'sent') result.sent += 1
        else if (outcome === 'failed') result.failed += 1
        else result.skipped += 1
        continue
      }
      await complete(admin, job, { status: 'skipped', reason: 'UNSUPPORTED_JOB_TYPE' })
      result.skipped += 1
    } catch {
      if (job.job_type === 'qualification_summary') {
        const { error: processingRunError } = await admin.from('lead_ai_processing_runs')
          .update({ status: 'failed', completed_at: new Date().toISOString() })
          .eq('workspace_id', job.workspace_id)
          .eq('job_id', job.id)
          .eq('attempt_number', job.attempts)
          .eq('status', 'started')
        if (processingRunError) {
          console.error('[automation] AI processing run failure state could not be persisted', { code: processingRunError.code })
        }
      }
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
