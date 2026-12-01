# Hyperfya AI Runtime Architecture

## Status and decision

**Architecture proposal — not an implemented runtime, not deployed, and not a production API.**

**Decision:** Hyperfya will own a provider-independent AI orchestration and policy layer. Hosted model APIs remain the default execution path. A self-hosted inference engine may be added behind the same adapter contract when measured workload economics justify it. NVIDIA Megatron is a separate, optional model-training capability—not a dependency of the customer-facing runtime.

This document does not authorize production credentials, customer-data processing, database migrations, model training, GPU purchases, paid infrastructure, or deployment changes.

## Scope and repository boundaries

Target project: `tjkilgore93-stack/Ai-automation-agents-e723563b`.

Verified repository boundaries:

- The root Node.js application is an existing lead-capture and Stripe funnel. It must not become the agent runtime by accident.
- `auth-app/` is a separate Next.js application using Supabase SSR authentication.
- The current Supabase schema has owner-scoped `profiles` RLS; it does not yet establish the organization/membership model required for shared tenant resources.
- `/api/v1/agents` and `/api/v1/agents/{agentId}/runs` remain planned endpoints, not implemented routes.
- No working production model-provider adapter or agent-execution implementation is established by this architecture document.
- Supabase Auth project `yxrspvibmnfgnytijedd` and the separate Ingestion Engine project `lgjrafyujlzifbruvshl` remain distinct. Neither is modified by this proposal.

The Hyperfy virtual-world repository is a separate project and is not the target of this architecture.

## Architectural decision

Build a separately deployable, server-side runtime behind a versioned internal contract. Keep identity, tenant authorization, agent orchestration, provider adapters, retrieval/evidence, and optional training as distinct components.

```text
Customer application
       |
       v
Versioned API boundary
       |
       v
Verified identity + tenant authorization
       |
       v
Agent orchestrator -----> execution policy / approval gate
       |                              |
       |                              v
       |                         approved tools
       |
       +----> model gateway ----> hosted provider adapters
       |                    \---> optional self-hosted inference
       |
       +----> retrieval/evidence interface (later phase)
       |
       v
usage + audit + run state + response

Separate offline lane:
curated training data -> evaluation -> optional fine-tuning/training
                    -> model registry -> approved inference deployment
```

The first implementation milestone is a local contract and deterministic fake provider. Real providers are introduced only after identity, tenant authorization, secret handling, budget enforcement, and policy tests pass.

## Runtime request and response contract

A runtime request should include:

- `requestId`: unique correlation identifier.
- `tenantId` and `actorId`: derived by the server from verified identity and membership state; never trusted from arbitrary request-body fields.
- `agentId`: an agent configuration the actor is authorized to use.
- `modelProfile`: server-controlled logical profile, not a client-selected provider endpoint or arbitrary model string.
- `messages`: bounded conversation input with explicit roles and content types.
- `responseMode`: plain text or schema-constrained structured output.
- `streaming`: explicit request preference/requirement, e.g. `disabled`, `preferred`, or `required`.
- `toolPolicy`: server-resolved tool allowlist and permission scope.
- `limits`: server-enforced input/output tokens, wall-clock deadline, tool steps, and monetary ceiling.
- `idempotencyKey`: required for any run that can cause a mutating side effect.

The response should include:

- `requestId` and provider request identifier when available.
- `status`: completed, refused, awaiting_approval, or failed.
- `output`: text and/or validated structured data.
- `toolCalls`: discriminated tool-call records with explicit lifecycle state.
- `usage`: provider-reported input/output token counts and cache details when available.
- `cost`: calculated from a versioned pricing record; otherwise unknown only when no monetary ceiling is in force.
- `timing`: elapsed time, queue time, and retry count where measurable.
- `finishReason` and normalized error details.

Do not persist full prompts or outputs by default. Define retention, redaction, deletion, and user-visible history behavior before enabling durable conversation logging.

### Tool-call lifecycle

A tool call is not an instruction to execute. The model may propose a call; the server decides whether it is allowed and whether approval is required.

Use explicit states:

- `proposed`: model requested the tool; nothing has executed.
- `approval_required`: policy requires a human decision.
- `approved`: an authorized human approved the exact displayed operation and arguments.
- `rejected`: approval was denied; no execution occurred.
- `executing`: server has started the authorized operation.
- `succeeded`: operation completed; include a bounded, redacted result reference.
- `failed`: execution was attempted but failed; include normalized error and retryability.
- `cancelled`: operation was cancelled before completion.

Each record carries a stable `toolCallId`, tool name, validated arguments or a protected argument reference, approval identity/time where relevant, execution timestamps, idempotency key, and outcome. A retry must inspect persisted execution state and must never replay an external side effect merely because a model/provider request timed out.

### Streaming contract

Streaming is negotiated per request. If `streaming=required` and the selected adapter cannot satisfy it, reject the request before provider dispatch. If `streaming=preferred`, the runtime may return a normal non-streamed response and must report that downgrade explicitly.

For HTTP streaming, use Server-Sent Events (SSE) with a documented event envelope:

- `run.started`
- `output.delta`
- `tool.proposed`
- `approval.required`
- `tool.started`
- `tool.completed` or `tool.failed`
- `usage.updated` when available
- exactly one terminal `run.completed`, `run.failed`, or `run.cancelled`

Events include `requestId`, monotonically increasing sequence number, timestamp, and event-specific payload. Reconnect/replay semantics, heartbeats, client disconnect behavior, and cancellation must be defined before exposing streaming publicly. A disconnected client must not silently cancel an already-approved external operation.

## Provider adapter and model gateway

Every adapter implements the same normalized operations:

1. Generate from normalized messages.
2. Support structured output only when the provider can enforce or reliably validate the requested schema.
3. Return normalized usage and provider request IDs when supplied.
4. Normalize authentication, rate-limit, timeout, overload, invalid-request, and provider-internal failures.
5. Respect cancellation and runtime deadlines.
6. Declare capabilities: streaming, structured output, tool calling, vision/audio, context limits, and supported modalities.

Provider-specific features must not leak into the agent orchestration contract. Capability negotiation is explicit; required capabilities are never silently downgraded.

Candidate hosted adapters: OpenAI, Anthropic, and Google Gemini. Candidate self-hosted adapters: an OpenAI-compatible inference endpoint such as vLLM or SGLang, or NVIDIA TensorRT-LLM serving. NVIDIA NIM may be evaluated as a managed/self-hosted inference packaging option. Megatron Core is not an inference gateway or a provider adapter.

Clients select server-defined model profiles. Profiles map to approved provider/model combinations and include capability, data-handling, region, price version, maximum token, and budget metadata. Fallback is allowed only for retry-safe generation and only to a profile with equivalent required capabilities and an approved data policy. Never route sensitive tenant data to another provider silently.

## Model and infrastructure alternatives

| Workload | Candidate | Best fit | Hyperfya decision |
|---|---|---|---|
| Initial customer-facing inference | Hosted model APIs | Fastest launch, no GPU fleet, provider-managed scaling | **Start here** behind the model gateway |
| Self-hosted inference | vLLM | General-purpose high-throughput serving with OpenAI-compatible APIs | First self-hosted benchmark candidate |
| Self-hosted agent/RAG inference | SGLang | Low-latency/high-throughput serving, prefix/KV reuse, structured generation | Benchmark against vLLM on repeated-prefix and multi-step agent workloads |
| NVIDIA-optimized inference | TensorRT-LLM | NVIDIA GPU deployment where optimized kernels/quantization and hardware-specific performance justify added operations | Consider only after representative benchmark |
| Small task-specific adaptation | Hugging Face PEFT / LoRA | Train small adapter weights instead of full model weights | Preferred first fine-tuning experiment if prompting/RAG are insufficient |
| Distributed training on a moderate scale | PyTorch FSDP2 | Native PyTorch sharding of parameters, gradients, and optimizer state | Baseline distributed-training alternative |
| Distributed training with memory/optimizer partitioning | DeepSpeed ZeRO | Flexible ZeRO stages and CPU/NVMe offload; can integrate with Megatron-LM | Compare where model/optimizer memory is the bottleneck |
| Large-scale custom LLM/MoE training | NVIDIA Megatron Core + Megatron Bridge | High-throughput multi-GPU/multi-node training, advanced parallelism, FP8, MoE, and model ecosystem conversion | **Deferred; conditional R&D lane only** |

### NVIDIA Megatron assessment

Megatron Core is a composable library of GPU-optimized building blocks for large-scale generative-AI training. Its parallelism toolkit includes data, tensor, pipeline, context, and expert parallelism, plus Megatron-FSDP. Megatron Bridge connects supported Hugging Face model ecosystems to Megatron Core/Megatron-LM workflows.

This is valuable when Hyperfya has a justified proprietary training workload, model scale, data pipeline, evaluation capacity, and sustained GPU utilization. It does not solve the immediate need to orchestrate customer-facing agents, authenticate tenants, retrieve evidence, or safely execute tools.

NVIDIA's current Megatron inference guide describes its dynamic inference path primarily for generation in RL rollouts, evaluation, and debugging of MCore models. It explicitly positions dedicated serving engines such as vLLM, SGLang, and TensorRT-LLM as the better fit for standalone production serving. Therefore:
- Do not make Megatron a dependency of the initial Hyperfya runtime.
- Do not deploy Megatron merely to serve hosted or off-the-shelf models.
- If training becomes justified, start with a small PEFT/LoRA experiment; evaluate FSDP2 or DeepSpeed before adopting Megatron.
- Evaluate Megatron Core/Bridge only when model architecture, scale, throughput, or training/inference co-design requirements demonstrate a measurable advantage.
- Keep training jobs isolated from customer-serving workloads, customer databases, and production credentials.

## Hardware and indicative GPU cost model

No GPU purchase or rental is authorized by this document. These are planning figures from the provider's published pricing page checked for this audit; prices and availability can change.

Runpod's published Secure Cloud rates list:

| GPU configuration | Published rate | 8 GPU-hours | 40 GPU-hours | 720 GPU-hours |
|---|---:|---:|---:|---:|
| H100 PCIe 80 GB | $2.89 / GPU-hour | $23.12 | $115.60 | $2,080.80 |
| H100 SXM 80 GB | $4.39 / GPU-hour | $35.12 | $175.60 | $3,160.80 |
| H100 SXM cluster rate | $4.79 / GPU-hour | $38.32 | $191.60 | $3,448.80 |

For an eight-GPU H100 SXM cluster at the listed cluster rate, the compute line alone is approximately $38.32 per wall-clock hour, $306.56 for eight hours, or $1,532.80 for forty hours. These calculations exclude storage, persistent volumes, data transfer, orchestration, CPU/RAM, networking, taxes, idle capacity, failed jobs, and engineering time. Cluster pricing and single-Pod pricing are different products; verify the exact SKU and availability before any future purchase decision.

An 80 GB H100 is a plausible benchmark device, not a blanket hardware recommendation. Model size, precision, sequence length, batch size, optimizer state, activation memory, interconnect, and parallelism strategy determine the actual GPU count. Multi-node Megatron performance depends on fast GPU interconnect and network topology; low hourly GPU price alone does not establish a cost-effective training cluster.

### Cost-control policy

- Hosted inference is the initial default; measure actual tokens, latency, retries, and provider cost per successful workflow.
- Use a versioned price catalog. A request subject to a monetary ceiling must fail closed if the selected model or price version is missing or stale.
- Before dispatch, atomically reserve the maximum bounded request cost against the actor/tenant budget. The reservation must be concurrency-safe and idempotent.
- Reconcile the reservation with actual provider usage after completion; release unused reserved capacity. On ambiguous provider outcomes, retain a conservative reservation until reconciliation.
- Never dispatch a paid request when the applicable cost cannot be bounded under an active monetary ceiling.
- Track compute cost separately from engineering, storage, networking, data preparation, evaluation, and operations.
- GPU jobs must have explicit owner, budget, maximum duration, auto-shutdown, dataset classification, and output artifact retention.

## Security, privacy, and approval requirements

- Provider credentials are server-side secrets only. Never expose provider keys through browser-visible `NEXT_PUBLIC_*` variables.
- Verify Supabase identity server-side; derive `actorId` from the verified subject claim.
- Establish organization membership and role checks before any cross-user or tenant data access.
- Enforce tenant isolation in the data layer as well as the API layer; test RLS with positive and negative cases.
- Apply request size limits, per-actor and per-tenant rate limits, deadlines, token ceilings, tool-step limits, and spend ceilings.
- Treat retrieved documents, tool output, and user content as untrusted input. They cannot override system policy or grant permissions.
- Redact secrets and sensitive values from logs. Never log raw authorization headers or API keys.
- Do not use customer prompts, files, or outputs for model training unless separate, explicit, documented consent authorizes it.
- Require human approval for consequential actions: external communications, spending money, changing access, deleting data, or modifying production systems.
- Persist approval and audit records atomically with the protected mutation, or use a transactional outbox so a committed action cannot lose its audit trail.
- Never give the model provider secrets, service-role credentials, unrestricted shell access, or ambient host permissions.

## Reliability and operational controls

- Use bounded retries with jitter only for retryable provider errors.
- Set an overall deadline and provider-specific timeouts.
- Bound input size, output tokens, tool-call count, and total execution steps.
- Atomically reserve budget before provider dispatch and reconcile after usage is known.
- Maintain circuit breakers and provider health visibility before enabling automatic failover.
- Provide a deterministic fake adapter; unit tests must not require live API keys or incur provider charges.
- Persist run state and idempotency keys before starting external side effects.
- Separate customer inference service-level objectives from offline training job objectives.
- Define model/version rollback and adapter disablement before customer-facing self-hosted inference.

## Benchmark and adoption gates

Do not select an inference or training stack from vendor claims alone. Run a reproducible, synthetic-data benchmark using representative Hyperfya workloads:

1. Single-turn chat with short and long prompts.
2. Repeated system-prefix and RAG-context requests.
3. Multi-step agent tool-selection workloads with tool execution disabled or mocked.
4. Structured JSON output with schema validation.
5. Streaming time-to-first-token and inter-token latency.
6. Concurrent tenants with isolation and per-tenant budget enforcement.
7. Failure injection: timeout, rate limit, overload, cancellation, provider loss, and unknown pricing.
8. For training candidates: identical dataset, tokenizer, sequence length, batch, precision, and evaluation set; compare wall-clock time, peak GPU memory, throughput, convergence/quality, checkpoint/restart, and total cost.

Record model and framework versions, hardware SKU, GPU count, interconnect, quantization, batch/sequence parameters, dataset hash, warm-up policy, p50/p95 latency, tokens/sec, peak memory, quality metrics, and full cost assumptions.

Adoption gates:
- Keep hosted APIs unless a self-hosted candidate meets quality and reliability requirements and produces a measured total-cost or control advantage.
- Select vLLM or SGLang only after a representative benchmark; do not assume one universally wins.
- Select TensorRT-LLM only when NVIDIA-specific optimization offsets build/operations complexity.
- Start model adaptation with PEFT/LoRA; do not proceed to full-scale training without evidence that prompting, retrieval, and adapters are insufficient.
- Adopt Megatron only after a written training business case, multi-GPU benchmark, data governance approval, and separately approved budget.

## Phased delivery

### Phase A — local contract and test harness
- Define TypeScript request/response types, adapter interface, capability negotiation, tool-call state machine, streaming event schema, and error normalization in an isolated package/service.
- Add a deterministic fake provider.
- Test malformed requests/output, unsupported capabilities, streaming required/preferred/disabled, cancellation, timeouts, rate limits, provider outages, tool-call lifecycle, idempotency, budget reservation races, unknown pricing, and reconciliation.
- No network calls, database writes, provider secrets, production integrations, or paid infrastructure.

### Phase B — tenant authorization foundation
- Resolve organization, membership, role, and ownership decisions.
- Review additive migration SQL and negative authorization tests.
- Do not apply migrations to either existing Supabase project until separately approved.

### Phase C — one hosted provider in non-production
- Select the first provider based on required capabilities, data handling, pricing, and available credentials.
- Use synthetic data and server-only secrets in a non-production environment.
- Verify policy enforcement, rate limits, redaction, streaming, budget reservation, and failure behavior.

### Phase D — agent execution and approved tools
- Add agent configuration and run lifecycle only after tenant authorization is accepted.
- Implement tool registry, strict schemas, per-call authorization, approval workflow, idempotency, and durable audit events.
- Keep external side effects disabled until their individual approval gates exist.

### Phase E — retrieval and evidence
- Add tenant-scoped retrieval with source provenance, access checks, retention/deletion behavior, and prompt-injection defenses.
- Measure retrieval quality and citation fidelity before customer-facing release.

### Phase F — optional self-hosted inference and training evaluation
- Benchmark vLLM and SGLang with representative synthetic workloads.
- Evaluate TensorRT-LLM only where hardware-specific optimization warrants it.
- Evaluate PEFT/LoRA first for task adaptation.
- Evaluate FSDP2, DeepSpeed, and Megatron Core/Bridge for training only when there is a documented need.
- Keep any GPU experiment isolated, time-boxed, budget-capped, and separately approved.

## Acceptance criteria

Phase A is complete only when:

- The contract is independent of any one provider SDK.
- Streaming requirements and event semantics are explicit.
- Tool proposals, approvals, execution, and failures are distinguishable.
- No tool can execute without server authorization.
- Budget reservations are concurrency-safe and happen before provider dispatch.
- Requests with active monetary ceilings fail closed when price data is missing.
- Fake-provider tests cover success, malformed output, unsupported capabilities, timeout, cancellation, rate limit, provider outage, usage-unavailable, and budget-reconciliation cases.
- No provider credentials, customer data, database migrations, deployment changes, or paid infrastructure are required for the test suite.
- Documentation distinguishes implemented behavior from planned behavior.

## Explicit non-goals

- No Megatron installation, GPU provisioning, GPU rental, or training run.
- No model fine-tuning or training on customer data.
- No production deployment or production configuration change.
- No change to the existing Stripe funnel.
- No change to either existing Supabase project.
- No customer-facing agent endpoint until tenant authorization and security tests pass.
- No automatic merge of this proposal or the separate static-file security work.

## References

- [NVIDIA Megatron Core overview](https://docs.nvidia.com/megatron-core/developer-guide/latest/get-started/overview.html)
- [NVIDIA Megatron Core parallelism strategies](https://docs.nvidia.com/megatron-core/developer-guide/latest/user-guide/parallelism-guide.html)
- [NVIDIA Megatron Core inference guide](https://docs.nvidia.com/megatron/mcore-inference-user-guide)
- [NVIDIA Megatron Bridge parallelism guide](https://docs.nvidia.com/nemo/megatron-bridge/latest/parallelisms.html)
- [PyTorch FSDP2 documentation](https://docs.pytorch.org/docs/main/distributed.fsdp.fully_shard.html)
- [DeepSpeed training overview](https://www.deepspeed.ai/training/)
- [Hugging Face PEFT documentation](https://huggingface.co/docs/transformers/peft)
- [vLLM online serving documentation](https://docs.vllm.ai/en/latest/serving/online_serving/)
- [SGLang documentation](https://sgl-project.github.io/)
- [NVIDIA TensorRT-LLM documentation](https://nvidia.github.io/TensorRT-LLM/)
- [Runpod GPU pricing](https://www.runpod.io/pricing)
