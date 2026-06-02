---
"@strait/ts": minor
---

Close drift between the SDK and the Strait service across the worker, serve, and REST surfaces.

### Worker protocol
- Add `assignmentId` and `attempt` to `TaskAssignment`, `TaskResult`, and `InFlightTask`, matching the upstream `worker.proto`. The worker now echoes the server-assigned values back on results and on the reconnect in-flight snapshot, enabling at-least-once delivery correlation. Worker `RunContext.attempt` now reflects the real delivery attempt instead of always `1`.
- `check:proto` gains an `--upstream-remote` mode that fetches the upstream proto from GitHub and fails on drift, so future divergence is caught instead of silently passing the local pin.

### Serve handler
- Surface previously-dropped push headers on `RunContext`: `secrets` (`X-Secret-*`), `previousError` (`X-Previous-Error`), `lastCheckpoint`/`lastCheckpointAt` (`X-Last-Checkpoint`/`X-Checkpoint-At`), and `trace` (`traceparent`/`tracestate`/`sentry-trace`/`baggage`).
- When `@opentelemetry/api` is installed, the handler runs inside the extracted trace context so handler spans link to the server trace.
- Route by `X-Job-ID` when the server has not sent `X-Job-Slug` and the job was registered in-process, unblocking multi-job endpoints. `defineJob` now exposes `jobId` once registered.

### REST contracts
- Regenerate from the current service spec: add the Jobs endpoint management (`endpoint`, `verifyEndpoint`), `secrets.get`, and additional Audit operations; drop the removed `analytics.compute`, `analytics.costs/by-machine`, `cost-estimate`, and `plans` operations.
- Fix `client.workers.disconnect` to call `DELETE /v1/workers/{workerID}` (was a stale `POST .../disconnect`) and return the server's response map.
- `generate:contracts` and `validate:contracts` accept a `STRAIT_OPENAPI_URL` override; admin DLQ/outbox surfaces are pruned from the public SDK.

### Breaking changes
- Removed the dead `plans` and `referrals` domain re-exports from `@strait/ts` (the service no longer exposes them).
- `client.workers.disconnect` now returns a string map rather than a fixed `{ id, disconnected_at }` shape.
