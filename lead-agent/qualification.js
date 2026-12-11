const LIMITS = Object.freeze({
  contactName: 100,
  phone: 40,
  serviceArea: 120,
  businessName: 120,
  businessType: 80,
  problem: 1200,
  desiredOutcome: 800
});

const TIMELINE_POINTS = Object.freeze({
  immediate: 15,
  within_30_days: 12,
  within_90_days: 8,
  researching: 4
});

const ROLE_POINTS = Object.freeze({
  decision_maker: 10,
  influencer: 7,
  contributor: 4,
  unknown: 0
});

const NEXT_STEP_POINTS = Object.freeze({
  audit: 15,
  consultation: 15,
  product_info: 10,
  unsure: 3
});

function cleanText(value, field, maxLength) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') {
    throw new TypeError(`${field} must be a string.`);
  }
  const normalized = value.trim().replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
  if (normalized.length > maxLength) {
    throw new RangeError(`${field} must be ${maxLength} characters or fewer.`);
  }
  return normalized;
}

function requireChoice(value, allowed, field, fallback) {
  const choice = value === undefined || value === null || value === '' ? fallback : value;
  if (!allowed.includes(choice)) {
    throw new TypeError(`${field} is not an allowed value.`);
  }
  return choice;
}

export function normalizeLeadSubmission(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new TypeError('Lead submission must be an object.');
  }

  const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
  if (email.length > 254 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    throw new TypeError('A valid email address is required.');
  }
  if (input.consent !== true) {
    throw new TypeError('Explicit consent is required before lead follow-up.');
  }

  const timeline = requireChoice(
    input.timeline,
    Object.keys(TIMELINE_POINTS),
    'timeline',
    'researching'
  );
  const role = requireChoice(
    input.role,
    Object.keys(ROLE_POINTS),
    'role',
    'unknown'
  );
  const requestedNextStep = requireChoice(
    input.requestedNextStep,
    Object.keys(NEXT_STEP_POINTS),
    'requestedNextStep',
    'unsure'
  );

  const contactName = cleanText(input.contactName, 'contactName', LIMITS.contactName);
  const phone = cleanText(input.phone, 'phone', LIMITS.phone);
  const serviceArea = cleanText(input.serviceArea, 'serviceArea', LIMITS.serviceArea);
  const phoneDigits = phone.replace(/\\D/g, '');
  if (phone && (!/^[+0-9().\\-\\s]+$/.test(phone) || phoneDigits.length < 7 || phoneDigits.length > 15)) {
    throw new TypeError('phone must be a valid phone number when provided.');
  }

  return Object.freeze({
    email,
    consent: true,
    consentPurpose: 'requested_hyperfya_follow_up',
    contactName,
    phone,
    serviceArea,
    businessName: cleanText(input.businessName, 'businessName', LIMITS.businessName),
    businessType: cleanText(input.businessType, 'businessType', LIMITS.businessType),
    problem: cleanText(input.problem, 'problem', LIMITS.problem),
    desiredOutcome: cleanText(input.desiredOutcome, 'desiredOutcome', LIMITS.desiredOutcome),
    timeline,
    role,
    requestedNextStep,
    source: cleanText(input.source ?? 'website', 'source', 80) || 'website'
  });
}

export function qualifyLead(input) {
  const lead = normalizeLeadSubmission(input);
  const scoring = {
    problemClarity: lead.problem.length >= 20 ? 25 : lead.problem.length > 0 ? 10 : 0,
    desiredOutcome: lead.desiredOutcome.length >= 15 ? 20 : lead.desiredOutcome.length > 0 ? 10 : 0,
    businessType: lead.businessType ? 15 : 0,
    timeline: TIMELINE_POINTS[lead.timeline],
    decisionRole: ROLE_POINTS[lead.role],
    nextStepIntent: NEXT_STEP_POINTS[lead.requestedNextStep]
  };
  const score = Object.values(scoring).reduce((total, points) => total + points, 0);
  const missingFields = ['businessType', 'problem', 'desiredOutcome']
    .filter((field) => !lead[field]);

  let route = 'human_review';
  if (missingFields.length) route = 'needs_more_information';
  else if (score >= 75) route = 'priority_review';
  else if (score >= 50) route = 'audit_or_consultation_review';
  else if (score >= 25) route = 'nurture_review';

  return Object.freeze({
    lead,
    score,
    scoring: Object.freeze(scoring),
    route,
    missingFields: Object.freeze(missingFields),
    requiresHumanApproval: true,
    maySendCustomerMessage: false,
    mayBookAppointment: false,
    mayCreatePayment: false
  });
}
