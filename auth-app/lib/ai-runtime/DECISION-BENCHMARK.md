# Hyperfya decision-model benchmark plan

## Why this is separate from the chat runtime

OpenAI Decisions and Jev are typed decision models, not generative chat models.
They evaluate shared state against named questions and return typed judgments. They
should not be forced into the LangChain `provider.generate()` interface.

## Candidate integrations

- **OpenAI Decisions:** AI SDK `experimental_decide` with
  `openai.decisionModel("gpt-6-luna")`, or the native OpenAI client
  `client.decisions.create()`. The native endpoint is `POST /v1/decisions`.
- **Jev:** AI SDK `experimental_decide` with
  `typeSafeAi.decisionModel("jev-latest")` using TypeSafe credentials, or
  `gateway.decisionModel("typesafe-ai/jev")` through AI Gateway.

The current adapter in `decision-adapter.mjs` accepts an injected AI SDK
`experimental_decide` function and provider-specific decision model instance. It
keeps provider attribution separate and returns named answers, usage, metadata, and
warnings. No SDK dependencies or credentials were added yet.

## Shared question contract

Use one canonical state and named question object for both candidates. Initial
benchmark question types are:

- `boolean`: a yes/no probability, not a confidence score.
- `choice`: a selection from a closed set, including an explicit `review` or
  `insufficient_evidence` option.
- `score`: an ordered rubric; score is not interchangeable with confidence.

AI SDK's decision interface uses the same named-question pattern for Jev and OpenAI.
OpenAI's native REST API uses `predicate` for boolean questions and a question array;
the AI SDK provider adapters perform that translation.

## Benchmark protocol

1. Build a small synthetic dataset of reviewed Hyperfya scenarios: funnel lead
   routing, support intent, risk/approval classification, workflow urgency, and
   completion verification.
2. Keep labels and expected outcomes hidden from the model request.
3. Send the exact same state and question definitions to each model.
4. Run each case once with retries disabled; record provider, model, latency, usage,
   cost, answer, probability distribution where supplied, refusal, and error.
5. Score accuracy, per-class precision/recall, false-positive and false-negative
   costs, calibration, abstention/review rate, and latency. Do not equate a confidence
   statistic with the selected answer's probability.
6. Require human review for low-confidence, missing-evidence, refusal, and high-impact
   decisions. Model output never grants permission to execute a tool or financial action.

## Cost and access controls

- Do not make live calls as part of CI.
- Do not purchase credits or add API keys in this branch.
- Price each provider using the current vendor pricing and actual usage metadata before
  enabling it in the runtime.
- Keep the OpenAI and Jev usage, quality, and latency results separate.
- Treat AI SDK decision APIs as experimental; pin compatible package versions and
  review breaking changes before upgrading.

## Current blockers

- No OpenAI or TypeSafe/Gateway credential is configured for Hyperfya.
- No reviewed, labeled benchmark dataset exists yet.
- No provider SDK dependency or lockfile has been added.
- No persistent budget, audit, approval, or tenant authorization layer is ready for
  production decisions.
