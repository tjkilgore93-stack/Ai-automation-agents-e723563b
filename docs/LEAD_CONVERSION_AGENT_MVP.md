# Hyperfya Lead Conversion Agent — no-API MVP

## Purpose

This is the deterministic foundation for Hyperfya's first Lead Conversion Agent. It does not call an AI provider, send messages, book appointments, create payments, or deploy anything. It is intended to make the intake and qualification rules testable before any model credentials or paid API usage are introduced.

## Current implementation

- Normalize and validate the lead's email and structured intake fields.
- Require explicit consent before a submission can enter the follow-up workflow.
- Bound free-text field lengths and remove control characters.
- Accept only known values for timeline, role, and requested next step.
- Produce a transparent score breakdown from submitted evidence.
- Route incomplete submissions to `needs_more_information` rather than incorrectly labeling them low-fit.
- Keep every route behind human approval. The qualification result explicitly denies permission to send a customer message, book an appointment, or create a payment.

## Qualification inputs

- `businessName`
- `businessType`
- `problem`
- `desiredOutcome`
- `timeline`: `immediate`, `within_30_days`, `within_90_days`, or `researching`
- `role`: `decision_maker`, `influencer`, `contributor`, or `unknown`
- `requestedNextStep`: `audit`, `consultation`, `product_info`, or `unsure`
- `email`, `consent`, and `source`

The email and consent fields are mandatory. Missing business type, problem, or desired outcome causes an information request route; it does not automatically lower the lead's fit.

## Provisional score model

| Signal | Maximum |
| --- | ---: |
| Problem clarity | 25 |
| Desired outcome | 20 |
| Business type provided | 15 |
| Timeline | 15 |
| Role / decision authority | 10 |
| Requested next step | 15 |
| **Total** | **100** |

Initial routing bands are provisional: 75–100 priority review; 50–74 audit/consultation review; 25–49 nurture review; below 25 human review. Incomplete required details take precedence and route to `needs_more_information`.

These are transparent operating hypotheses, not validated conversion predictors. Review real pilot outcomes before treating scores or thresholds as commercial truth. A `nurture_review` route is an internal review label only; it does not authorize marketing enrollment or automated follow-up. Form consent is limited to responding to the lead's selected request (audit, consultation, product information, or help deciding); it does not authorize marketing enrollment.

## Safety and privacy boundaries

- Do not place API keys or other secrets in this module, browser code, repository files, test fixtures, or logs.
- Do not use the model's output as authorization.
- Do not contact a lead merely because a score is high.
- Do not infer consent for marketing from an email address or a form submission that lacks the explicit consent flag.
- Keep human review required until a separate, explicit approval policy is designed and tested.
- Do not add sensitive personal data to qualification fields.

## Verification

Run the focused tests with:

```sh
node --test packages/shared/lead-agent/qualification.test.js
```

Run the full repository suite with:

```sh
npm test
```

The module is wired to the new `/api/lead-agent/intake` endpoint and the business-automation homepage form. The legacy `/api/leads` scorecard endpoint remains in place for compatibility. The new intake route stores structured business context and a deterministic assessment, but sends no email or customer message and makes no appointment or payment. The existing lead store and unsubscribe behavior are preserved. No production deploy or data migration is part of this MVP.