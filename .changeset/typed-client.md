---
"@strait/ts": minor
---

Trigger jobs and workflows with their types. `docs/client.md` is the guide.

- `strait.trigger(job, input, options?)` starts a run of a job or a workflow. It checks the input before it sends it, and needs no id: it finds the slug itself. The run has `output()`, `result()` with the declared errors as typed values, and `messages()`.
- With `debounceKey` or `batchKey` the result says that there may be no run yet: check `started`.
- `strait.run(job, runId)` gives a run again from its id, with its types.
- `strait.sendEvent(approved({ orderId }), payload)` sends an event of `defineEvent`, after a check of its payload.
- `createClient<typeof app>()` gives `strait.app.jobs["send-email"].trigger(input)` and the same for workflows, to code that has only the type of the app.
- `makeClient` of `@strait/ts/effect` has the same calls as Effects and Streams.
- New error codes: `strait.run_failed`, `strait.trigger_buffered` and `strait.invalid_output`.
