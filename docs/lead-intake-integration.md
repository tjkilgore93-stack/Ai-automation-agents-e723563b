# Hyperfya lead-intake integration

This adapter is designed for the existing website Node service to forward a lead to the workspace CRM **server-to-server**. The current public form handler and its JSON persistence remain unchanged until a separate integration change is reviewed and approved.

## Required server-side configuration

Configure these values only in the website server and the Hyperfya Auth application environment:

- `HYPERFYA_CRM_INTAKE_URL`: the deployed Auth application's `/api/integrations/lead-intake` URL.
- `HYPERFYA_LEAD_INGEST_SECRET`: a random secret of at least 32 bytes, identical on both servers.
- `HYPERFYA_LEAD_SOURCE_TOKEN`: the one-time token created in Dashboard → Lead sources.

The source token is stored in the CRM database only as a SHA-256 hash. The raw token is shown once when created. Do not put either secret in browser HTML, client JavaScript, public repository files, query strings, or analytics events.

## Request contract

A tested server-side forwarding example is provided at `examples/hyperfya-lead-intake.mjs`. It reads the source token and shared secret from server environment variables, requires a stable idempotency key and explicit service-response consent, enforces HTTPS in production, and never accepts a workspace ID from the caller. Its tests run as part of the root `npm test` suite.

The website server sends:

- `Authorization: Bearer <shared-ingest-secret>`
- `Origin: https://the-exact-website-origin.example`
- `Idempotency-Key: <stable-per-lead-request-key>`
- JSON body containing `sourceToken`, `firstName`, `lastName`, `email`, `phone`, `company`, `serviceRequested`, `message`, `consent`, and optional `marketingConsent` and `aiProcessingConsent`.

Example (use environment variables; never literal secrets):

```sh
curl --fail-with-body --request POST "$HYPERFYA_CRM_INTAKE_URL" \
  --header "Authorization: Bearer $HYPERFYA_LEAD_INGEST_SECRET" \
  --header "Origin: https://your-website.example" \
  --header "Idempotency-Key: website-lead-01234567-89ab-cdef" \
  --header "Content-Type: application/json" \
  --data '{
    "sourceToken": "'"$HYPERFYA_LEAD_SOURCE_TOKEN"'",
    "firstName": "Jamie",
    "lastName": "Lee",
    "email": "jamie@example.com",
    "serviceRequested": "HVAC repair",
    "message": "No heat",
    "consent": true,
    "marketingConsent": false,
    "aiProcessingConsent": false
  }'
```

The source must be active, intake-enabled, and allow the exact Origin. A service-response consent value of `true` is mandatory. Marketing consent and AI-processing consent are separate and default to false. AI qualification is only queued when `aiProcessingConsent: true` is explicitly supplied; the lead's email and phone are not sent to the model. The database resolves the workspace from the hashed source token; the caller cannot submit a workspace ID.

## Responses

- `201`: `{ "leadId": "<uuid>" }`; the lead is stored in the mapped workspace.
- `400`: malformed input, invalid contact data, missing consent, or missing idempotency key.
- `401`: shared integration secret is invalid.
- `403`: source token is inactive, disabled, or not allowed for the supplied Origin.
- `429`: source-level request limit reached. Retry later with the same idempotency key.
- `500/503`: temporary service or configuration failure. Keep the website's existing lead record and retry using the same idempotency key.

## Cutover and rollback

1. Create a website source in the owner dashboard and configure exact website origins.
2. Store the raw source token and shared secret in server-side environment settings.
3. Validate this adapter against a non-production workspace and disposable database.
4. Only in a separately approved change, forward each existing website submission to this adapter while preserving the existing local JSON record and current scorecard-email behavior.
5. Reconcile by the stable idempotency key before considering any removal of the existing JSON persistence.

No public form is changed and no customer data is migrated by this adapter PR. No production secret, source token, cron job, or deployment is created here.

## Optional AI qualification

AI qualification is a separate purpose and is **off by default**. A website submission must explicitly send `aiProcessingConsent: true` before the qualification workflow can be queued. The lead's name, email, and phone fields are not included in the model request; email and phone patterns in the free-text message are redacted before processing. The request uses the OpenAI Responses API with `store: false`.

The owner must also enable the **AI lead qualification** workflow and configure the server-side `OPENAI_API_KEY`. `HYPERFYA_AI_MODEL` is optional and defaults to `gpt-6-luna`. Assessments are stored separately from contact data and are visible only to workspace operators. AI output is a suggestion for human review; it never sends a customer message or changes a lead stage. A safety-escalation flag requires qualified human review.
