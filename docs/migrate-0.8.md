# Move from 0.7 to 0.8

0.8 makes the types of the SDK carry your definitions: a slug, an input, an output, an error or an event that is wrong
does not compile. It also gives every option one name and one form in the whole SDK. The old names are gone: there is no
alias. The server does not change, nor does what the SDK sends to it, so the two can move at different times. REST names
stay as they are: `path: { job_id }`, `run.started_at`.

1. Install 0.8 of `@strait/ts`, and of `@strait/react` with it.
2. Run `tsc`. An old name does not compile.
3. Rename it by the table below.
4. Start the app once. In JavaScript, and in options the compiler does not see, an old name is refused at run time:
   `createClient`, `createWorker`, `serve`, `register`, `defineTool`, `waitForRun`, `triggerAndWait`, `step.run`,
   `ctx.memory.set`, `ctx.progress`, `StraitProvider`, `useTriggerJob` and `useStraitConnection` give an error that says
   the new name.

A coding agent can do this move: point it at this file and the root `AGENTS.md`.

## Every name that changed

### Options

| Where | Before | Now |
| -- | -- | -- |
| `createClient`, `makeClient`, `clientLayer` | `baseUrl: "https://..."` | `apiUrl: "https://..."` |
| | `timeoutMs: 30_000` | `timeout: "30s"` |
| | `retry: { attempts: 3 }` | `retry: { maxRetries: 3 }` |
| | `retry: { maxDelayMs: 30_000 }` | `retry: { maxDelay: "30s" }` |
| `client.waitForRun`, `client.triggerAndWait` | `timeoutMs: 60_000` | `timeout: "1m"` |
| | `intervalMs: 1000` | `pollInterval: "1s"` |
| `serve` and its adapters | `secret: "..."` | `signingSecret: "..."` |
| `createWorker` | `heartbeatIntervalMs: 10_000` | `heartbeatInterval: "10s"` |
| | `drainTimeoutMs: 30_000` | `drainTimeout: "30s"` |
| | `reconnect: { initialDelayMs: 250 }` | `reconnect: { initialDelay: "250ms" }` |
| | `reconnect: { maxDelayMs: 30_000 }` | `reconnect: { maxDelay: "30s" }` |
| `defineTool` | `describe: "Finds an order."` | `description: "Finds an order."` |
| | `timeoutMs: 30_000` | `timeout: "30s"` |
| `defineWorkflow`, before in a workflow of [`register`](#settings-are-next-to-the-code) | `budgetMs: 10_000` | `budget: "10s"` |
| | `timeoutMs: 60_000` | `callTimeout: "1m"` |
| | `runTimeoutMs: 3_600_000` | `runTimeout: "1h"` |
| `step.run`, in [`retry`](#one-retry-policy) | `retry: { max_attempts: 5 }` | `retry: { maxAttempts: 5 }` |
| | `retry: { initial_delay_secs: 1 }` | `retry: { initialDelay: "1s" }` |
| | `retry: { max_delay_secs: 300 }` | `retry: { maxDelay: "5m" }` |
| | `retry: { delays_secs: [1, 10] }` | `retry: { delays: ["1s", "10s"] }` |
| | `retry: { give_up_after_secs: 3600 }` | `retry: { giveUpAfter: "1h" }` |
| | `retry: { jitter_pct: 10 }` | `retry: { jitterPct: 10 }` |
| | `retry: { retry_on: ["crash"] }` | `retry: { retryOn: ["crash"] }` |
| `defineWorkflow` (before `register`), `testWorkflow`, in [`retry`](#one-retry-policy) | `retry: { initialDelaySecs: 1 }` | `retry: { initialDelay: "1s" }` |
| | `retry: { maxDelaySecs: 300 }` | `retry: { maxDelay: "5m" }` |
| | `retry: { delaysSecs: [1, 10] }` | `retry: { delays: ["1s", "10s"] }` |
| | `retry: { giveUpAfterSecs: 3600 }` | `retry: { giveUpAfter: "1h" }` |
| `ctx.memory.set` | `ttlSecs: 3600` | `ttl: "1h"` |
| `ctx.progress` | `etaSecs: 30` | `eta: "30s"` |
| `makeHttpRunApi`, `httpRunApiLayer` of `@strait/ts/effect` | `baseUrl: "https://..."` | `apiUrl: "https://..."` |
| | `timeoutMs: 30_000` | `timeout: "30s"` |
| `useStraitConnection` of `@strait/react` | `intervalMs: 30_000` | `pollInterval: "30s"` |
| `StraitProvider streams` of `@strait/react` | `baseUrl: "/api/proxy"` | `url: "/api/proxy"` |
| `useTriggerJob` of `@strait/react`: `mutate` | `jobId: "job_01HX8BQNP4"` | `job: "send-receipt"` |
| | `payload: { orderId }` | `input: { orderId }` |

### Fields

| Where | Before | Now |
| -- | -- | -- |
| A message of `client.subscribe` | `message.run_id` | `message.runId` |
| | `message.event_id` | `message.eventId` |
| `error` of every hook of `@strait/react` | `unknown`, and `undefined` for none | `StraitError` or `null` |
| Every hook of `@strait/react` with a stream | `isStreaming`, `isConnected`, `connectionState` | `connection`: `"idle"`, `"connecting"`, `"connected"`, `"reconnecting"`, `"error"` or `"closed"` |
| `useRunStatus` of `@strait/react` | `runError` | `run.error`, with its `type` and `message` |
| | `result`, `status` | `run.output`, `run.status` |

### Imports and names

| Before | Now |
| -- | -- |
| `defineWorkflow({ name })` | [`defineWorkflow({ slug })`](#a-workflow-has-a-slug) |
| `ctx.continue(input)` | [`ctx.continueAsNew(input)`](#ctxcontinueasnew-and-ctxsaveoutput) |
| `ctx.output(key, value)`, `OutputOptions` | `ctx.saveOutput(key, value)`, `SaveOutputOptions` |
| `ctx.waitForEvent(key)`, `ctx.spawn(slug, input, { awaitCompletion })` | gone: [a job does not wait](#a-job-does-not-wait) |
| `ctx.spawn("send-receipt", input)` | [`ctx.spawn(sendReceipt, input)`](#ctxspawn-takes-the-job) |
| `client.jobs.trigger`, `client.triggerAndWait`, `client.workflows.trigger` for your own code | [`client.trigger(definition, input)`](#the-client); the REST calls stay |
| `client.events.send` for your own events | `client.sendEvent(event(parts), payload)`; the REST call stays |
| `createClientFromEnv()` of `@strait/ts/node` | `createClient()` of `@strait/ts` |
| `defineTool`, `Tool`, `AnyTool`, `ToolContext`, `ToolOptions`, `ToolSchema` of `@strait/ts/worker` | the same names of `@strait/ts` |
| `SchemaInput`, `SchemaOutput` of `@strait/ts/worker` | gone; `ToolSchema` of `@strait/ts` is the type of a schema of a tool |
| `verifyRequest`, `Verified`, `SignatureRefusal`, `SignatureRefusalReason`, `SIGNATURE_TOLERANCE_SECONDS` of `@strait/ts` | the same names of `@strait/ts/serve` |
| `ClientOptions` of `@strait/ts` | `CreateClientOptions` of `@strait/ts` |
| `errorLink(code)` | gone; the link is at the end of `error.message` |
| `StepRetryPolicy`, `WorkflowRetry` | [`RetryPolicy`](#one-retry-policy) |
| `SchemaInput<A>` of `@strait/ts` and `@strait/ts/effect` | `AnySchema<A>` |
| `JobContext` | [`RunContext`](#one-run-context) |
| `DeclaredErrorTypeId`, `DeclaredError` | gone; throw an error of [`defineError`](#errors-are-declared) |
| `EffectClient`, `EffectHelpers` of `@strait/ts/effect` | `Client`, `Helpers` |
| `EffectStep`, `EffectStepInfo`, `EffectStepCode` of `@strait/ts/effect` | `Step`, `StepInfo`, `StepCode` |
| `EffectBranches`, `EffectBranchFunction`, `EffectBranchErrors`, `EffectBranchServices` of `@strait/ts/effect` | `Branches`, `BranchFunction`, `BranchErrors`, `BranchServices` |
| `EffectAllResult`, `EffectRaceResult` of `@strait/ts/effect` | `AllResult`, `RaceResult` |
| `RunMeta` | gone; read the fields on `ctx` |
| `zodSchema(schema)`, `valibotSchema(schema)`, `standardSchema(schema)` | `schema`, as it is; see [the trap](#a-removed-wrapper-can-change-the-code-version) |
| `isStandardSchema(value)`, `ZodSchemaLike` | gone; `"~standard" in value` |
| `StandardSchemaValidationError` | the `StraitError` of code `strait.invalid_input` |
| `straitError(code, message)` | `new StraitError({ code, message })` |
| `run.sendEvent(key, payload)`, `run.resolveInvoke(step, result)` of `@strait/ts/testing` | [`run.sendEvent(event, payload)`, `run.resolveInvoke(step, child, result)`](#tests-take-the-definitions) |
| `detachedRunContext()` | `testJob` of `@strait/ts/testing` |
| `createRunContextFromClient(...)`, `CreateRunContextOptions`, `StraitClientLike` | gone; the handler gets its `ctx` |
| `syncJobs(client, { url, jobs })`, `registerWorkflows(client, { url, workflows })` | [`register(client, app, { url })`](#settings-are-next-to-the-code) |
| `SyncJobsOptions`, `RegisterWorkflowsOptions`, `WorkflowRegistration`, `RegisteredJobLike`, `SyncedJob` | `RegisterServeOptions`, `RegisterWorkerOptions`, `WorkflowSettings`, `RegisteredJob` |
| `registerFromEnv({ url, jobs, workflows })` | `registerFromEnv(app, { url })` |
| `createPipelineRequest(...)` of `@strait/ts` | `registerPipeline`, or `createPipelineRequest` of `@strait/ts/effect` |
| `useRealtimeTrigger(jobId)` of `@strait/react` | [`useTrigger(slug)`](#the-react-hooks) of `createHooks` |
| `useRunStatus(runId)`, `useTriggerJob()` of `@strait/react` | `useRunStatus(slug, runId)`, `useTriggerJob()` of `createHooks` |
| `mutate({ idempotencyKey })` of `useTriggerJob` | gone: trigger on your server to set a key |
| `resolveCodeVersion` of `@strait/ts` | `resolveCodeVersion` of `@strait/ts/node` |

## Definitions

### A workflow has a `slug`

```ts fragment
defineWorkflow({ name: "checkout" }, ...) // 0.7
defineWorkflow({ slug: "checkout" }, ...) // 0.8
```

Keep the text as it is: it is the slug Strait knows the workflow by. `name` is now a text for people, as for a job. It
goes with the registration, so a workflow that gets a name gets a new code version when that is the hash of the
definitions.

### Events are defined once

`step.waitForEvent` and `step.select` take an event of `defineEvent`, and still take `{ event, schema }`.

```ts
import { defineEvent, defineWorkflow } from "@strait/ts";
import { z } from "zod";

// 0.7: step.waitForEvent("approval", { event: `order.${orderId}.approved`, timeout: "3d" })
export const approved = defineEvent("order.{orderId}.approved", z.object({ by: z.string() }));

export const checkout = defineWorkflow(
  { slug: "checkout", input: z.object({ orderId: z.string() }) },
  async ({ orderId }, step) => step.waitForEvent("approval", approved({ orderId }), { timeout: "3d" })
);
```

Keep the name of the step and the key as they were, and runs in flight go on.

### A job does not wait

`ctx.waitForEvent` is gone, and so is the wait of `ctx.spawn` (`awaitCompletion`, `awaitTimeoutSecs`). They did not wait
in the code: the run was held, and later the job started again from the top. In JavaScript, `ctx.spawn` with one of the
old options is refused with `strait.invalid_input`.

A job that waited becomes a workflow. What it did goes into steps, and the wait gives its value and goes on:

```ts
import { defineEvent, defineWorkflow } from "@strait/ts";
import { z } from "zod";
import { sendEmail } from "./jobs";

const paid = defineEvent("order.{orderId}.paid", z.object({ amount: z.number() }));

// 0.7, in a job:
//   await ctx.waitForEvent(`order.${orderId}.paid`, { timeoutSecs: 86_400 });
//   await ctx.spawn("send-email", { to }, { awaitCompletion: true });
export const order = defineWorkflow(
  { slug: "order-paid", input: z.object({ orderId: z.string(), to: z.string() }) },
  async ({ orderId, to }, step) => {
    const payment = await step.waitForEvent("paid", paid({ orderId }), { timeout: "1d" });
    if (payment === null) return { status: "expired" }; // the timeout is a value, the run goes on
    const email = await step.invoke("email", sendEmail, { to }); // waits, and gives the output
    return { status: "paid", email: email.sent };
  }
);
```

Give the workflow a slug of its own, start new runs with it, and keep the old job deployed until its runs have ended.

### `ctx.spawn` takes the job

```ts fragment
await ctx.spawn("send-receipt", { orderId }); // 0.7
await ctx.spawn(sendReceipt, { orderId });    // 0.8
```

It starts the child and goes on. The input is checked with the schema of the child before the run is started.

### `ctx.continueAsNew` and `ctx.saveOutput`

```ts fragment
await ctx.continue({ page: 2 });      // 0.7
await ctx.continueAsNew({ page: 2 }); // 0.8, and the compiler checks the input

await ctx.output("report", { rows: 3 });     // 0.7
await ctx.saveOutput("report", { rows: 3 }); // 0.8
```

They do what they did, on the same routes.

### Outputs are checked where they are written

- A handler that returns a wrong field, or leaves one out, does not compile when the definition has an `output` schema.
- An `output` schema must take the JSON of what it gives, because each reader checks it again. A Zod `transform` that
  gives another type does not compile: use `z.codec`. Effect's `Schema.Date` ends the run with `strait.invalid_output`:
  use `Schema.DateFromString`.
- `step.invoke` gives the decoded output of a job and of a workflow, such as a `Date`. In 0.7 a workflow with a codec gave
  the JSON.
- The output type of code without a schema keeps its literals (`{ sent: true }`, not `{ sent: boolean }`), and code that
  returns nothing has the output `null`.

### Errors are declared

- In the Effect API the code of a job or a workflow may fail only with the errors of its `errors` and those of the SDK.
  Declare the others, catch them, or end with `Effect.orDie`.
- A job takes `errors` too, and `step.invoke` gives them as their classes.

- `DeclaredErrorTypeId` is gone. A class that set that symbol by hand becomes a class of `defineError`.

### One run context

`ctx` of `defineJob` has `idempotencyKey` and `deadline` now, in `serve()`, on a worker and in `testJob`. The key is the
same on every attempt of the run: give it to a payment service, and a retry does not charge twice.

A job for `serve()` that is a plain object with `run` gets the fields of `RunContext` that are values. It no longer gets
`runToken`, `apiUrl`, `signed` and `jobId`: use `defineJob`, whose `ctx` makes the calls for you.

### An event with a `null` payload

In 0.7 a wait for an event with a schema gave `null` for a payload that was `null`, without asking the schema. Now the
schema is asked. When it does not take `null`, the run ends with `strait.invalid_result`, also a run of 0.7 that already
passed the wait. If you send events without a payload, make the schema take `null`, such as `z.object({ ... }).nullable()`.

### Types

- `Job` and `WorkflowDefinition` have other type parameters. Read a definition with `InputOf`, `OutputOf`, `OutputJsonOf`
  and `ErrorOf`, or take any one as `AnyJob` or `AnyWorkflow`.
- `JobTarget`, `TargetErrors`, `SpawnOptions` and `WaitForEventOptions` are gone. `OutputOptions` is `SaveOutputOptions`.

## The client

The REST calls are as they were. For your own jobs, workflows and events there are typed calls:

```ts fragment
// 0.7
const run = await client.triggerAndWait({ path: { job_id: JobId("job_01HX8BQNP4") }, body: { payload: input } });
const output = Receipt.parse(run.result);
await client.events.send({ body: { key: `order.${orderId}.approved`, payload: { by } } });

// 0.8
const output = await (await client.trigger(sendReceipt, input)).output();
await client.sendEvent(approved({ orderId }), { by });
```

They need no id: the client finds the job by its slug. See [Trigger runs](./client.md).

A run that these calls give has `status()`, `cancel(reason?)` and `replay()`, and `client.triggerMany` starts a run for
each input of a list:

```ts fragment
// 0.7
await client.runs.cancel({ path: { run_id: run.id }, body: { reason: "no stock" } });
await client.jobs.bulkTrigger({ path: { job_id }, body: { items: inputs.map((payload) => ({ payload })) } });

// 0.8
await run.cancel("no stock");
const runs = await client.triggerMany(sendReceipt, inputs);
```

## The React hooks

The hooks that trigger and follow a run have the types of your app now, and call a route of your server that decides
who may do what. The proxy you wrote for them can go.

```tsx fragment
// 0.7
const { trigger, run } = useRealtimeTrigger("job_01HX8BQNP4");
const { result, runError } = useRunStatus(runId);

// 0.8, in one file of the page
export const { useTrigger, useRunStatus } = createHooks<App>();

// and in a component
const { trigger, run } = useTrigger("send-receipt");
const { run } = useRunStatus("send-receipt", runId); // run.output, run.error
```

1. Mount [`createBrowserRoute`](./react.md#the-route-of-your-server) at `/api/strait/browser`, with the jobs a browser
   may use and the function that decides.
2. Make the hooks once with `createHooks<App>()`, and import them from there.
3. Give them the slug of the job in place of its id.

`StraitProvider` stays for a dashboard of a whole project: `useJobs`, `useRuns`, `useRun`, `useCancelRun`,
`useWorkflowProgress`, `useRunLogs` and `useLLMStream(runId)`. Such a page still needs a proxy of your own, that lets only
your team in. `initialRetryDelay` and `maxRetryDelay` of `useSSE` take a duration such as `"2s"`; a number still means
milliseconds.

## Settings are next to the code

`register` takes the app of `defineApp`, and the settings are options of `defineWorkflow` and `defineJob`:

```ts fragment
// 0.7
await register(client, {
  url,
  jobs: [chargeCard],
  workflows: [{ slug: "checkout", input: Cart, runTimeoutMs: 604_800_000, versionGonePolicy: "hold" }],
});

// 0.8
const checkout = defineWorkflow({ slug: "checkout", input: Cart, runTimeout: "7d", versionGonePolicy: "hold" }, run);
const app = defineApp({ jobs: [chargeCard], workflows: [checkout] });
await register(client, app, { url, signingSecret: process.env.STRAIT_SIGNING_SECRET });
```

- The settings that you moved give the same code version as before, so runs in flight go on.
- `serve({ workflows })` takes only workflows of `defineWorkflow`. A plain object with a slug throws
  `strait.invalid_workflow`.
- **Pass `signingSecret` when something is new in Strait.** Without it, a new job or a new URL of workflows was given a
  secret that your handler did not know. `register` refuses that now with `strait.invalid_config`.
- The answer has another form. `jobs`, `workflows` and `schedules` each have `status` and `changes`; before,
  `result.workflows` was the answer of the API.
- Workflows are sent only when something differs. With the code version that is current, a new `signingSecret` alone is
  not sent: pass `activate: true` once to rotate it.
- A worker sends the settings and the description of its workflows when it connects. **If you add one of them without a new
  code version, Strait refuses the registration** with `code_version_conflict`. An app that sets its own code version
  gives it a new value with each deploy.
- An app on a worker is registered with `register(client, app, { worker: true })`, which creates its jobs.
- A job that you gave a debounce window or a batch in the dashboard keeps it. Write it as `debounce` or `batch` too: then
  the types of a trigger say that it may give no run yet. With `batch` the handler gets a list of inputs, so change the
  handler in the same step.

[`register.md`](./register.md) has every setting.

## One retry policy

`retry` of `step.run`, of `defineJob`, of `defineWorkflow` and of `testWorkflow` is one type, `RetryPolicy`, with one spelling. It was
`StepRetryPolicy` in snake_case and `WorkflowRetry` in camelCase.

```ts
import type { RetryPolicy } from "@strait/ts";

// 0.7: { max_attempts: 5, initial_delay_secs: 2, max_delay_secs: 300 }
const retry: RetryPolicy = { maxAttempts: 5, initialDelay: "2s", maxDelay: "5m" };
```

**A number changes its meaning**: it was seconds and is now milliseconds, so write the unit. Strait counts whole seconds:
part of a second is rounded up, and a delay under one second is refused. So is a number of tries that is not from 1 to
100. An old name in JavaScript ends the step with `strait.invalid_step`. What is sent to Strait does not change.

## Tests take the definitions

```ts fragment
// 0.7
await run.sendEvent("order.o_1.approved", { by: "ana" });
await run.resolveInvoke("charge", { error: { type: "card_declined", message: "declined", data: { last4: "4242" } } });

// 0.8
await run.sendEvent(approved({ orderId: "o_1" }), { by: "ana" });
await run.resolveInvoke("charge", chargeCard, { error: new CardDeclined({ last4: "4242" }) });
```

- A wait with a plain key takes `run.sendEvent({ event: "order.o_1.approved", schema }, payload)`.
- `error.data` of `testJob` and `testWorkflow` has the type of the errors the definition declares, decoded by their
  schema. The data of an error that it does not declare is in `error.undeclaredData`.
- A child error that the child does not declare is `{ error: { message } }`: the step fails with `strait.child_failed`,
  as in Strait.

## Durations

Every option that is a length of time takes a number of milliseconds, or a number and `ms`, `s`, `m`, `h` or `d`:
`"1.5s"`, `"30s"`, `"7d"`. A number of an option that ended with `Ms` means what it meant before, so `timeoutMs: 30_000` may become `timeout: 30_000`.
A wrong text such as `"3 days"` does not compile, and at run time the error names the option.

```ts
import { createClient } from "@strait/ts";

const client = createClient({ timeout: "10s", retry: { maxRetries: 5, maxDelay: "1m" } });
```

`maxRetries` counts what `attempts` counted: the tries after the first. `maxRetries: 3`, the default, sends at most 4
requests.

## The client from the environment

`createClient()` reads `STRAIT_API_KEY` and `STRAIT_API_URL`, and `STRAIT_BASE_URL` when there is no `STRAIT_API_URL`.
It does not read `STRAIT_TIMEOUT_MS`, which `createClientFromEnv()` did. If you set that variable, pass it:

```ts
import { createClient } from "@strait/ts";
import { readStraitEnv } from "@strait/ts/node";

const { timeoutMs } = readStraitEnv();
const client = createClient(timeoutMs === undefined ? {} : { timeout: timeoutMs });
```

`createClient({ apiKey })` throws in a browser, where every visitor can read the key. Set `apiUrl` to a route of your
server that adds the key.

## The three times of a workflow

`register` had `timeoutMs` and `runTimeoutMs`, which are options of `defineWorkflow` now, and it was easy to take one for the other. The names say now what each
time ends:

| Option | From, to | What happens when it is over |
| -- | -- | -- |
| `budget` | `"1s"` to `"1d"` | The call starts no new step and answers. Nothing is stopped; the next call goes on. |
| `callTimeout` | `"1s"` to `"1d"` | Strait ends this call. The run goes on with another call. |
| `runTimeout` | `"1s"` to `"30d"` | The run ends. |

`defineWorkflow` checks these ranges when it is called.

## A removed wrapper can change the code version

A job whose `input` was `zodSchema(schema)` sent no JSON Schema of it. With `input: schema` it does, so `register`
updates the job once. When your app sets no `codeVersion` and no `STRAIT_CODE_VERSION`, and its host gives no git
commit, the code version is a hash of the definitions, and it changes too. Deploy this change as you deploy any change
of a definition: keep the old build up until its runs have ended. To keep the old hash, write
`customSchema((input) => schema.parse(input))`. More in [`schema-adapters.md`](./schema-adapters.md).

The renames of this page change no code version, no step key and nothing that is saved: runs in flight go on.

## Also new in 0.8

- [`checkDeploy`](./check-deploy.md) says before a deploy which open runs the new code would break, and
  `testWorkflow.fromRun` checks one real run in a test.
- A run that ends with a step nobody awaited fails with `strait.step_not_awaited`. Add the `await` before you upgrade
  or with it. See "Await every step" in [`workflows.md`](./workflows.md).
- [`createClient<App>()`](./client.md#with-only-the-type-of-the-app) triggers by slug, with only the type of an app.
- [`defineApp`](./authoring.md#one-value-for-the-whole-service) puts the jobs, workflows and events of a service in one
  value, and refuses two of one slug.
- [`worker.run()`](./worker.md) starts a worker, drains it on SIGTERM and SIGINT, and sets the exit code. It takes the
  place of your own signal handlers.
- [`testWorker` and `testTool`](./testing.md#workers), and more in the result of `testJob`. `testJob` sends the input
  and the output through JSON now: a test with an output that is not JSON fails with `strait.not_json`, as it does in
  Strait.
- [An agent](./agents.md) that streams its answer, calls a tool and waits for a person.
- [Settings and schedules in code](./register.md): retries, timeouts, limits, a queue, a debounce window or a batch, and
  typed schedules, on `defineJob` and `defineWorkflow`. A `description` of a workflow too.
- `register` has `dryRun: true`, which writes nothing and says what would change.
- `testWorkflow` takes the `retry` and the `runTimeout` of the workflow when the test gives none.
- A workflow gets a third argument, `ctx`, with `runId` and `idempotencyKey`. It changes no step key and no code version.
- `client.jobs.bulkTrigger` is sent again after a `503` or an error of the network when each of its items has an
  `idempotency_key`. Before, only a `429` was.
- [How to write a loop that is long](./workflows.md#a-loop-that-is-long-or-never-ends), and how to
  [send an event from a step](./workflows.md#send-an-event-from-a-step).
- An error about a step, such as `strait.invalid_step`, shows your line first in its stack.
