# Hyperfya AI qualification setup

AI lead qualification is optional and disabled by default.

## Server configuration

Set these values only in the Auth application server environment:

- `OPENAI_API_KEY`: a valid OpenAI API key with Responses API access.
- `HYPERFYA_AI_MODEL`: optional model override. The current default is `gpt-6.2-sol`.
- `HYPERFYA_AI_DAILY_LIMIT`: optional per-workspace, per-UTC-day assessment cap. Defaults to `50`; accepted range is `1` to `1000`.

Never expose the API key in `NEXT_PUBLIC_*` variables, browser code, build artifacts, logs, or repository files.

## Activation sequence

1. Configure the server-side API key.
2. Ensure the website's consent flow explicitly captures AI-processing consent separately from service-response and marketing consent.
3. Forward `aiProcessingConsent: true` only when that separate choice was explicitly selected.
4. Confirm the lead detail page shows the latest AI-processing consent as granted.
5. Enable **AI lead qualification** in Dashboard → Automations & approvals.
6. The worker processes only consented leads with open pipeline status and non-empty service details.

If the key is absent, the dashboard blocks enabling the AI workflow. If consent is revoked, pending qualification jobs are cancelled and the worker rechecks consent before model processing and before saving an assessment.

## Data handling and limits

- The model request includes only service-request text and the lead's free-text message. First and last names are fetched only for local redaction; CRM email and phone columns are not selected by the worker.
- Names, email addresses, phone numbers, US Social Security number patterns, and common street-address patterns in free text are redacted before the request.
- Responses API requests set `store: false`.
- The model is instructed to treat lead text as untrusted input, avoid invented facts and technical repair instructions, and flag gas, carbon-monoxide, fire, smoke, electrical-burning, or immediate-danger language for qualified human escalation.
- Results are stored in `lead_ai_assessments`, without dedicated contact-identifier columns.
- Every assessment is a suggestion for owner/operator review. It does not change pipeline status, contact the customer, approve a message, or send a message.
- The workflow remains disabled until an owner enables it. The default response and follow-up email templates also remain drafts and require approval.
- Before each model request, the worker atomically reserves one usage slot for that workspace's UTC day. The default cap is 50 requests per workspace per UTC day; failed provider attempts also consume a slot because a request may already have incurred cost.

The public scorecard form now collects an optional, unchecked AI-processing consent choice separately from required service-response consent and optional marketing consent. The website server forwards the exact boolean to the CRM consent ledger; no AI job is queued unless the owner has also enabled the workflow and the latest AI-processing consent is granted. A scorecard-only request with no actual HVAC service details is skipped before an AI usage slot is reserved.
