---
"@strait/ts": minor
"create-strait": patch
---

Tests that know your types, one retry policy and one run context. The table with every name is in `docs/migrate-0.8.md`.

- **`run.sendEvent` of `testWorkflow` takes an event of `defineEvent`**, or `{ event, schema }` for a wait with a plain key. A payload that the schema refuses does not compile, and fails with `strait.test_invalid_payload`.
- **`run.resolveInvoke(step, child, result)` takes the definition of the child**, and its output or one of its declared errors. An error that the child does not declare fails with `strait.test_invalid_error`.
- **`testWorkflow(workflow, input, options)`** takes the input second, as `strait.trigger` and `testJob` do. It was a field of the options.
- `error.data` of `testJob` and `testWorkflow` has the type of the declared errors. The data of another error is in `undeclaredData`.
- **One `RetryPolicy` for `step.run`, `register` and `testWorkflow`**: `maxAttempts`, `initialDelay`, `maxDelay`, `delays`, `giveUpAfter`, `jitterPct` and `retryOn`, with durations. **A number of a delay was seconds and is now milliseconds**, so write the unit. An old name is refused, and so is a value that Strait does not take.
- `ctx.memory.set` takes `ttl` and `ctx.progress` takes `eta`, for `ttlSecs` and `etaSecs`.
- `ctx` of a job has `idempotencyKey` and `deadline`, in `serve()`, on a worker and in `testJob`. On a worker the deadline is the timeout of the call when that comes first.
- `JobContext` is gone: a plain `{ slug, run }` job of `serve()` gets the values of `RunContext`, without the run token. Use `defineJob` for the calls of the run.
- `DeclaredErrorTypeId` and `DeclaredError` are gone: throw an error of `defineError`.
- `SchemaInput<A>` is `AnySchema<A>`.
- `@strait/ts/effect`: the types have no prefix `Effect`, such as `Step`, `Branches`, `StepInfo` and `Client`.

What is sent to Strait, the step keys and the code version do not change.
