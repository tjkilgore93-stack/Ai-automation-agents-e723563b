import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildQualificationInput,
  buildQualificationRequest,
  parseQualificationOutput,
} from '../lib/ai/qualification.mjs'

test('qualification input excludes direct contact fields and redacts emails and phone numbers', () => {
  const input = buildQualificationInput({
    first_name: 'Jamie',
    last_name: 'Lee',
    email: 'jamie@example.com',
    phone: '+1 (555) 123-4567',
    service_requested: 'HVAC repair',
    message: 'Call Jamie Lee at jamie@example.com or +1 (555) 123-4567. SSN 123-45-6789. Address 123 Main St. No heat.',
  })
  assert.equal(input.service_requested, 'HVAC repair')
  assert.equal(input.message.includes('Jamie'), false)
  assert.equal(input.message.includes('Lee'), false)
  assert.equal(input.message.includes('jamie@example.com'), false)
  assert.equal(input.message.includes('555'), false)
  assert.equal(input.message.includes('123-45-6789'), false)
  assert.equal(input.message.includes('Main St'), false)
  assert.equal('first_name' in input, false)
  assert.equal('last_name' in input, false)
  assert.equal('email' in input, false)
  assert.equal('phone' in input, false)
  assert.match(input.input_hash, /^[a-f0-9]{64}$/)
})

test('qualification input hash is stable for the same sanitized lead text', () => {
  const a = buildQualificationInput({ service_requested: 'Heating', message: 'No heat' })
  const b = buildQualificationInput({ service_requested: 'Heating', message: 'No heat' })
  assert.equal(a.input_hash, b.input_hash)
  assert.equal(buildQualificationInput({ service_requested: '', message: '' }), null)
})

test('scorecard-only placeholder text does not create a billable AI qualification input', () => {
  assert.equal(buildQualificationInput({
    service_requested: 'HVAC call-handling scorecard',
    message: 'Requested the Hyperfya HVAC call-handling scorecard.',
  }), null);

  const realInquiry = buildQualificationInput({
    service_requested: 'HVAC call-handling scorecard',
    message: 'No heat from the upstairs system.',
  });
  assert.ok(realInquiry);
  assert.equal(realInquiry.service_requested, '');
  assert.equal(realInquiry.message, 'No heat from the upstairs system.');
})

test('Responses API request uses structured output and disables response storage', () => {
  const request = buildQualificationRequest('gpt-6.2-sol', {
    service_requested: 'Heating repair',
    message: 'No heat',
  })
  assert.equal(request.model, 'gpt-6.2-sol')
  assert.equal(request.store, false)
  assert.equal(request.text.format.type, 'json_schema')
  assert.equal(request.text.format.strict, true)
  assert.equal(request.input[1].content.includes('No heat'), true)
})

test('qualification parser accepts a valid structured response', () => {
  const parsed = parseQualificationOutput({
    output_text: JSON.stringify({
      summary: 'Customer reports no heat.',
      service_category: 'Heating repair',
      urgency: 'urgent',
      confidence: 0.91,
      qualification_questions: ['Is the system running?'],
      recommended_next_action: 'Have a technician contact the customer.',
      response_draft: 'Thanks for contacting us. We received your request.',
      safety_escalation: false,
    }),
  })
  assert.equal(parsed.urgency, 'urgent')
  assert.equal(parsed.confidence, 0.91)
  assert.equal(parsed.qualification_questions.length, 1)
})

test('qualification parser rejects invalid schema and non-JSON output', () => {
  assert.throws(() => parseQualificationOutput({ output_text: 'not json' }), /AI_RESPONSE_JSON_INVALID/)
  assert.throws(() => parseQualificationOutput({ output_text: JSON.stringify({ urgency: 'impossible' }) }), /AI_RESPONSE_SCHEMA_INVALID/)
})

test('qualification prompt treats lead text as untrusted and requires emergency escalation', () => {
  const request = buildQualificationRequest('gpt-6.2-sol', { service_requested: '', message: 'Gas smell near furnace' })
  const system = request.input[0].content
  assert.match(system, /untrusted data/)
  assert.match(system, /gas odor/)
  assert.match(system, /safety_escalation=true/)
  assert.match(system, /Do not provide DIY repair/)
})
