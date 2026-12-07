import { createHash, createHmac } from 'node:crypto'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const PHONE = /^[+0-9().\-\s]{7,40}$/

function text(value, max) {
  if (value === undefined || value === null) return { value: null }
  if (typeof value !== 'string') return { error: 'invalid_text' }
  const normalized = value.trim()
  if (normalized.length > max) return { error: 'text_too_long' }
  return { value: normalized || null }
}

export function normalizePublicLeadInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, error: 'invalid_body' }
  if (typeof input.sourceKey !== 'string' || input.sourceKey.length < 40 || input.sourceKey.length > 200) {
    return { ok: false, error: 'invalid_source_key' }
  }
  if (typeof input.requestId !== 'string' || !UUID.test(input.requestId)) return { ok: false, error: 'invalid_request_id' }
  if (typeof input.emailServiceResponseConsent !== 'boolean') return { ok: false, error: 'consent_required' }
  if (input.emailMarketingConsent !== undefined && typeof input.emailMarketingConsent !== 'boolean') {
    return { ok: false, error: 'invalid_marketing_consent' }
  }

  const firstName = text(input.firstName, 80)
  const lastName = text(input.lastName, 80)
  const emailText = text(input.email, 320)
  const phoneText = text(input.phone, 40)
  const company = text(input.company, 160)
  const serviceRequested = text(input.serviceRequested, 160)
  const message = text(input.message, 5000)
  const fields = [firstName, lastName, emailText, phoneText, company, serviceRequested, message]
  const failure = fields.find((field) => field.error)
  if (failure) return { ok: false, error: failure.error }

  const email = emailText.value?.toLowerCase() ?? null
  const phone = phoneText.value
  if (!email && !phone) return { ok: false, error: 'contact_required' }
  if (email && !EMAIL.test(email)) return { ok: false, error: 'invalid_email' }
  if (phone && !PHONE.test(phone)) return { ok: false, error: 'invalid_phone' }

  return {
    ok: true,
    data: {
      sourceKey: input.sourceKey,
      requestId: input.requestId,
      firstName: firstName.value,
      lastName: lastName.value,
      email,
      phone,
      company: company.value,
      serviceRequested: serviceRequested.value,
      message: message.value,
      emailServiceResponseConsent: input.emailServiceResponseConsent,
      emailMarketingConsent: input.emailMarketingConsent ?? false,
    },
  }
}

export function hashPublicSourceKey(sourceKey) {
  return createHash('sha256').update(sourceKey, 'utf8').digest('hex')
}

export function hashPublicClientIp(sourceKey, ipAddress) {
  const normalizedIp = typeof ipAddress === 'string' && ipAddress.trim() ? ipAddress.trim().slice(0, 128) : 'unknown'
  return createHmac('sha256', sourceKey).update(normalizedIp, 'utf8').digest('hex')
}
