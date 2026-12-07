import test from 'node:test'
import assert from 'node:assert/strict'
import { renderMessageTemplate } from '../lib/automation/message-template.mjs'

test('renders known lead and workspace placeholders', () => {
  const result = renderMessageTemplate(
    { subject: 'Thanks, {{first_name}}', body: 'Hello {{first_name}} from {{business_name}}. We saw {{service_requested}}.' },
    { first_name: 'Alex', service_requested: 'HVAC repair' },
    { name: 'Hyperfya' },
  )
  assert.deepEqual(result, {
    subject: 'Thanks, Alex',
    body: 'Hello Alex from Hyperfya. We saw HVAC repair.',
  })
})

test('uses neutral fallbacks and removes unsupported placeholders', () => {
  const result = renderMessageTemplate(
    { subject: null, body: 'Hello {{first_name}} {{unknown_field}}' },
    { first_name: null, service_requested: null },
    { name: null },
  )
  assert.deepEqual(result, {
    subject: 'We received your request',
    body: 'Hello there ',
  })
})

test('does not interpret template values as HTML or executable content', () => {
  const result = renderMessageTemplate(
    { subject: '{{first_name}}', body: '{{business_name}}' },
    { first_name: '<script>alert(1)</script>' },
    { name: '<img src=x onerror=alert(1)>' },
  )
  assert.equal(result.body, '<img src=x onerror=alert(1)>')
  assert.equal(result.subject, '<script>alert(1)</script>')
})
