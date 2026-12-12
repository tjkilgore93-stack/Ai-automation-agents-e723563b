# Codex setup for Hyperfya

This repository includes a root `AGENTS.md`. Codex CLI reads it automatically when started from this repository (or a subdirectory), so the project boundaries and working conventions are available without copying instructions into each prompt.

## iPhone-only setup with GitHub Codespaces

If you are using iSH on iPhone and do not have a separate Linux/macOS computer, use GitHub Codespaces. iSH is not a supported Codex CLI environment.

1. Open the repository on GitHub in Safari.
2. Switch to `feat/hyperfya-auth-vinext-preview`.
3. Open the green **Code** menu, choose **Codespaces**, then **Create codespace on feat/hyperfya-auth-vinext-preview**.
4. Wait for the browser-based VS Code environment to finish creating. The repository's `.devcontainer/devcontainer.json` selects Node.js 22 and installs Codex CLI after creation.
5. Open the integrated terminal and run `codex --version`, then `codex`.
6. Complete Codex sign-in in the browser flow. Do not paste API keys or Cloudflare tokens into the terminal or repository.
7. In Codex, run `/plugins` and install Cloudflare if it is available in the plugin catalog. Authenticate the Cloudflare connection through its supported sign-in flow.

Codespaces availability depends on GitHub account access, organization policy, and included usage/billing. Creating a Codespace may consume billable usage. Do not enable paid usage or add billing details without founder approval.

The Codespace is a remote development environment, not an iSH installation. Keep work on the feature branch and follow the production guardrails in the root `AGENTS.md`.

## Local installation

Requirements: Node.js 22+ and npm.

```bash
npm install -g @openai/codex
codex --version
```

From the repository root:

```bash
codex
```

Sign in when Codex prompts you. Do not put API keys or Cloudflare tokens in repository files.

## Cloudflare integration

In the Codex interactive session:

1. Run `/plugins`.
2. Search for **Cloudflare**.
3. Install the Cloudflare plugin.
4. Restart/reopen Codex if the plugin asks you to.
5. Confirm the Cloudflare Skills and MCP connection are available before using account-level tools.

The plugin and its authenticated MCP connection are installed in the local Codex environment, not committed to this repository. Do not add credentials or a user-specific MCP configuration to source control.

## Repository workflow

- Start with `git status --short --branch` and confirm the intended feature branch.
- Read the root `AGENTS.md` and the relevant app's `package.json`.
- For the auth app, work under `auth-app/` and use its own lockfile:
  `npm ci`, the relevant `npm run test:*` scripts, and `npm run typecheck`.
- For root funnel work, use the root package scripts and root lockfile.
- Review `git diff --check` and the full diff before committing.
- Keep changes on the current feature branch unless the founder directs otherwise.

## Deployment guardrails

The auth preview workflow is separate from production. It targets the dedicated `hyperfya-auth-preview` Worker and the GitHub Actions `cloudflare-preview` environment. Never change production DNS, production secrets, customer data, shared/production databases, or production deployment settings without explicit founder approval.

The workflow expects GitHub environment secrets named exactly `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. Do not print their values, create replacement tokens, or ask the founder to paste credentials into chat. If Cloudflare returns 401, report the authentication failure and inspect the secret name/configuration without exposing its value.

## Useful first prompt

> Inspect this repository and summarize its app boundaries, current branch, working-tree state, test commands, and preview deployment workflow. Do not edit files or make remote changes. Identify the safest next step.
