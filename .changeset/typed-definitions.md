---
"@strait/ts": minor
---

Jobs, workflows and events carry their types. `docs/migrate-0.8.md` says how to move.

- **`defineWorkflow({ name })` is now `defineWorkflow({ slug })`**, as for a job. `name` is now an optional text for people.
- A definition carries its slug, input, output and declared errors. `InputOf`, `OutputOf`, `OutputJsonOf` and `ErrorOf` read them. A handler that returns a wrong or missing output field does not compile, and neither does Effect code that fails with an error it did not declare.
- `defineEvent("order.{orderId}.approved", schema)` defines an event once. `step.waitForEvent` and `step.select` take `approved({ orderId })` and check the payload with its schema.
- `defineApp({ jobs, workflows, events })` puts a service in one value. Two definitions of one slug do not compile, there and in `serve()` and `createWorker()`, and a workflow in the place of a job is named as such.
- **A job has no waits.** `ctx.waitForEvent` is gone, and so is the wait of `ctx.spawn`: neither waited, the job started again from the top. Use a workflow, with `step.waitForEvent` and `step.invoke`. The REST calls stay.
- **`ctx.spawn` takes the definition of the job, not its slug**, checks the input, and does not wait for the child.
- **`ctx.continue` is `ctx.continueAsNew`**, and checks its input. **`ctx.output` is `ctx.saveOutput`**, and `OutputOptions` is `SaveOutputOptions`.
- `makeHttpRunApi` and `httpRunApiLayer` of `@strait/ts/effect` take `apiUrl` and `timeout`, for `baseUrl` and `timeoutMs`.
- `defineJob` takes `errors`; `step.invoke` and `step.select` give them as their classes.
- A Zod `z.codec` works as an output; it was refused by mistake. A parent gets the decoded output of a job and of a workflow, such as a `Date`. **An output schema that does not take the JSON of what it gives does not compile, or ends the run with `strait.invalid_output`.** Use `z.codec`, or `Schema.DateFromString` for `Schema.Date`.
- **An event payload that is `null` goes through the schema of the wait.** Before, it looked like a timeout. In the Effect API it is `Option.some(null)`.
- An error about a step, such as `strait.invalid_step`, starts its stack at your line.
- The types `JobTarget`, `TargetErrors`, `SpawnOptions` and `WaitForEventOptions` are gone.
