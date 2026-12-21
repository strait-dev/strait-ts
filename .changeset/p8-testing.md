---
"@strait/ts": minor
---

`@strait/ts/testing`: a test engine for workflows and jobs, offline and in milliseconds.

- `testWorkflow(workflow, { input, journal, now, codeVersion, retry })` runs a workflow on the production core against
  Strait in memory, with a clock that moves only when the test says so. The handle has `drive()`, `advance(by?)`,
  `sendEvent(event, payload?)`, `resolveInvoke(step, result)`, `crash(at?)`, `replaceCode(workflow)`, `journal()` and
  `outcome()`. Retries, failed calls, code that no longer fits the journal and cleanup runs follow the rules of the
  server.
- `testJob(job, input, options?)` runs one attempt of a job on an in-memory run API and lists every call it made.
- `TestEngineError` has stable codes: `strait.test_no_wait`, `strait.test_not_json`, `strait.test_invalid_journal`,
  `strait.test_invalid_option`, `strait.test_not_a_workflow` and `strait.test_runaway`.
- Fix: an event filter of `step.waitForEvent` sends its values as text, as Strait's filter takes them: a number or a
  boolean as its text, and `null` as a field that is null or absent. Before, such a filter ended the run with
  `strait.protocol_error`.
- The HTTP recorder of `@strait/ts/node` records `metadata.sdkVersion` from the package, and a replay that runs out
  or does not match rejects with a `StraitError` of code `strait.replay_exhausted` or `strait.replay_mismatch`
  (new in `SDK_ERROR_CODES`). A `saveToFile` that cannot write rejects with `strait.invalid_input`.
