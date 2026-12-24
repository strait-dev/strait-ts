---
"@strait/ts": minor
---

Everything about a job or a workflow is written next to its handler, and one `register` after a deploy brings Strait in line.

- `defineJob` takes `retry`, `attemptTimeout`, `runTimeout`, `ttl`, `queue`, `concurrency`, `rateLimit`, `debounce`, `batch` and `schedules`. `defineWorkflow` takes `retry`, `budget`, `callTimeout`, `runTimeout`, `versionGonePolicy`, `schedules` and `description`. The input of a schedule has the type that a trigger sends. A wrong setting does not compile, or throws `strait.invalid_config` with its name in `field`.
- **`register(client, app, options)`** takes the app of `defineApp` and `{ url }`, or `{ worker: true }` for an app on a worker. It creates or updates jobs, workflows and schedules, sends only what differs, and never sends what the code leaves out. It deletes a schedule that left the code, and never touches one made by hand. A field that you delete from a schedule in the code goes back to its default. `dryRun: true` writes nothing and says what would change.
- `syncJobs` and `registerWorkflows` are gone: use `register`. `registerFromEnv` takes the app first.
- The handler of a job with a `batch` gets a list of inputs, and a trigger of a job with a `debounce` or a `batch` says with `started` whether there is a run.
- A new job, or a new URL of workflows, without a `signingSecret` is refused, because Strait would make a secret that the handler does not know.
- A schedule for a workflow of a worker that never connected gives `strait.workflow_not_registered`.
- A setting changes the code version hash only when the code sets it. Settings that you move from `register` to `defineWorkflow` keep it.

`strait sync` does not apply the settings of jobs or schedules yet. `register` does. See `docs/register.md` and `docs/migrate-0.8.md`.
