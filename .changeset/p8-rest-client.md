---
"@strait/ts": minor
---

The REST client, the job runtime and pipelines on strait v2.

- `createClient({ baseUrl, apiKey, timeoutMs?, retry?, headers?, fetch? })`
  is generated from the pinned `contracts/openapi.json`: 331 operations in
  35 domains, request and response types in the `Api` namespace. Methods
  reject with one `StraitError` whose `code` is stable and whose message
  says the fix. The API key is never printed.
- Retries: 429 always, after `Retry-After`; 503 and network errors only for
  reads and calls with an `Idempotency-Key`. An operation that takes a key
  gets one when none is given, the same on every retry.
- `client.paginate`, `client.waitForRun`, `client.triggerAndWait` and
  `client.subscribe` replace the composition helpers.
- `defineJob({ slug, input, output? }, handler)` returns a job that is both
  a `ServeJob` for `serve()` and a `WorkerJob` for `createWorker()`. The handler's `ctx` calls `/v2/sdk/runs/{run_id}/...` with the
  run token: logs and annotations as batched events, progress, heartbeats
  every 30 seconds, checkpoints, outputs, run data (`ctx.data`), job memory,
  spawn, continue, waitForEvent, cost and chunks. `claim_lost` and
  `run_ended` end the attempt: the call rejects, `ctx.signal` aborts, and
  nothing more is sent.
- `definePipeline` and `registerPipeline` create pipelines on
  `/v2/pipelines`.
- Removed: `@strait/ts/admin`, the v1 domains and high-level API, middleware,
  request dedup, the circuit breaker, Result variants, `createMockClient`,
  `withRetry`, `withIdempotency`, the cost tracker, checkpoint resume, the
  deployment helpers, trace propagation on REST calls, and the v1
  `TaskRunError`, `SignatureError` and `ReplayWindowError` classes.
- `STRAIT_API_URL` is read before `STRAIT_BASE_URL`.
