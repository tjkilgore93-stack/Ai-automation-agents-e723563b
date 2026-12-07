const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const PHONE = /^[+0-9().\-\s]{7,40}$/

function optionalText(value, maxLength) {
  if (value === undefined || value === null) return { value: null }
  if (typeof value !== 'string') return { error: 'invalid_text' }
  const normalized = value.trim()
  if (normalized.length > maxLength) return { error: 'text_too_long' }
  return { value: normalized || null }
}

export function isUuid(value) {
  return typeof value === 'string' && UUID.test(value)
}

/**
 * Normalize only fields that the CRM create endpoint is allowed to accept.
 * Status, priority, creator, and assignment are deliberately server-controlled.
 */
export function normalizeLeadContact(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, error: 'invalid_body' }
  }

  const firstName = optionalText(input.firstName, 80)
  const lastName = optionalText(input.lastName, 80)
  const emailText = optionalText(input.email, 320)
  const phoneText = optionalText(input.phone, 40)
  const company = optionalText(input.company, 160)
  const serviceRequested = optionalText(input.serviceRequested, 160)
  const message = optionalText(input.message, 5000)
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
      firstName: firstName.value,
      lastName: lastName.value,
      email,
      phone,
      company: company.value,
      serviceRequested: serviceRequested.value,
      message: message.value,
    },
  }
}

export function normalizeLeadInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, error: 'invalid_body' }
  }
  if (!isUuid(input.workspaceId)) return { ok: false, error: 'invalid_workspace' }
  if (input.sourceId !== undefined && input.sourceId !== null && !isUuid(input.sourceId)) {
    return { ok: false, error: 'invalid_source' }
  }
  const contact = normalizeLeadContact(input)
  if (!contact.ok) return contact
  return {
    ok: true,
    data: {
      workspaceId: input.workspaceId,
      sourceId: input.sourceId ?? null,
      ...contact.data,
    },
  }
}
export function parseLeadListQuery(searchParams) {
  const status = searchParams.get('status')
  const allowedStatuses = new Set(['new', 'contacted', 'qualified', 'booked', 'won', 'lost', 'disqualified'])
  if (status && !allowedStatuses.has(status)) return { ok: false, error: 'invalid_status' }

  const limitRaw = searchParams.get('limit')
  const offsetRaw = searchParams.get('offset')
  const limit = limitRaw === null ? 25 : Number(limitRaw)
  const offset = offsetRaw === null ? 0 : Number(offsetRaw)
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) return { ok: false, error: 'invalid_limit' }
  if (!Number.isInteger(offset) || offset < 0 || offset > 10000) return { ok: false, error: 'invalid_offset' }

  return { ok: true, data: { status, limit, offset } }
}
