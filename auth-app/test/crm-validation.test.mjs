import test from 'node:test'
import assert from 'node:assert/strict'
import { isUuid, normalizeLeadContact, normalizeLeadInput, parseLeadListQuery } from '../lib/crm/validation.mjs'

const workspaceId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const sourceId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'

test('normalizes an email lead and ignores client-controlled pipeline fields', () => {
  const result = normalizeLeadInput({
    workspaceId,
    sourceId,
    firstName: '  Alex ',
    email: ' ALEX@EXAMPLE.COM ',
    status: 'won',
    priority: 'urgent',
    createdBy: 'forged-user-id',
    assignedToUserId: 'forged-user-id',
  })
  assert.equal(result.ok, true)
  assert.deepEqual(result.data, {
    workspaceId,
    sourceId,
    firstName: 'Alex',
    lastName: null,
    email: 'alex@example.com',
    phone: null,
    company: null,
    serviceRequested: null,
    message: null,
  })
})

test('accepts a phone-only lead but requires at least one valid contact method', () => {
  const accepted = normalizeLeadInput({ workspaceId, phone: '+1 (423) 555-0100' })
  assert.equal(accepted.ok, true)
  assert.equal(accepted.data.phone, '+1 (423) 555-0100')
  assert.deepEqual(normalizeLeadInput({ workspaceId, firstName: 'No contact' }), {
    ok: false,
    error: 'contact_required',
  })
})

test('rejects malformed workspace and source identifiers', () => {
  assert.equal(isUuid(workspaceId), true)
  assert.equal(isUuid('not-a-uuid'), false)
  assert.deepEqual(normalizeLeadInput({ workspaceId: 'not-a-uuid' }), {
    ok: false,
    error: 'invalid_workspace',
  })
  assert.deepEqual(normalizeLeadInput({ workspaceId, sourceId: 'not-a-uuid', email: 'a@b.com' }), {
    ok: false,
    error: 'invalid_source',
  })
})

test('rejects invalid email, phone, and oversized text', () => {
  assert.equal(normalizeLeadInput({ workspaceId, email: 'bad-email' }).error, 'invalid_email')
  assert.equal(normalizeLeadInput({ workspaceId, phone: 'abc-def-gh' }).error, 'invalid_phone')
  assert.equal(normalizeLeadInput({ workspaceId, email: 'a@b.com', message: 'x'.repeat(5001) }).error, 'text_too_long')
})

test('rejects non-object request bodies', () => {
  assert.equal(normalizeLeadInput(null).error, 'invalid_body')
  assert.equal(normalizeLeadInput([]).error, 'invalid_body')
})

test('validates bounded lead list filters and pagination', () => {
  assert.deepEqual(parseLeadListQuery(new URLSearchParams('status=new&limit=10&offset=20')), {
    ok: true,
    data: { status: 'new', limit: 10, offset: 20 },
  })
  assert.equal(parseLeadListQuery(new URLSearchParams('status=admin')).error, 'invalid_status')
  assert.equal(parseLeadListQuery(new URLSearchParams('limit=101')).error, 'invalid_limit')
  assert.equal(parseLeadListQuery(new URLSearchParams('offset=-1')).error, 'invalid_offset')
})

test('normalizes website contact fields without trusting a client workspace id', () => {
  const result = normalizeLeadContact({
    firstName: ' Jamie ',
    email: ' JAMIE@EXAMPLE.COM ',
    consent: true,
    workspaceId: 'forged-workspace',
  })
  assert.equal(result.ok, true)
  assert.deepEqual(result.data, {
    firstName: 'Jamie',
    lastName: null,
    email: 'jamie@example.com',
    phone: null,
    company: null,
    serviceRequested: null,
    message: null,
  })
})
