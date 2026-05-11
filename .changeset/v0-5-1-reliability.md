---
"@strait/ts": patch
---

0.5.1 — reliability + ergonomics release. Strictly additive.

A second pass over the SDK after the 0.5.0 security work surfaced a
separate cluster of reliability gaps. None of these change existing
public types; the only behavior shift for existing callers is that
**idempotent HTTP requests now retry on transport errors by default**
(opt-out via `autoRetry: { transport: { enabled: false } }`).

Highlights:

- **HTTP transport retry + circuit breaker.** `TransportError` (DNS,
  TLS reset, abort) now retries with exponential + jittered backoff
  for `GET` / `HEAD` and for mutations that carry an
  `Idempotency-Key` header. A new optional `circuitBreaker` config
  trips after consecutive 5xx / transport failures and short-circuits
  subsequent calls until the half-open probe succeeds.
  (`src/internal/http/client.ts`, `src/composition/circuit-breaker.ts`)
- **Worker reconnect ceiling.** `BackoffConfig.maxAttempts` caps the
  reconnect loop; on exhaustion the new `WorkerOptions.onPermanentFailure`
  fires and the worker stops. Default remains "retry forever".
  (`src/worker/reconnect.ts`, `src/worker/client.ts`)
- **Hot-path allocations.** Moved per-task `new TextDecoder()` /
  `new TextEncoder()` in the worker dispatcher to module-level
  singletons. Replaced the O(n²) `setChunks(prev => [...prev, chunk])`
  in `useLLMStream` with a stable ref + version counter. Added an
  opt-in `coalesceMs` window on `useFetchSSE` for batching events
  into a single React commit. (`src/worker/dispatch.ts`,
  `packages/react/src/sse/use-llm-stream.ts`,
  `packages/react/src/sse/use-fetch-sse.ts`)
- **Unified `ErrorContext`.** Both `createServeHandler.onError` and
  the new `createWorker.onError` now receive a second `ctx` argument
  with `{ source, phase, runId?, jobSlug?, attempt? }`. Worker
  dispatch failures are sanitized on the wire (`"task execution
  failed"`) and the raw cause is routed to `onError` — mirroring the
  serve handler. (`src/errors.ts`, `src/worker/dispatch.ts`,
  `src/serve/index.ts`)
- **Schema adapters.** New `valibotSchema(...)` first-class export.
  New isolated adapter tests for zod / valibot / effect / custom.
  (`src/schema-adapters/valibot.ts`, `test/{zod,valibot,effect,custom}-schema.test.ts`)
- **Adapter chunked-body E2E.** New tests confirm
  `Transfer-Encoding: chunked` POSTs flow correctly through the
  Express + Fastify adapters and that base64-encoded Lambda bodies
  pass HMAC verification on the decoded bytes. Both adapters return
  413 for oversized bodies. (`test/serve-{express,fastify}-chunked.test.ts`,
  `test/serve-lambda-base64.test.ts`)
- **Bench baseline.** Added `bench/sse-throughput.ts` and
  `bench/dispatch-microbench.ts`, and committed
  `bench/.results/baseline-0.5.json` as a reference for regression
  diffs. Not a CI gate — see `bench/README.md`.

Migration: none required. Callers that rely on `task_result.errorMessage`
containing the raw `error.message` from a thrown handler should switch
to the new `onError` hook instead (the wire payload is now sanitized).
