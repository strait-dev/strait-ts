---
"@strait/ts": minor
---

0.6.0 — Effect.gen migration of serve + worker internals.

The serve handler and worker dispatcher now run their pipelines as
`Effect.gen` programs internally; the public surface
(`createServeHandler`, `createWorker`) is unchanged and still
Promise-based. This is the foundation for structured cancellation,
typed deadlines, and uniform error handling across the SDK.

Highlights:

- **Worker dispatcher → Effect.gen.** Each step (HMAC verify, run-token
  check, payload decode + schema parse) is now a typed
  `Effect.Effect<_, PreflightFail>`. The user-supplied `run` handler is
  wrapped in `Effect.tryPromise` + `Effect.timeoutFail` so the server's
  `task_assignment.timeoutSecs` budget is enforced inside the SDK
  rather than relying on user code. On timeout, the dispatcher aborts
  the `AbortController` it handed to `ctx.signal`, the wire payload is
  sanitized to `"task execution failed"`, and `WorkerOptions.onError`
  receives a `TaskRunError` with `timedOut: true`.
  (`src/worker/dispatch.ts`, new `TaskRunError` in `src/errors.ts`)
- **Serve handler → Effect.gen.** The full webhook lifecycle (method
  check, signature verify, header extraction, body parse, job lookup,
  schema validation, hook invocation) is now a single `Effect.gen`
  pipeline behind `Effect.runPromise`. New optional
  `executionTimeoutMs` config on `createServeHandler` enforces a
  per-request budget through `Effect.timeoutFail`; on timeout the
  handler returns `504 Gateway Timeout`, fires `onError` with a
  synthetic timeout error carrying the budget, and the wire body is
  sanitized.
  (`src/serve/index.ts`)
- **`TaskRunError`** (`src/errors.ts`) — new internal tagged error
  surfaced via `WorkerOptions.onError`. Carries the raw `cause` from
  user code and an optional `timedOut: boolean` flag. The wire payload
  remains sanitized — this is the mirror of M-5 from 0.5.0 on the
  serve side, just now reified as a tagged class.
- **New tests.** `test/worker-effect-timeout.test.ts` (timeout fires;
  controller aborts; onError sees TaskRunError(timedOut)),
  `test/serve-effect-timeout.test.ts` (504 + onError + raw error
  message references budget). All prior worker + serve tests pass
  unchanged.

Migration: no public API changes. Existing `createServeHandler` and
`createWorker` callers do not need code changes. Two behavioural notes:

1. **Worker dispatch now enforces `timeoutSecs`.** Before, the SDK
   trusted user code to honour `ctx.signal`. As of 0.6.0, the
   dispatcher itself terminates the Effect at the deadline and reports
   a `TaskRunError({timedOut: true})` to `onError`. Callers whose jobs
   exceeded the server-side budget and relied on the prior unbounded
   behaviour should either raise `timeoutSecs` server-side or update
   their handlers to finish within the assigned window.
2. **Stack traces inside `onError` now flow through Effect's
   `Cause` machinery.** The dispatcher unwraps the cause so observers
   still receive the raw `Error` (not a `Cause` wrapper), but
   intermediate frames inside `effect/dist/...` may now appear in
   stacks. This is cosmetic; the captured `error.message`,
   `error.name`, and any custom fields are preserved.

Internal-only changes that didn't make the cut for the changelog
above: dropped per-task helper closures in favour of pure helpers on
the module surface (cleaner stack traces), and shrank the dispatch
hot path by moving result-message construction into a tiny pure
helper.
