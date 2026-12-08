# Hyperfya lead-intake integration

This adapter receives website leads from the existing Node service **server-to-server**. Website-to-CRM forwarding is optional and remains disabled unless all required server-only configuration values are present. The local JSON lead record and existing scorecard-email path remain in place as the website's initial source of truth.

## Required server-side configuration

Configure these values only in the website server and the Hyperfya Auth application environment:

- `HYPERFYA_CRM_INTAKE_URL`: the deployed Auth application's `/api/integrations/lead-intake` URL.
- `HYPERFYA_LEAD_INGEST_SECRET`: a random secret of at least 32 bytes, identical on both servers.
- `HYPERFYA_CRM_SOURCE_TOKEN`: the one-time token created in Dashboard → Lead sources.
- `HYPERFYA_CRM_SOURCE_ORIGIN`: the exact HTTPS website origin registered on that source.

The source token is stored in the CRM database only as a SHA-256 hash. The raw token is shown once when created. Do not put either secret in browser HTML, client JavaScript, public repository files, query strings, or analytics events.

## Request contract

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
    "sourceToken": "'"$HYPERFYA_CRM_SOURCE_TOKEN"'",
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
4. Validate the optional server-to-server dual-write against a disposable workspace and confirm that scorecard delivery remains independent of CRM availability.
5. Keep production source tokens, shared secrets, and forwarding activation behind explicit approval. Reconcile by the stable idempotency key before considering any removal of the existing JSON persistence.

The public scorecard form now captures service-response consent, marketing consent, and AI-processing consent as three distinct choices. Service-response consent is required; marketing and AI-processing consent are optional and unchecked by default. No production secret, source token, cron job, or deployment is created by this repository change.

## Optional AI qualification

AI qualification is a separate purpose and is **off by default**. A website submission must explicitly send `aiProcessingConsent: true` before the qualification workflow can be queued. The lead's name, email, and phone fields are not included in the model request; email and phone patterns in the free-text message are redacted before processing. The request uses the OpenAI Responses API with `store: false`.

The owner must also enable the **AI lead qualification** workflow and configure the server-side `OPENAI_API_KEY`. `HYPERFYA_AI_MODEL` is optional and defaults to `gpt-6.2-sol`. Assessments are stored separately from contact data and are visible only to workspace operators. AI output is a suggestion for human review; it never sends a customer message or changes a lead stage. A safety-escalation flag requires qualified human review. Generic scorecard-only placeholder text is not treated as a service inquiry and is skipped before the worker reserves an AI usage slot.
