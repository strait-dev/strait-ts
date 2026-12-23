---
"@strait/ts": minor
---

`checkDeploy` says before a deploy which open workflow runs the new code would break, and at which step.

- `checkDeploy(client, app, options?)` of `@strait/ts` and `@strait/ts/effect` reads the saved steps of every open run and runs your code over them, in the engine that runs it in production. Each run is `ok`, `breaks` with the step and the kind of mismatch, or `not_checked` with the reason. The answer is `ok` only when every run was checked and fits.
- It starts no step, writes nothing and gives no input or result of a run. A key with `runs:read` and `workflows:read` is enough. The code between the steps does run.
- `runCheckDeploy(client, app, options?)` of `@strait/ts/node` is the form for CI: it prints the runs that are not `ok` and sets the exit code. A run that could not be checked gives 1, or only a line with `unchecked: "warn"`.
- `testWorkflow.fromRun(workflow, { client, runId })` checks one real run in a test, and `{ journal, input }` one from a file.

See `docs/check-deploy.md`.

`client.runs.list({ query: { statuses } })` works with more than one status. Before, the server refused it with `bad_request`.
