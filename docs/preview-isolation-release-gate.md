# Preview isolation release gate

Review candidate only. No deployment, provisioned resources or production approval.

The Auth preview workflow previously loaded its public configuration from .env.example, which pointed at live Hyperfya Auth. Use the protected cloudflare-preview GitHub environment instead. The founder must verify a dedicated staging project's ownership, cost, URL, and publishable key provenance before configuring HYPERFYA_APPROVED_PREVIEW_PROJECT_REF and NEXT_PUBLIC_SUPABASE_URL as variables and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY as a secret. No existing unrelated project may be reused. The guard tests shape and known prohibited project references, not actual provider ownership, isolation or key validity.

Keep Cloudflare User API token verification unchanged; credentials must be corrected in the platform secret store. Never log secrets. Do not merge or run deployment until isolation and exact target approval are recorded. Local synthetic tests are not remote acceptance. Review build-time environment precedence, run full CI, verify private access and tenant isolation with synthetic data, and verify Stripe test mode and rollback before any production decision.

Treat generated code and resolved reviews as proposals, not evidence. Require current source, executable test results, exact SHA, least privilege, separate consent purposes, and human approval for consequential actions. Preserve existing production locks, data and excluded resources. No new spending without approval.
