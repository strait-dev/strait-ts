---
"@strait/ts": minor
---

A run can be canceled and replayed from its handle, many runs start with one call, and a workflow knows its run.

- The run of `trigger`, `run` and `app` has `status()`, `cancel(reason?)` and `replay()`, which gives the new run with the same types. In `@strait/ts/effect`, `status` and `replay` are Effects.
- `client.triggerMany(definition, inputs, options)` starts a run for each input, in order. All inputs are checked before the first is sent, and each has an idempotency key of its own: `idempotencyKeys`, or a new one. When only some inputs get through it fails with the new code `strait.trigger_many_failed`, and `items` of the error say for each input whether it has a run.
- The function of a workflow gets a third argument, `ctx`, with `runId` and `idempotencyKey`. Step keys and code versions do not change.
- **A workflow refuses the options of a job** (`startAt`, `tags`, `maxAttempts`, `batchKey`, `debounceKey`) with `strait.invalid_input`. The types did; plain JavaScript ignored them in silence.
- `client.jobs.bulkTrigger` is retried after a `503` or a network error when each item has an `idempotency_key`.
- `docs/workflows.md` shows how to write a loop that is longer than the step limit, and how to send an event from a step.
