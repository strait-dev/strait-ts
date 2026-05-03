---
"@strait/ts": minor
"@strait/react": minor
---

Pre-launch polish: cleaner generated names, a `ctx.memory` namespace, a real `RunContext` inside `createServeHandler`, and the first test suite for `@strait/react`.

### Breaking (`@strait/ts`)

- Generated function and domain-method names now disambiguate using the parent path segment instead of the trailing one. The old logic produced names like `getSummary`, `getSummaryGet`, `getTopFailingGetV1AnalyticsWebhooksTopFailing`, `getForecastGet`, `listProjectsGet`, and `listDeliveriesGet`. The new names — `getRunsSummary`, `getTagsSummary`, `getWorkflowsSummary`, `getCostsByTrigger`, `getRunsByTrigger`, `getJobsTopFailing`, `getTagsTopFailing`, `getWebhooksTopFailing`, `getCostsForecast`, `getUsageExport`, `listUsageProjects` — are unique and self-describing.
- The legacy `/v1/webhook-deliveries` operations are tagged `Legacy` at the domain layer (`webhooks.listLegacyDeliveries`, `webhooks.retryLegacyDelivery`) so the canonical `/v1/webhooks/deliveries` keeps the clean `listDeliveries` / `retryDelivery`. Run `bun run migrate:names` to rewrite imports.

### New

- **`ctx.memory.*` on `RunContext`** — `get`, `set`, `delete`, `list` against the job-scoped memory store that survives across runs. Same shape as `ctx.state.*` (which stays run-scoped). Wired through `createRunContextFromClient`, the test harness (`record.memoryStore`), and the AI tools (`strait_memory_get`, `strait_memory_set`).
- **`createServeHandler({ client })`** — pass a client and every job invocation receives a fully wired `RunContext`: logger, checkpoint, progress, heartbeat, state, memory, output, spawn — all routed back to the API. Omit it and the runtime calls become no-ops, same as before.

### `@strait/react`

- First test suite: 40 tests covering the provider, every data and mutation hook, both SSE transports, and the realtime trigger flow. The rig uses Bun + happy-dom + `@testing-library/react`.
- Fix: `useFetchSSE` and `useSSE` no longer reconnect-loop when callers pass inline option objects (`headers`, `onMessage`, `eventTypes`). Stable refs replace per-render dependencies inside the `connect` callback.

### Internal

- `test/generated-naming.test.ts` now fails on verb-suffix regressions and full-operation-id suffix patterns.
- `migrate:names` script wired in `package.json`.
