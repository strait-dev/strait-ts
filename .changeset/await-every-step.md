---
"@strait/ts": minor
---

Workflows, child outputs and AI reports no longer fail in silence.

- **A run that ends with a step nobody awaited now fails** with `strait.step_not_awaited`, also when the step worked. The error names the step. Before, the run completed and the result or error of the step was lost. Add the missing `await` before or together with this upgrade: it changes no step key, so runs in flight go on. See "Await every step" in `docs/workflows.md`.
- `code_changed` names the saved steps the code did not meet and the new steps it met in their place.
- `step.invoke`, and an `invoke` of `step.select`, check the output of the child with its output schema. An output that does not fit gives `strait.invalid_result`, which names the step. A job with an Effect Schema gives the decoded value as JSON, as the types say: a `Schema.NumberFromString` field is now a number, and fields the schema does not name are left out.
- An event payload or a saved result that does not fit its schema ends the run with `strait.invalid_result` and the field. Before, the run was tried again and ended with an error without a type.
- `ctx.reportCost` keeps the sum of the execution and sends the total, as the API asks. Before, each report replaced the one before, so a run kept only its last cost.
- `@strait/ts/ai`: the text of a stream arrives in order with the last chunk last, and a streamed call reports its usage and cost. A report that fails is logged once and never breaks the call of the model.
- `@strait/ts/testing`: `resolveInvoke` refuses an output that the output schema of the child refuses, with `strait.test_invalid_output`.
- `@strait/ts/ai` logs the name of each tool call and the size of its input. The input itself, which may hold personal data, is logged only with `logToolInputs: true`. Before, it always was.
