---
"@strait/ts": minor
---

Code-first workflows on workflow protocol 1.0.

- `defineWorkflow({ name, errors }, async (input, step) => ...)` from `@strait/ts`, and the same with code that is an
  `Effect` from `@strait/ts/effect`. Steps: `run`, `sleep`, `sleepUntil`, `waitForEvent`, `invoke`, `all`, `race`,
  `select`, `patched` and `defer`. A step in the journal gives its saved result and does not run again; results are
  what JSON makes of them, and results over the inline limit go by reference, checked by SHA-256.
- `defineError(type, { data, retry })` declares an error: one class with `_tag` equal to its type, thrown and caught
  with `instanceof` in Promise code and failed and caught with `Effect.catchTag` in Effect code. Any other error of a
  step is a `WorkflowError`.
- `serve({ workflows, codeVersion })` runs workflow calls: it checks the signature, the headers against the body, the
  protocol version, the call, a claim that came before, the workflow and the code version, and answers with the
  outcome. `createWorker({ workflows })` runs them on the worker stream, with saves as `step_save`.
- A call of another protocol version is refused with `protocol_unsupported`; a save that Strait answers with
  `upgrade_required` ends the call failed and says to update `@strait/ts`.
- `ServeConfigError` has the codes `strait.duplicate_workflow` and `strait.unreadable_environment`.
