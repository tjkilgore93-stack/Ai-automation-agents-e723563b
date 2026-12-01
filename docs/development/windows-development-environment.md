# Hyperfya Windows development environment

This guide integrates Windows Terminal as an optional workstation interface for the existing Hyperfya repository. It does not change the applications, deployment configuration, production infrastructure, databases, or credentials.

## Repository layout and runtime requirements

This repository currently contains independently operated application surfaces:

| Application | Working directory | Runtime requirement |
|---|---|---|
| Lead capture / checkout funnel | Repository root | Node.js 20+ |
| Hyperfya Auth dashboard | `auth-app/` | Node.js 22+ |
| Landing page | Existing root-level web files | Confirm its framework/build requirement from its implementation |

Keep root and auth-app dependency installs scoped to their own directories. Do not introduce a workspace, move application files, combine deployment targets, or change package managers as part of workstation setup.

## 1. Audit before provisioning

Run PowerShell from the root of this repository:

```powershell
Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass
.\scripts\windows\Invoke-HyperfyaEnvironmentAudit.ps1
```

The audit checks Windows version/build and host architecture (x64 or ARM64), Windows Terminal availability in PATH or the Hyperfya user-local portable tools directory, WSL command and installed distribution availability, whether this repository checkout is reachable from the default WSL distribution, and Node.js/npm in each app directory. The root funnel requires Node.js 20+; auth-app requires Node.js 22+.

The script does not install software, change WSL distributions, modify terminal profiles, inspect or modify credentials, install dependencies, alter application files, or deploy anything. It writes a JSON report to:

```text
%LOCALAPPDATA%\Hyperfya\dev-environment-audit.json
```

The report includes a `checkedAtUtc` timestamp. Repeated runs overwrite this report unless `-ReportPath` is supplied with a different destination. Creating the parent directory when needed and writing the report are the audit's only intended filesystem changes. Failed checks appear as [ACTION] in the console and in the JSON report.

## 2. Recurring audit loop

Run the recurring five-minute audit:

```powershell
.\scripts\windows\Invoke-HyperfyaEnvironmentAudit.ps1 -Watch
```

Choose another interval (minimum 15 seconds; maximum 3600 seconds):

```powershell
.\scripts\windows\Invoke-HyperfyaEnvironmentAudit.ps1 -Watch -IntervalSeconds 900
```

Stop the loop with Ctrl+C. This is a local workstation audit, not a GitHub Actions workflow. Hosted CI cannot inspect a developer's personal Windows machine.

## 3. Windows Terminal package selection

The supplied `Microsoft.WindowsTerminal_1.25.3131.0_arm64.zip` is for Windows on ARM64 only. Use the audit's architecture result before selecting a package. On Intel/AMD Windows, download the x64 release asset instead.

Official release:
https://github.com/microsoft/terminal/releases/tag/v1.25.3131.0

For an optional manual portable installation:

1. Download the release ZIP matching the confirmed host architecture.
2. Extract it into a user-writable directory.
3. Create an empty `.portable` file beside `WindowsTerminal.exe`.
4. Launch Terminal and verify its portable settings directory is created beside the executable.

Portable ZIP distributions do not automatically update. Review future releases and test an updated copy before replacing a working installation.

Do not run the ARM64-only installer helper from the separate Hyperfy repository against this Hyperfya checkout. This Hyperfya integration deliberately starts with audit-only behavior; package installation is a separate, explicitly approved action.

## 4. Recommended terminal workspace

Use Windows Terminal as the host interface and WSL2 with an Ubuntu distribution as the Linux development shell. Keep Linux project dependencies inside WSL; avoid mixing Windows and Linux Node.js installations within one application workflow.

Suggested tabs:

- Hyperfya Funnel — WSL: repository root; Node.js 20+.
- Hyperfya Auth — WSL: auth-app/; Node.js 22+.
- PowerShell — Host: Windows diagnostics and local workstation administration.
- GitHub / CI: review pull requests and CI status.

Use the actual installed distribution name in the terminal profile. Never put credentials, tokens, or private keys in profile arguments or shell history.

Install WSL using Microsoft's current instructions:
https://learn.microsoft.com/windows/wsl/install

## 5. Application commands

Root funnel:

```bash
npm install
npm test
npm start
```

Auth app:

```bash
cd auth-app
npm install
npm run test:runtime
npm run test:workspace
npm run typecheck
npm run dev
```

For auth production-build validation, use `npm run build` from `auth-app/` with the documented non-production build environment variables. Do not copy production secrets into a local workstation.

The audit only checks Node.js/npm availability and versions. It does not install dependencies or run application tests/builds.

## 6. Security and environment boundaries

- Keep local, preview/staging, and production credentials and data separate.
- Never commit `.env`, `.env.local`, Supabase service-role keys, Stripe secrets, webhook secrets, or email-provider API keys.
- Do not place secrets in terminal profiles, command-line arguments, or saved history.
- Do not change Supabase projects/schema, Stripe configuration, DNS, hosting configuration, or production deployments as part of workstation setup.
- Keep the root funnel, auth app, and landing page as separate deployable surfaces unless a separately reviewed architecture change approves otherwise.
- Review the audit JSON before requesting remediation. Provisioning/remediation must be a separate, explicit step.

## 7. Acceptance checklist

- [ ] Run the audit from the root of the actual Hyperfya checkout.
- [ ] Confirm the host architecture and choose a matching Terminal package.
- [ ] Confirm Windows Terminal launches.
- [ ] Confirm the intended WSL2 distribution starts.
- [ ] Confirm the root funnel reports Node.js 20+ and npm available.
- [ ] Confirm auth-app reports Node.js 22+ and npm available.
- [ ] Run root tests and auth app checks from their respective directories.
- [ ] Confirm no credentials or production secrets are stored in profiles, settings, or shell history.

## Verification status

The audit script and this guide are prepared on a focused review branch. They have not been executed on the user's Windows workstation. PowerShell runtime behavior, WSL path interoperability, Terminal launch, and application test/build execution remain pending host-side verification.
