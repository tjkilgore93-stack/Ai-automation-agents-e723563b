import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeLeadSubmission, qualifyLead } from './qualification.js';

const completeLead = {
  email: ' Owner@Example.com ',
  consent: true,
  businessName: 'Northside Services',
  businessType: 'Home services',
  problem: 'New customer inquiries are being missed after business hours.',
  desiredOutcome: 'Capture each inquiry and make the next action clear to our team.',
  timeline: 'within_30_days',
  role: 'decision_maker',
  requestedNextStep: 'audit',
  source: 'website'
};

test('normalizes a consented lead without losing the consent purpose', () => {
  const lead = normalizeLeadSubmission(completeLead);
  assert.equal(lead.email, 'owner@example.com');
  assert.equal(lead.consent, true);
  assert.equal(lead.consentPurpose, 'requested_hyperfya_follow_up');
  assert.equal(lead.source, 'website');
});

test('captures optional HVAC contact, phone, and service area details', () => {
  const lead = normalizeLeadSubmission({
    ...completeLead,
    contactName: 'Jordan Owner',
    phone: '+1 (205) 555-0100',
    serviceArea: 'Birmingham, AL'
  });
  assert.equal(lead.contactName, 'Jordan Owner');
  assert.equal(lead.phone, '+1 (205) 555-0100');
  assert.equal(lead.serviceArea, 'Birmingham, AL');
});

test('rejects malformed optional phone numbers without rejecting a blank phone', () => {
  assert.throws(
    () => normalizeLeadSubmission({ ...completeLead, phone: 'call me maybe' }),
    /valid phone number/
  );
  assert.equal(normalizeLeadSubmission({ ...completeLead, phone: '' }).phone, '');
});

test('rejects missing consent before a lead can enter the follow-up workflow', () => {
  assert.throws(
    () => normalizeLeadSubmission({ ...completeLead, consent: false }),
    /Explicit consent is required/
  );
  assert.throws(
    () => normalizeLeadSubmission({ ...completeLead, consent: 'true' }),
    /Explicit consent is required/
  );
});

test('rejects malformed email addresses and non-object submissions', () => {
  assert.throws(() => normalizeLeadSubmission({ ...completeLead, email: 'not-an-email' }), /valid email/);
  assert.throws(() => normalizeLeadSubmission(null), /must be an object/);
  assert.throws(() => normalizeLeadSubmission([]), /must be an object/);
});

test('rejects unknown qualification enum values instead of silently guessing', () => {
  assert.throws(() => normalizeLeadSubmission({ ...completeLead, timeline: 'tomorrow-ish' }), /timeline/);
  assert.throws(() => normalizeLeadSubmission({ ...completeLead, role: 'owner-ish' }), /role/);
  assert.throws(() => normalizeLeadSubmission({ ...completeLead, requestedNextStep: 'buy-now' }), /requestedNextStep/);
});

test('enforces field length limits and strips control characters', () => {
  assert.throws(
    () => normalizeLeadSubmission({ ...completeLead, problem: 'x'.repeat(1201) }),
    /1200 characters/
  );
  const lead = normalizeLeadSubmission({ ...completeLead, businessName: 'North\u0000side Services' });
  assert.equal(lead.businessName, 'Northside Services');
});

test('scores explicit evidence and routes a complete high-intent lead for priority review', () => {
  const result = qualifyLead({
    ...completeLead,
    timeline: 'immediate',
    requestedNextStep: 'consultation'
  });
  assert.equal(result.score, 100);
  assert.equal(result.route, 'priority_review');
  assert.deepEqual(result.missingFields, []);
});

test('does not penalize missing qualification details as a low-fit lead', () => {
  const result = qualifyLead({
    ...completeLead,
    businessType: '',
    problem: '',
    desiredOutcome: ''
  });
  assert.equal(result.route, 'needs_more_information');
  assert.deepEqual(result.missingFields, ['businessType', 'problem', 'desiredOutcome']);
});

test('never authorizes external actions or customer messages automatically', () => {
  const result = qualifyLead(completeLead);
  assert.equal(result.requiresHumanApproval, true);
  assert.equal(result.maySendCustomerMessage, false);
  assert.equal(result.mayBookAppointment, false);
  assert.equal(result.mayCreatePayment, false);
});

test('returns a transparent point breakdown whose sum equals the score', () => {
  const result = qualifyLead(completeLead);
  assert.equal(Object.values(result.scoring).reduce((sum, points) => sum + points, 0), result.score);
});
