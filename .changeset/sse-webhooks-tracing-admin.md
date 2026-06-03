---
"@strait/ts": minor
---

Add real-time streaming, notification webhook verification, outbound tracing, an opt-in admin surface, and drift guards.

### Real-time run events
- `client.subscribeToRun(runId, options)` streams a run's events SSE-first (via `GET /v1/runs/{runID}/stream`) with automatic polling backfill on connect, reconnect, the server's connection cap, and a final drain at terminal status. Events are de-duplicated by id. The standalone polling `subscribeToRun` remains for manual wiring.

### Notification webhooks
- `verifyNotificationWebhook` (and `computeNotificationWebhookSignature`, `parseStraitSignatureHeader`) in `@strait/ts/node` verify Strait notification deliveries, which use 3-part signing (`HMAC-SHA256(secret, "${timestamp}.${deliveryId}.${body}")`, header `t=,d=,v1=`) — distinct from the orchestration/push path handled by `createServeHandler`.

### Outbound distributed tracing
- The HTTP client now injects W3C trace context (`traceparent`/`tracestate`/`baggage`) into outbound requests when `@opentelemetry/api` is installed and a span is active, so server spans link to the caller's trace. On by default; disable with `tracePropagation: false`. No-op when OTel is absent.

### Serve routing
- `createServeHandler({ jobIds })` accepts an explicit job-id → slug map so multi-job endpoints route by `X-Job-ID` even across process boundaries, until the server ships `X-Job-Slug`.

### Admin surface (opt-in)
- New `@strait/ts/admin` subpath exports `createAdminClient` for the dead-letter queue and transactional outbox (operator-only; kept out of the default client).

### Ergonomics & tooling
- `client.workers.listAll()` auto-paginates the workers list.
- `bun run check:proto --upstream-remote` plus a weekly `proto-drift` workflow catch upstream proto drift; `bun run vendor:openapi` + `STRAIT_OFFLINE_VALIDATE=1 bun run validate:contracts` give deterministic, network-free contract validation in CI.
