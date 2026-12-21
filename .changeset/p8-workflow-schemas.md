---
"@strait/ts": minor
---

Workflow schemas: `defineWorkflow({ name, input, output, errors })`, and an Effect Schema in every schema slot.

- `input` and `output` of `defineWorkflow` are optional schemas, in both flavors and in the test engine. The input is
  checked at the start of each call, before any step; an input that does not fit ends the run with
  `strait.invalid_input`, never tried again, naming the field in `data.field`. The output is checked before the run
  completes; one that does not fit ends it with `strait.invalid_output`. The types of the code come from the schemas,
  and `InputOf` and `OutputOf` of such a workflow are what a caller sends and gets (the encoded side).
- The JSON Schema of `input` is the workflow's `input_schema` in registration and in the describe answer; the JSON
  Schema of `output` is its `result_schema` in the describe answer. Both count in the code version hash.
  `register`, `registerWorkflows` and `resolveCodeVersion` take workflows of `defineWorkflow` as `serve()` does, so
  they send and hash what `serve()` reports.
- Every schema slot of the workflow API takes an Effect Schema as it is, or any Standard Schema, as `defineJob` does:
  `input`, `output`, the `data` of `defineError`, and the `schema` of `step.run`, `step.waitForEvent` and an event
  wait of `step.select`. An Effect Schema encodes what the code gives before it is saved or sent and decodes what
  comes back. A value in a schema slot that is not a schema is refused with `strait.invalid_step`.
- `@strait/ts/effect`: the error channel of a step names `UndeclaredError` (a `WorkflowError` whose `_tag` is
  `"WorkflowError"`), so a declared error stays in the error union next to the errors of other steps and of other
  branches of `step.all`, and `Effect.catchTag` takes it. A `WorkflowError` has the `_tag` `"WorkflowError"` at run
  time.
- `step.patched(id)` with the id of a step of the same branch, or a step named as a patch id, is refused with
  `strait.invalid_step` before anything is saved, instead of giving both one step key and ending the run
  `code_changed`. Journals saved before stay valid.
