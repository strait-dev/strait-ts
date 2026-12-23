---
"@strait/ts": patch
"@strait/react": patch
---

Safer retries, and answers that were missing.

- `register` compares a job with the one of the environment of the API key when you give no `environmentId`, and creates it there. A slug that a job of another environment has is a `conflict` that names both environments, and nothing is written.
- An empty or blank `idempotencyKey`, `dedupeKey` or key of a REST call is `strait.invalid_input`. Before, a request that was sent again could start a second run.
- One 500, 502 or 504 no longer ends `run.output()` or any other read, or a call with an idempotency key: it is sent again, as after a 503. A write without a key is never sent twice after such an answer or an error of the network, also not a `PUT` or a `DELETE`.
- `run.output({ timeout })`, `run.result()` and `client.waitForRun` use the whole timeout and read the run once more at its end. Before, they gave up as much as one `pollInterval` early.
- `run.messages()` and `client.subscribe` of a run that has ended give its end. Before, they gave nothing. The run hooks of `@strait/react` show it too.
- `testWorkflow` tries a cleanup that fails again, by the retry policy of the workflow.
- An error says that the request was sent again only when it was, and how often.
