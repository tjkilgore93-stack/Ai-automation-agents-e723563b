# gh-stack GitHub App Worker

A narrowly scoped GitHub App webhook receiver for the Hyperfya repository. The first release verifies GitHub webhook signatures and posts one fixed informational review comment when a pull request is opened against `main`.

## Safety boundary

- Only the repository in `ALLOWED_REPOSITORY` is processed.
- Only `pull_request.opened` events targeting `main` are processed.
- The installation ID must match the configured installation.
- Webhook HMAC is checked against the unmodified request body before parsing.
- The app does not inspect arbitrary code instructions, change files, approve or merge PRs, deploy, send email, or modify production resources.
- Existing comments are checked for a stable marker to avoid duplicate comments.
- Credentials are Worker secrets; never commit private keys, webhook secrets, app IDs, or installation tokens.

## GitHub App configuration (manual prerequisite)

Create a private GitHub App under the account that owns the target repository and install it only on the selected repository.

- Webhook URL: the deployed Worker URL plus `/webhook`.
- Webhook secret: generate a unique random secret and store it as `GITHUB_WEBHOOK_SECRET`.
- Subscribe to: Pull request.
- Repository permissions: Pull requests — Read and write.
- Installation scope: only `tjkilgore93-stack/Ai-automation-agents-e723563b`.
- Store App ID, installation ID, and downloaded PEM private key as Worker secrets.

This repository branch does not create/register/install the GitHub App and does not deploy the Worker.

## Worker configuration

Set these values as Cloudflare Worker secrets (not plaintext variables):

- `GITHUB_APP_ID`
- `GITHUB_APP_INSTALLATION_ID`
- `GITHUB_APP_PRIVATE_KEY` (full PEM content; PKCS#1 RSA and PKCS#8 PEM are accepted)
- `GITHUB_WEBHOOK_SECRET`
- `ALLOWED_REPOSITORY` (exactly `tjkilgore93-stack/Ai-automation-agents-e723563b`)

The Worker needs outbound HTTPS access to GitHub's API. No D1/KV binding is required. Do not use a shared production Worker or attach production secrets.

## Local verification

From the repository root:

```sh
node --test integrations/gh-stack-github-app/worker.test.mjs
```

The tests use synthetic payloads, generated test keys, and a mocked GitHub API. They do not call GitHub or Cloudflare.

For local webhook forwarding, a temporary Smee channel may be used only with a test App and synthetic test repository. Do not use Smee for production delivery. Production webhook delivery must go directly to the HTTPS Worker endpoint.

## Required deployment gates

Before any deployment:
1. Confirm an isolated Worker name and preview-only route.
2. Confirm no production custom domain or route is attached.
3. Register the GitHub App and install it only on the selected repository.
4. Add secrets through the Cloudflare secret interface; verify masked status without displaying values.
5. Review the complete branch diff and all CI checks.
6. Obtain explicit approval for Worker creation/deployment and App registration/installation.

Rollback: disable the GitHub App webhook or uninstall the App, then remove the isolated Worker and its secrets after confirming the target.
