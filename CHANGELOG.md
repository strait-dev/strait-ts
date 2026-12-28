# @strait/ts

## 0.8.4

**New security feature: signed workflow calls.** Give a worker the signing secret of workers, and it runs only the workflow
calls that Strait signed. It needs Strait server 2.1.0 or later: update the server first. A worker without the secret works
as before, and nothing in your code has to change.

- Set the secret as `STRAIT_WORKER_SIGNING_SECRET`, or pass `workerSigningSecret` to `createWorker`. A list takes two secrets while one
  rotates. It is another secret than that of your jobs, which stays in `STRAIT_SIGNING_SECRET`.
- A call without a valid signature is refused before any of your code runs. The log and `onNotice` say why, with a code such as
  `strait.unsigned` or `strait.invalid_signature`.
- `client.workers.rotateSigningSecret`, `getSigningSecret` and `deleteSigningSecret` make, read the dates of and delete the secret.
- "Signed workflow calls" in `docs/worker.md` says how to turn it on.

## 0.8.3

**Set `STRAIT_API_URL` before you update.** An app without it now gets an error that says to set it. Before, the SDK sent the API key to
`https://api.strait.dev`, where there is no server for you.

- **There is no default API URL.** Without the `apiUrl` option, `STRAIT_API_URL` or `STRAIT_BASE_URL`:
  - `createClient`, `createBrowserRoute`, `registerFromEnv` and a worker do not start.
  - `serve()` with workflows does not start (`strait.missing_api_url`).
  - `serve()` with jobs only starts. A call that needs the API, for `ctx` data, checkpoints and logs or for a large value, fails with
    `strait.missing_api_url` and is not retried. A job that uses none of these runs as before.
  - `readStraitEnv().apiUrl` is `undefined`, and its type is now `string | undefined`.
- A webhook passes `verifyRequest` with the old secret while the secret rotates. Strait sends that signature as `X-Strait-Signature-Old`,
  and the SDK read only `X-Strait-Signature-Previous`. It reads both now.
- Jobs behind `toCloudflareHandler`, or `serve({ env })`, use the `STRAIT_API_URL` of those variables. Only workflows did; jobs
  called `https://api.strait.dev` unless you passed `apiUrl`.
- The README and the guides describe Strait as it is today: open source and self-hosted.

## 0.8.2

Fixes from the first full tests with the Strait v2 server. Nothing to change in your code.

- `run.messages()` and `client.subscribe` end when the run ends. They read a field that the server does not send, so a loop over them saw no status and waited for ever. The last message has the output, as before. A status change that the server sends twice is given once.
- A retry of a job on a worker gets `ctx.lastCheckpoint`, `ctx.lastCheckpointAt` and `ctx.previousError`, as behind `serve()`. They were always empty there. It needs a Strait server of 2026-12-26 or later.
- `register` uses `STRAIT_SIGNING_SECRET` when you pass no `signingSecret`, as `serve()` and the worker do. Before, Strait made a secret for the new jobs of a worker that the worker did not know, so it refused each run. A job that exists keeps its secret: `docs/register.md` says how to change it.
- A call whose idempotency key is still being processed waits for that request and gets its answer. It failed with `conflict` when a slow request was sent again.
- New option `allowHttp`, and `STRAIT_ALLOW_HTTP=true`, for a self-hosted Strait on plain `http://` in a private network. It stays refused without them.
- `client.paginate(client.runs.list, { query: { status: "failed" } })` compiles: it took no filter but `cursor`.
- A worker with only workflows tells Strait that it runs no jobs, so it gets none.

## 0.8.1

Two fixes for a worker whose code does not follow `ctx.signal`. Nothing to change in your code.

- A worker counts the handler of a `defineJob` job until it returns. After a cancel or a timeout its slot was free at once, so such code could run next to more calls than `slots`. A job written as `{ slug, run }`, a tool and `step.run` already kept their slot.
- A worker tells Strait at once when a call that was canceled or ran out of time keeps its slot, when that slot is free again, and after a reconnect. It waited for the next heartbeat, up to 10 seconds, and Strait could send it calls that had to wait.

## 0.8.0

Your types go with a run from the trigger to the handler, the child, the event, the output and the React page. The
settings of a job are in its code. Many names changed: follow [`docs/migrate-0.8.md`](./docs/migrate-0.8.md), a list of steps
in the order to do them. A Strait v2 server is needed, as for 0.7.

Runs that started on 0.7.2 go on: the step keys, the journal and the wire protocol did not change. Two changes can end a run
that passed before, so look for them first: a step that nobody awaits, and a number of seconds in a retry delay, which is
now milliseconds.

### Types from end to end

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

### A typed client

Trigger jobs and workflows with their types. `docs/client.md` is the guide.

- `strait.trigger(job, input, options?)` starts a run of a job or a workflow. It checks the input before it sends it, and needs no id: it finds the slug itself. The run has `output()`, `result()` with the declared errors as typed values, and `messages()`.
- With `debounceKey` or `batchKey` the result says that there may be no run yet: check `started`.
- `strait.run(job, runId)` gives a run again from its id, with its types.
- `strait.sendEvent(approved({ orderId }), payload)` sends an event of `defineEvent`, after a check of its payload.
- `createClient<typeof app>()` gives `strait.app.jobs["send-email"].trigger(input)` and the same for workflows, to code that has only the type of the app.
- `makeClient` of `@strait/ts/effect` has the same calls as Effects and Streams.
- New error codes: `strait.run_failed`, `strait.trigger_buffered` and `strait.invalid_output`.

### One name and one form for every option

**Breaking.** The old names do not compile, and at run time an error says the new one. The table with every name is in `docs/migrate-0.8.md`.

- Every length of time takes milliseconds or a duration such as `"30s"`, `"5m"` or `"7d"`, and its name has no `Ms`: `timeout`, `pollInterval`, `maxDelay`, `heartbeatInterval`, `drainTimeout`, `initialDelay`.
- `createClient`: `baseUrl` is `apiUrl`, and `retry.attempts` is `retry.maxRetries`.
- `serve({ secret })` is `serve({ signingSecret })`, as on the worker.
- A workflow of `register`: `budgetMs`, `timeoutMs` and `runTimeoutMs` are `budget`, `callTimeout` and `runTimeout`. A value the server refuses is refused before the call.
- `defineTool`: `describe` is `description`. `defineTool` and its types are only in `@strait/ts`.
- The messages of `client.subscribe` have `runId` and `eventId`.
- `createClientFromEnv` is gone: `createClient()` reads the environment.
- `verifyRequest`, its types and `SIGNATURE_TOLERANCE_SECONDS` are only in `@strait/ts/serve`. `errorLink`, `RunMeta` and the `ClientOptions` of the root are gone.
- `@strait/react`: `useStraitConnection({ intervalMs })` is `useStraitConnection({ pollInterval })`.

What is sent to Strait, the step keys and the code version do not change.

### A client from the environment, tools without the worker

A client without setup, tools without the worker, and typed errors in React.

- `createClient()` takes no arguments when `STRAIT_API_KEY` is set. It reads `STRAIT_API_URL` too, else it calls `https://api.strait.dev`. An option wins over its variable. Without a key it throws `strait.invalid_config`, which names the option and the variable. `makeClient()` and `clientLayer()` of `@strait/ts/effect` do the same.
- **`createClient({ apiKey })` throws in a browser**, where every visitor can read the key. Call a route of your server that adds the key, and pass the session of the visitor in `headers`.
- `defineTool` is in `@strait/ts`, so a package with only tools needs no gRPC package.
- The output of a tool is checked as you wrote it: `{ state: "open" }` fits an output of `"open" | "shut"`, and a wrong literal does not compile.
- An app with `declaration: true` can export a function that returns an answer of the client. The new entry `@strait/ts/api` gives the types their names.
- `@strait/react`: every hook gives its error as `StraitError | null` with `code`, `status` and `message`. It was `unknown`, and `undefined` when there was none. A stream address that answers no 2xx gives `strait.http_status`.
- `@strait/react`: the types of `useTriggerJob` and `useCancelRun` are right; they were `any` in a project with `skipLibCheck`.

Names that left the root entry:

| Before | Now |
| -- | -- |
| `zodSchema(schema)`, `valibotSchema(schema)`, `standardSchema(schema)` | `schema`, as it is |
| `isStandardSchema`, `StandardSchemaValidationError`, `ZodSchemaLike` | gone; a value that does not fit is a `StraitError` of code `strait.invalid_input` |
| `straitError(code, message)` | `new StraitError({ code, message })` |
| `detachedRunContext` | `testJob` of `@strait/ts/testing` |
| `createRunContextFromClient` | gone; the handler gets its `ctx` |
| `createPipelineRequest` | `registerPipeline`, or `createPipelineRequest` of `@strait/ts/effect` |
| `resolveCodeVersion` | `resolveCodeVersion` of `@strait/ts/node` |

A job whose `input` had a wrapper sent no JSON Schema of it. Without the wrapper it does. When neither your app nor its host sets a code version, that version is a hash of the definitions and changes with it: see `docs/schema-adapters.md`.

### Settings and schedules in code, and one `register`

Everything about a job or a workflow is written next to its handler, and one `register` after a deploy brings Strait in line.

- `defineJob` takes `retry`, `attemptTimeout`, `runTimeout`, `ttl`, `queue`, `concurrency`, `rateLimit`, `debounce`, `batch` and `schedules`. `defineWorkflow` takes `retry`, `budget`, `callTimeout`, `runTimeout`, `versionGonePolicy`, `schedules` and `description`. The input of a schedule has the type that a trigger sends. A wrong setting does not compile, or throws `strait.invalid_config` with its name in `field`.
- **`register(client, app, options)`** takes the app of `defineApp` and `{ url }`, or `{ worker: true }` for an app on a worker. It creates or updates jobs, workflows and schedules, sends only what differs, and never sends what the code leaves out. It deletes a schedule that left the code, and never touches one made by hand. A field that you delete from a schedule in the code goes back to its default. `dryRun: true` writes nothing and says what would change.
- **The API key of `register` needs `schedules:read` now**, also for an app without schedules, and `schedules:write` with `jobs:trigger` or `workflows:trigger` for one that has them.
- `syncJobs` and `registerWorkflows` are gone: use `register`. `registerFromEnv` takes the app first.
- The handler of a job with a `batch` gets a list of inputs, and a trigger of a job with a `debounce` or a `batch` says with `started` whether there is a run.
- A new job, or a new URL of workflows, without a `signingSecret` is refused, because Strait would make a secret that the handler does not know.
- A schedule for a workflow of a worker that never connected gives `strait.workflow_not_registered`.
- A setting changes the code version hash only when the code sets it. Settings that you move from `register` to `defineWorkflow` keep it.

`strait sync` does not apply the settings of jobs or schedules yet. `register` does. See `docs/register.md` and `docs/migrate-0.8.md`.

### Runs that you can cancel, replay and start many of

A run can be canceled and replayed from its handle, many runs start with one call, and a workflow knows its run.

- The run of `trigger`, `run` and `app` has `status()`, `cancel(reason?)` and `replay()`, which gives the new run with the same types. In `@strait/ts/effect`, `status` and `replay` are Effects.
- `client.triggerMany(definition, inputs, options)` starts a run for each input, in order. All inputs are checked before the first is sent, and each has an idempotency key of its own: `idempotencyKeys`, or a new one. When only some inputs get through it fails with the new code `strait.trigger_many_failed`, and `items` of the error say for each input whether it has a run.
- The function of a workflow gets a third argument, `ctx`, with `runId` and `idempotencyKey`. Step keys and code versions do not change.
- **A workflow refuses the options of a job** (`startAt`, `tags`, `maxAttempts`, `batchKey`, `debounceKey`) with `strait.invalid_input`. The types did; plain JavaScript ignored them in silence.
- `client.jobs.bulkTrigger` is retried after a `503` or a network error when each item has an `idempotency_key`.
- `docs/workflows.md` shows how to write a loop that is longer than the step limit, and how to send an event from a step.

### Steps, child outputs and AI reports that no longer fail in silence

Workflows, child outputs and AI reports no longer fail in silence.

- **A run that ends with a step nobody awaited now fails** with `strait.step_not_awaited`, also when the step worked. The error names the step. Before, the run completed and the result or error of the step was lost. Add the missing `await` before or together with this upgrade: it changes no step key, so runs in flight go on. See "Await every step" in `docs/workflows.md`.
- `code_changed` names the saved steps the code did not meet and the new steps it met in their place.
- `step.invoke`, and an `invoke` of `step.select`, check the output of the child with its output schema. An output that does not fit gives `strait.invalid_result`, which names the step. A job with an Effect Schema gives the decoded value as JSON, as the types say: a `Schema.NumberFromString` field is now a number, and fields the schema does not name are left out.
- An event payload or a saved result that does not fit its schema ends the run with `strait.invalid_result` and the field. Before, the run was tried again and ended with an error without a type.
- `ctx.reportCost` keeps the sum of the execution and sends the total, as the API asks. Before, each report replaced the one before, so a run kept only its last cost.
- `@strait/ts/ai`: the text of a stream arrives in order with the last chunk last, and a streamed call reports its usage and cost. A report that fails is logged once and never breaks the call of the model.
- `@strait/ts/testing`: `resolveInvoke` refuses an output that the output schema of the child refuses, with `strait.test_invalid_output`.
- `@strait/ts/ai` logs the name of each tool call and the size of its input. The input itself, which may hold personal data, is logged only with `logToolInputs: true`. Before, it always was.

### Tests that know your types, one retry policy, one run context

Tests that know your types, one retry policy and one run context. The table with every name is in `docs/migrate-0.8.md`.

- **`run.sendEvent` of `testWorkflow` takes an event of `defineEvent`**, or `{ event, schema }` for a wait with a plain key. A payload that the schema refuses does not compile, and fails with `strait.test_invalid_payload`.
- **`run.resolveInvoke(step, child, result)` takes the definition of the child**, and its output or one of its declared errors. An error that the child does not declare fails with `strait.test_invalid_error`.
- **`testWorkflow(workflow, input, options)`** takes the input second, as `strait.trigger` and `testJob` do. It was a field of the options.
- `error.data` of `testJob` and `testWorkflow` has the type of the declared errors. The data of another error is in `undeclaredData`.
- **One `RetryPolicy` for `step.run`, `register` and `testWorkflow`**: `maxAttempts`, `initialDelay`, `maxDelay`, `delays`, `giveUpAfter`, `jitterPct` and `retryOn`, with durations. **A number of a delay was seconds and is now milliseconds**, so write the unit. An old name is refused, and so is a value that Strait does not take.
- `ctx.memory.set` takes `ttl` and `ctx.progress` takes `eta`, for `ttlSecs` and `etaSecs`.
- `ctx` of a job has `idempotencyKey` and `deadline`, in `serve()`, on a worker and in `testJob`. On a worker the deadline is the timeout of the call when that comes first.
- `JobContext` is gone: a plain `{ slug, run }` job of `serve()` gets the values of `RunContext`, without the run token. Use `defineJob` for the calls of the run.
- `DeclaredErrorTypeId` and `DeclaredError` are gone: throw an error of `defineError`.
- `SchemaInput<A>` is `AnySchema<A>`.
- `@strait/ts/effect`: the types have no prefix `Effect`, such as `Step`, `Branches`, `StepInfo` and `Client`.

What is sent to Strait, the step keys and the code version do not change.

### `worker.run()`, `testWorker` and `testTool`

A worker that runs with one line, test helpers for a job, a tool and a worker, and an agent in the docs.

- **`await worker.run()`** runs a worker as the whole process. It starts, drains on SIGTERM and SIGINT within `drainTimeout`, and sets the exit code: 0 after a drain, 1 after an error, which is in the log. A second signal ends the process at once. `start()`, `drain()` and `stop()` stay for a worker inside another process.
- **`testWorker({ jobs, tools })`** starts the real core of the worker against a gateway in memory: slots, drain, reconnect and cancel are the real ones. `worker.dropConnection()` breaks its connection. `testTool(tool, input)` calls one tool, with both of its schemas.
- `testJob` takes `data` and `memory` that earlier attempts and runs kept, `signal` to cancel the run and `timeout`. Its result has `data`, `memory`, `logs`, `spawned` and `streamed`, and a new status, `canceled`.
- **`testJob` sends the input and the output through JSON**, as Strait does. An output that is not JSON fails with `strait.not_json`, and an input that is not rejects with `strait.test_not_json`. Before, both passed in the test and failed in production.
- `testWorkflow` takes `runTimeout` and ends the run `timed_out` when its clock passes it. `run.dropConnection()` loses the answer of a save, or the save.
- `@strait/ts/ai`: a streamed model call logs its tool calls, as one without a stream does: the name and the size of the input, and the input only with `logToolInputs: true`. Before, it logged none.
- `docs/agents.md` shows an agent that streams, calls a tool and waits for a person, and says what a step of a workflow cannot send.

### A check before a deploy

`checkDeploy` says before a deploy which open workflow runs the new code would break, and at which step.

- `checkDeploy(client, app, options?)` of `@strait/ts` and `@strait/ts/effect` reads the saved steps of every open run and runs your code over them, in the engine that runs it in production. Each run is `ok`, `breaks` with the step and the kind of mismatch, or `not_checked` with the reason. The answer is `ok` only when every run was checked and fits.
- It starts no step, writes nothing and gives no input or result of a run. A key with `runs:read` and `workflows:read` is enough. The code between the steps does run.
- `runCheckDeploy(client, app, options?)` of `@strait/ts/node` is the form for CI: it prints the runs that are not `ok` and sets the exit code. A run that could not be checked gives 1, or only a line with `unchecked: "warn"`.
- `testWorkflow.fromRun(workflow, { client, runId })` checks one real run in a test, and `{ journal, input }` one from a file.

See `docs/check-deploy.md`.

`client.runs.list({ query: { statuses } })` works with more than one status. Before, the server refused it with `bad_request`.

### React: hooks with the types of your app

React hooks with the types of your app, and the route of your server that they call. `docs/react.md` is the guide.

- `createHooks<typeof app>()` of `@strait/react` gives `useTrigger(slug)`, `useRunStatus(slug, runId)`, `useLLMStream(slug, runId)` and `useTriggerJob()`. A wrong slug, a wrong input and a misspelled field of an output do not compile. Only the type of the app comes into the page.
- `createBrowserRoute({ allow, authorize })` of the new entry `@strait/ts/browser-route` is the route they call. It holds the API key, takes only the jobs and workflows you list, and asks your function on every trigger and every read. It refuses requests of other sites and checks inputs and outputs with your schemas.

**Breaking** in `@strait/react`. `docs/migrate-0.8.md` has every name.

- `useRealtimeTrigger(jobId)` is `useTrigger(slug)`, and `useRunStatus` and `useTriggerJob` come from `createHooks`. `mutate` takes `{ job, input }`.
- The error of a run is `run.error`, and its output `run.output`.
- `isStreaming`, `isConnected` and `connectionState` are one value, `connection`. `useStraitConnection` keeps `isConnected`.
- `initialRetryDelay` and `maxRetryDelay` of `useSSE` take a duration, and `streams` of `StraitProvider` is `{ url, headers }`.

### Streams that connect again

Streams that connect again, and errors that say why.

`@strait/ts`:

- `client.subscribe(runId)` goes on after a dropped connection. The pause before each new try grows from 0.5 to 30 seconds and starts again after a message, and `Retry-After` is honoured. After each reopen the run is read, so a status that changed meanwhile still arrives. It fails after 10 tries in a row, and at once for 401, 403 or 404.
- An error of the network says why in plain words (refused, host not found, certificate, timeout) with the host, and keeps the error of the runtime as `cause`.
- The stack of an error of the client starts at your line, not inside the SDK, and `console.error` prints the stack and the cause.
- `timeout` covers the body of an answer too: a body that stalls ends with `strait.timeout`.
- Ids are checked before they go into a path: a wrong one is `strait.invalid_input` with the name of the field.

`@strait/react`:

- The stream hooks read every form of a server-sent event: data over several lines, CRLF lines, and `data:` without a space.
- A stream that the server ended is opened again, and shows `closed` when the run has ended. 401, 403 and 404 are not tried again.
- An `onMessage` that throws gets each message once. The error is printed and the stream goes on.

### A worker and a `serve()` that say what goes wrong

The worker and `serve()` say what goes wrong.

- Each failed attempt of a job, a workflow call, a step or a tool is logged with its run id, slug, attempt, code,
  message and stack. Known secrets, inputs, outputs and headers are cut out of every line. `logger` on `createWorker`
  and `serve` takes a level, a function or `false`; the default is the console, as text on a terminal and as JSON
  lines elsewhere.
- A worker says when it is connected, why it cannot connect and when it tries again. `reconnects_exhausted` names the
  address and the last reason. A gateway that does not answer a registration for 30 s is a failed try.
- A worker with no signing secret warns once that it runs unsigned calls. An empty `signingSecret` is refused.
- `start()` rejects with `worker_stopped` when `stop()` or `drain()` came before the worker was connected; it resolved
  before. `drain()` without a connection ends.
- `apiUrl`, `address`, `apiKey` and the times of a worker are checked at `start()`, with the name of the option and of
  the environment variable. A plain `http` API URL is refused, but for localhost.
- The output of a job is the same JSON on a worker as in `serve()`: a `Date`, an `undefined` field and `toJSON` work.
  A BigInt, NaN, Infinity, a cycle, a Map, a Set, a Promise and bytes are refused in both, with the place of the value.
  `serve()` sent NaN as `null` and a Map as `{}` before.
- A thrown value that is no `Error` reaches Strait as readable text and not as `[object Object]`.
- The Fastify plugin reads calls up to 4 MiB.

### A worker that holds up over days

The worker holds up better over days.

- A worker forgets a result one minute after it sent it. Before, it kept every input and result until its connection ended, so its memory grew.
- A call that ran out of time keeps its slot until its code returns, as a canceled call does. Before, a job that ignored `ctx.signal` could run next to more calls than `slots`.
- A connection that died without a word is noticed within about 30 seconds, and the worker connects again.

### Safer retries

Safer retries, and answers that were missing.

- `register` compares a job with the one of the environment of the API key when you give no `environmentId`, and creates it there. A slug that a job of another environment has is a `conflict` that names both environments, and nothing is written.
- An empty or blank `idempotencyKey`, `dedupeKey` or key of a REST call is `strait.invalid_input`. Before, a request that was sent again could start a second run.
- One 500, 502 or 504 no longer ends `run.output()` or any other read, or a call with an idempotency key: it is sent again, as after a 503. A write without a key is never sent twice after such an answer or an error of the network, also not a `PUT` or a `DELETE`.
- `run.output({ timeout })`, `run.result()` and `client.waitForRun` use the whole timeout and read the run once more at its end. Before, they gave up as much as one `pollInterval` early.
- `run.messages()` and `client.subscribe` of a run that has ended give its end. Before, they gave nothing. The run hooks of `@strait/react` show it too.
- `testWorkflow` tries a cleanup that fails again, by the retry policy of the workflow, within the 5 minutes of a cleanup run.
- An error says that the request was sent again only when it was, and how often.

### Stricter limits and fewer secrets

Stricter limits and fewer secrets in files and answers.

- `serve()` and its adapters stop keeping a body when it passes the size of a call, also when the caller gives no length.
- A blank signing secret counts as none: `serve()` does not start with it, and `verifyRequest` refuses.
- A field with the name `__proto__` in a value of a step, an input or an event stays a field.
- `createRecordingFetch` writes the API key, cookies, run tokens and signing secrets as `[secret]`.
- The message of an error that a job throws reaches Strait without the secrets the SDK knows.
- `createClient({ apiKey })` throws in a Web Worker of a page too.

### Lint rules, a faster import and a skill for coding agents

A faster import, lint rules for workflows, and a skill for coding agents.

- **`import "@strait/ts"` loads about a third faster on Node**: it loads each module of Effect that it uses, and no longer all of them. The same holds for `/testing`, `/serve` and `/effect`; `/worker` gains about a quarter.
- **Lint rules for workflow code**, for ESLint and for Biome. One finds a clock or a random value outside `step.run`, the other a step that nobody awaits. ESLint: `import strait from "@strait/ts/eslint"` and add `strait.configs.workflows`. Biome 2.6 or later: `"plugins": ["@strait/ts/presets/workflows"]`. See `docs/lint.md`.
- **A skill for coding agents**: `npx skills add strait-dev/strait-ts`. It sends the agent to the `AGENTS.md` of the installed version, so it never goes out of date.
- `AGENTS.md` is shorter, and its examples run with npm, pnpm and Bun. `llms.txt` is now only the index of the guides.
- `docs/migrate-0.8.md` is a list of steps in the order to do them, tried on an app that used 0.7.2.

### Fixes and REST calls

- A declared error of a job is sent with the JSON side of its data, by the schema of the error, as a workflow does. Data with a `z.codec` or an Effect Schema that converts was sent as the code had it, so a caller could not read it back. Data that does not fit its schema makes the error undeclared, and the message says why.
- `client.runs.downloadPayload`, `client.runs.downloadResult` and `client.sdk.readValue` give the stored bytes as a `Uint8Array`. Before, they were typed as a string and failed with `strait.decode` for almost every value. Read JSON with `JSON.parse(new TextDecoder().decode(bytes))`. When the server sends the hash of a value, the bytes are checked with it.
- The `format` of an export takes only the values the API has, such as `"csv"`, and `client.usage.export` gives a `string`.
- `client.export.runs`, `client.export.jobs`, `client.export.pipelines`, `client.usage.export` and `client.audit.exportEvents` give the text of a CSV or NDJSON export. Before, only a JSON export worked and the others failed with `strait.decode`.
- New REST calls of the server: the journal of a workflow run, the bytes of a value of a run, and the sync of an endpoint.
- `run.replay()`, `client.runs.replay` and `client.bundles.apply` send an idempotency key, and are sent again with the same key after a `503` or a network error. One call never starts two runs. `triggerMany` sends smaller requests to a server that takes fewer than 500 items.

## 0.7.2

### Patch changes

- A canceled call on a worker keeps its slot until its code returns, so a handler or a step that does not follow its
  signal no longer runs next to more calls than `slots`. Code that never returns holds the slot until the process ends:
  follow `ctx.signal`. A step whose function had not started when the cancel came does not start.

## 0.7.1

### Patch changes

- A save that Strait refuses now says what Strait said: the run ends with its message, the field it names, its
  details and the request id after the code, for example
  `Strait refused the save: bad_request (has exactly one of ms, until, event and invoke; field steps[0].wait; request req_7)`.
  Before, it said only the code.

- After the gateway asks a worker to wait (`retry_after_ms`, as with `quota_exceeded`), the worker waits that long plus
  up to the reconnect jitter (25% by default), never less, so workers refused at once do not all connect again at once.

- Error texts match the server: `enqueue_throttled` is the project's enqueue rate, `run_cost_cap_exceeded` has a fix
  (the project's `max_reported_cost_per_run_microusd` setting), and `strait.value_limit` says the limit, 200 values or
  500 MB per run.

## 0.7.0

### Minor changes

- 0.7.0 needs a Strait v2 server. Earlier versions speak v1 and are deprecated: move the server and the SDK together.

  - Jobs: `defineJob({ slug, input }, handler)`, with an Effect Schema or any Standard Schema passed directly.
  - Durable workflows in code: `defineWorkflow` with `step.run`, `sleep`, `waitForEvent`, `invoke`, `all`, `race`,
    `select`, `patched` and `defer`, and declared errors from `defineError`. The old step list is `definePipeline`.
  - `serve({ jobs, workflows })`: one fetch handler for every host, reading `STRAIT_SIGNING_SECRET`.
  - `createWorker({ queues, slots, jobs, workflows })` on worker protocol 1.0.
  - A REST client made from the v2 OpenAPI file, `@strait/ts/testing` for offline tests, and `@strait/ts/effect` for
    Effect code.
  - The package ships `AGENTS.md`, the guides in `docs/`, `llms.txt` and `llms-full.txt` for coding agents.

  Every change and how to move: `docs/migrate-0.7.md`.

- The code version is what the running code reports, and `serve()` answers the describe call.

  - One rule on `serve()`, every runtime and the worker: the `codeVersion` option, else `STRAIT_CODE_VERSION`, else
    the host's git commit (`VERCEL_GIT_COMMIT_SHA`, `CF_PAGES_COMMIT_SHA`, `RENDER_GIT_COMMIT`,
    `RAILWAY_GIT_COMMIT_SHA`, `COMMIT_REF`, `GITHUB_SHA`), else `sha256:` and the hex of the canonical JSON of the job
    and workflow definitions. No file system is needed, so edge runtimes get it too.
  - `resolveCodeVersion()` (Promise in `@strait/ts`, Effect in `@strait/ts/effect`) gives it; `register()`,
    `registerFromEnv()` and `writeBundle()` use it when no `codeVersion` is given.
  - Breaking: the hash of `.strait/bundle.json` is no longer the default code version. `readCodeVersion()` and
    `bundleCodeVersionFor()` are gone from `@strait/ts/node`; use `resolveCodeVersion()`.
  - `serve()` answers Strait's signed describe call (`X-Strait-Call: describe`, run id `dsc_<ulid>`) with
    `{ protocol, sdk, code_version, url, workflows, jobs }`; unsigned is 401. New options: `workflows`, `url` (the
    per-build URL, else `VERCEL_URL`, `CF_PAGES_URL`, `DEPLOY_URL` or `RENDER_EXTERNAL_URL`) and `env` (the variables
    to read; `toCloudflareHandler` passes the Worker's `env`).

- `@strait/ts` is Promise-only and `@strait/ts/effect` is the Effect API.

  - No declaration of `@strait/ts`, `@strait/ts/serve` and the host, node, ai
    and otel entries imports `effect`: async users never import Effect, and
    the input schema type of a job is a local Standard Schema interface.
  - `@strait/ts/effect` has the same names returning Effects: `makeClient`,
    the `StraitClient` service and `clientLayer`, `defineJob` with an Effect
    handler, the `RunApi` service and `httpRunApiLayer`, `runJob`,
    `executeAttempt`, `makeMemoryRunApi`, `effectSchema`, and `StraitError` as
    a `Schema.TaggedError`.
  - Removed from `@strait/ts`: `effectSchema` (pass an Effect Schema as is,
    or import it from `@strait/ts/effect`).
  - `JobContext` has `signed` and `apiUrl`. The run context of a `serve()` call
    calls `serve({ apiUrl })` before `STRAIT_API_URL`. A signed call that lost
    its `X-Run-Token` on the way fails its first run context call with the
    declared, non-retried error `strait.missing_run_token`, whose message says
    to forward the headers; before, its data went to an in-memory run API and
    vanished. Unsigned local calls keep the in-memory run API.
  - `retry.attempts` is the number of retries after the first request:
    `attempts: 2` sends up to 3 requests.
  - `bun run build` runs `check:docs`: every public export has TSDoc and an
    example, and every example compiles with tsgo.

- Registration and code versions.

  - `syncJobs`, `registerWorkflows` and `register` (Promise in `@strait/ts`, Effect in `@strait/ts/effect`)
    register a `serve()` handler: each job on `/v2/jobs` at the handler URL with `?strait_job=<slug>` and the
    JSON Schema of its input and output, created, updated or left alone, and the workflows and code version on
    `POST /v2/workflows/register`. The same code a second time writes nothing.
  - `writeBundle()` from `@strait/ts/node` writes `.strait/bundle.json`, the file the CLI imports, and gives the
    code version of the build.
  - `serve({ codeVersion })` and the worker answer a workflow call for another code version with `version_gone`
    and the version they run.
  - The JSON Schema of a job's input and output comes from an Effect Schema or any Standard Schema that
    implements Standard JSON Schema (`toSchemaAdapter(...).toJsonSchema()`).
  - `@strait/ts/node` reads the v2 environment (`readStraitEnv`, `createClientFromEnv`, `registerFromEnv`).
    Breaking: `strait.json` support is gone with `findStraitConfigFile`, `loadStraitConfig` and
    `createClientFromConfigFile`.
  - `compatibility.json` and `docs/compatibility.md` list the protocol versions of each release;
    `bun run check:compat` checks them.

- The REST client, the job runtime and pipelines on strait v2.

  - `createClient({ baseUrl, apiKey, timeoutMs?, retry?, headers?, fetch? })`
    is generated from the pinned `contracts/openapi.json`: 331 operations in
    35 domains, request and response types in the `Api` namespace. Methods
    reject with one `StraitError` whose `code` is stable and whose message
    says the fix. The API key is never printed.
  - Retries: 429 always, after `Retry-After`; 503 and network errors only for
    reads and calls with an `Idempotency-Key`. An operation that takes a key
    gets one when none is given, the same on every retry.
  - `client.paginate`, `client.waitForRun`, `client.triggerAndWait` and
    `client.subscribe` replace the composition helpers.
  - `defineJob({ slug, input, output? }, handler)` returns a job that is both
    a `ServeJob` for `serve()` and a `WorkerJob` for `createWorker()`. The handler's `ctx` calls `/v2/sdk/runs/{run_id}/...` with the
    run token: logs and annotations as batched events, progress, heartbeats
    every 30 seconds, checkpoints, outputs, run data (`ctx.data`), job memory,
    spawn, continue, waitForEvent, cost and chunks. `claim_lost` and
    `run_ended` end the attempt: the call rejects, `ctx.signal` aborts, and
    nothing more is sent.
  - `definePipeline` and `registerPipeline` create pipelines on
    `/v2/pipelines`.
  - Removed: `@strait/ts/admin`, the v1 domains and high-level API, middleware,
    request dedup, the circuit breaker, Result variants, `createMockClient`,
    `withRetry`, `withIdempotency`, the cost tracker, checkpoint resume, the
    deployment helpers, trace propagation on REST calls, and the v1
    `TaskRunError`, `SignatureError` and `ReplayWindowError` classes.
  - `STRAIT_API_URL` is read before `STRAIT_BASE_URL`.

- `serve()` and the verifier for strait v2 job calls.

  - `serve({ jobs, secret?, apiUrl? })` from `@strait/ts/serve` is a Web
    `(Request) => Promise<Response>` handler. It replaces
    `createServeHandler`. Next.js, Vercel Edge, Netlify, Bun, Deno and Hono
    mount it directly, so `@strait/ts/serve/{vercel,netlify,hono,bun}` are
    removed.
  - Signatures follow v2: `X-Strait-Signature: v1=<hex>` over
    `timestamp.run_id.body`, 300 seconds either way, one secret or a list,
    WebCrypto only. `verifyRequest(request, secret)` checks a request
    outside `serve()`.
  - Jobs route by `?strait_job=<slug>` in the endpoint URL, then `X-Job-Id`.
  - Large output is uploaded as a value ref; declared errors answer as
    `application/vnd.strait.error+json`.
  - New `@strait/ts/serve/next-pages`; the Fastify adapter is now
    `toFastifyPlugin`.

- `@strait/ts/testing`: a test engine for workflows and jobs, offline and in milliseconds.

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

- Move to Effect 4.2.1 (pinned exactly), TypeScript 7.1 through `@effect/tsgo`, and tsdown. The package is ESM only and
  needs Node 22 or later.

  Removed: `defineWorkflow`, `defineDag`, the DAG `step` builders and `validateDag` (`definePipeline` replaces them),
  `defineAgent`, `createStraitTools` and `createStraitAgent` from `@strait/ts/ai`, the admin outbox calls,
  `DagValidationError`, and the `@strait/ts/fsm` and `@strait/ts/testing` entries. `createRecordingFetch` and
  `createReplayFetch` move to `@strait/ts/node`. `xstate` and `@standard-schema/spec` are no longer dependencies.

- Typed tools: `defineTool({ name, input, output, describe?, hiddenFields?, timeoutMs? }, fn)` from `@strait/ts/worker`
  takes any Standard Schema library or an Effect `Schema`. `createWorker({ tools, codeVersion })` checks the catalog at
  start with the gateway's rules (`tool_catalog_invalid`), sends it after `connected` with the input's JSON Schema from
  Standard JSON Schema, checks each call's input before the function and its output after, and aborts at the tool's
  timeout. The schema adapters now build on Standard Schema: `toJsonSchema()` comes through Standard JSON Schema,
  `effectSchema` gives a JSON Schema by default, and `StandardSchemaValidationError` is a tagged error that keeps `issues`.

- The worker speaks worker protocol 1.0. `createWorker({ jobs, queues, slots })` reads `STRAIT_API_KEY` and
  `STRAIT_WORKER_ADDR`, waits for `connected`, sends credits, the tool catalog, heartbeats and token refreshes, echoes the
  claim generation, sends declared errors and failure reasons, moves output over 1 MiB by reference and cancels by
  assignment. A bad key or a protocol version the gateway refuses stops it with a typed `WorkerError`; `closed` reports it.
  The stubs are regenerated with protoc-gen-es 2 from `contracts/`. Removed: `@strait/ts/worker/transport`,
  `createDispatcher`, `drainTasks`, `computeBackoffMs`, `transportFactory`, `clientFactory` and the `tracing` hooks.

- Workflow schemas: `defineWorkflow({ name, input, output, errors })`, and an Effect Schema in every schema slot.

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

- Code-first workflows on workflow protocol 1.0.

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

### Patch changes

- The server contracts (v2 OpenAPI, worker proto, workflow and worker protocol files, protocol test data, signing vectors and
  the `strait.json` schema) are pinned in `contracts/` to one strait commit, with `bun run check:contracts` as the drift
  check. `proto/.proto-sync.json` and `check:proto` are gone.
