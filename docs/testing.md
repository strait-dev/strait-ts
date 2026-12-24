# Testing workflows, jobs, tools and workers

`@strait/ts/testing` runs a workflow, a job, a tool or a worker in the test process, with no server, no key and no network. A workflow
runs on the same core as in production, against Strait in memory that keeps the journal, answers saves and decides
what a call's end does to the run the way the server does. Its clock moves only when the test says so, so a test of a
`7d` timeout takes milliseconds. `strait test` runs the tests with `STRAIT_TEST=1`.

```ts
import { expect, test } from "bun:test";
import { defineEvent, defineWorkflow } from "@strait/ts";
import { testWorkflow } from "@strait/ts/testing";
import { z } from "zod";

const paid = defineEvent("order.{orderId}.paid", z.object({ amount: z.number() }));

const checkout = defineWorkflow({ slug: "checkout" }, async (input: { orderId: string }, step) => {
  await step.run("charge", () => ({ charged: input.orderId }));
  const payment = await step.waitForEvent("paid", paid({ orderId: input.orderId }));
  await step.sleep("cool-off", "10m");
  return step.run("ship", () => ({ shipped: payment !== null }));
});

test("a paid order ships after the cool-off", async () => {
  const run = testWorkflow(checkout, { orderId: "ord_1" });
  expect(await run.drive()).toMatchObject({ status: "waiting" });
  await run.sendEvent(paid({ orderId: "ord_1" }), { amount: 30 });
  expect(await run.advance("10m")).toMatchObject({ status: "completed", output: { shipped: true } });
  expect(run.journal().map((row) => row.name)).toEqual(["charge", "paid", "cool-off", "ship"]);
});
```

## The run under test

`testWorkflow(workflow, input, options)` starts a run and gives a handle. The input is required when the workflow takes one. Nothing runs until the test calls a method. Each
method that changes the run sends the calls Strait would send, one after the other, until the run ends or waits, and
gives the outcome.

| Method                         | What it does                                                                                                     |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| `drive()`                      | Sends the calls that are due.                                                                                    |
| `advance(by?)`                 | Moves the clock by milliseconds or `"30s"`, `"5m"`, `"1h"`, `"1d"`; without `by`, to the next time the run waits for. Sleeps, event timeouts, retries and calls whose time came go on at their time, in order. |
| `sendEvent(event, payload)`    | Sends an event of `defineEvent`, or `{ event, schema }` for a wait with a plain key. The payload is typed and checked by the schema. Then it goes as `POST /v2/events` would send it: the oldest open wait for its key whose filter fits takes it, or it is kept for a wait that opens later. |
| `resolveInvoke(step, child, result)` | Ends the child run of an open `step.invoke` with `{ output }` or `{ error }`, typed by the definition of the child. The output is the JSON the child ends with. The error is one the child declares, or `{ message }` for any other failure. In a select, `result.label` names the branch. |
| `crash(at?)`                   | Arms a crash of the next call, as a process that dies after a save (the default) or before it (`when: "before_save"`). |
| `dropConnection(at?)`          | Arms a network fault of the next call: Strait saved a step and its answer was lost (the default), or the save never arrived (`when: "before_save"`). The SDK sends it again after about 0.1 seconds of real time, as in production, and the function of the step runs once. |
| `replaceCode(workflow)`        | Deploys new code of the same workflow on the same code version: the next calls run it over the saved journal.   |
| `journal()`                    | The rows Strait holds, with the field names of the protocol.                                                     |
| `outcome()`                    | Where the run stands, without sending a call.                                                                    |

The options are `journal` (rows saved before the first call, as a run
that ran before), `now` (the time the run starts, a `Date`, an ISO string or epoch milliseconds), `codeVersion`
(default `test`), `retry` and `runTimeout` (in place of those of the workflow; `runTimeout` is how long the whole run may
take, waits included, from `"1s"` to `"30d"`).

The `ctx` of the workflow has the `runId` `run_test` and the `idempotencyKey` `ik_test` in every call.

## Events and children

A test sends the event the workflow waits for and ends each child run it invokes. Both take the definition, so a wrong
payload, output or error does not compile, and in JavaScript it fails with a `TestEngineError`.

```ts
import { expect, test } from "bun:test";
import { defineError, defineJob, defineWorkflow } from "@strait/ts";
import { testWorkflow } from "@strait/ts/testing";
import { z } from "zod";

const CardDeclined = defineError("card_declined", { data: z.object({ last4: z.string() }), retry: false });

const chargeCard = defineJob(
  { slug: "charge-card", input: z.object({ orderId: z.string() }), errors: [CardDeclined] },
  async (input) => ({ chargeId: `ch_${input.orderId}` })
);

const pay = defineWorkflow(
  { slug: "pay", input: z.object({ orderId: z.string() }), errors: [CardDeclined] },
  async ({ orderId }, step) => step.invoke("charge", chargeCard, { orderId })
);

test("a card that works", async () => {
  const run = testWorkflow(pay, { orderId: "ord_1" });
  await run.drive();
  const { output } = await run.resolveInvoke("charge", chargeCard, { output: { chargeId: "ch_1" } });
  expect(output?.chargeId).toBe("ch_1");
});

test("a declined card ends the run", async () => {
  const run = testWorkflow(pay, { orderId: "ord_1" });
  await run.drive();
  const { error } = await run.resolveInvoke("charge", chargeCard, { error: new CardDeclined({ last4: "4242" }) });
  expect(error?.data?.last4).toBe("4242");
});
```

An event with a plain key and no schema takes any JSON: `run.sendEvent({ event: "order.ord_1.paid" }, { amount: 30 })`.

## The outcome

The outcome is plain data, so a failing `expect` prints the whole decision.

| Field     | Meaning                                                                                                    |
| --------- | ---------------------------------------------------------------------------------------------------------- |
| `status`  | `queued` (a call is due later), `waiting`, `completed`, `failed`, `timed_out` or `dead_letter`.             |
| `waits`   | What the run waits for: `sleep` (`until`), `event` (`event`, `filter`, `timeoutAt`), `invoke` (`target`, `input`), `retry` (the next try of a step, `attempt`, `at`) or `call` (the next call after a call that saved nothing, `at`). |
| `output`  | The output of a completed run, as JSON makes it.                                                            |
| `error`   | The error of a failed or dead-lettered run, with `type`, `message`, `data`, `retry` and `step`. `data` has the type of the errors the definition declares. The data of any other error is in `undeclaredData`. |
| `reason`  | `non_retryable` (a declared error with `retry: false`), `job_error`, `crash` or `code_changed`.            |
| `cleanup` | The cleanup run that Strait starts after a run with `defer` steps ends, except after `code_changed`.        |
| `calls`   | The calls sent so far.                                                                                      |
| `now`     | The time of the engine.                                                                                     |

## The rules it follows

The engine decides as the server does:

- A failed try of a `run` step is tried again after the delay of its `retry` option, else of the workflow's policy,
  else 3 tries from 1 second, doubling. A declared error with `retry: false` is not tried again. The engine adds no
  jitter, so the times in `waits` are exact.
- A failed try of a cleanup is tried again by the policy of the workflow. The run has ended and its clock stands, so there
  is no wait between the tries. The waits still count: a try that would start 5 minutes or more after the start of the
  cleanup run is not made. A cleanup with no next try makes the cleanup run `failed`, and the next one runs.
- An error that leaves the function ends the run: `failed` with `non_retryable` for a declared error with
  `retry: false`, else `dead_letter` with `job_error`.
- A call that fails and saved a step is followed at once by the next call. A call that saved nothing counts against
  the policy's `maxAttempts`, and the next one waits for its delay.
- A journal that the code no longer fits (a step renamed, removed, added before saved ones, or of another type) ends
  the run `dead_letter` with `code_changed`, and no cleanup runs. These are the cases of `replay.json` in the pinned
  workflow protocol, and the test engine runs each of them.
- Code that returns with a step nobody awaited ends the run `dead_letter` with `strait.step_not_awaited`.
- An event filter fits as the server's does: values are compared as text, and `null` stands for a field that is null
  or absent.
- An event wait that times out gives `null`, and its row says `timed_out`. A child run that fails with no declared
  error fails the invoke with `strait.child_failed`.

- A run that takes longer than its `runTimeout` ends `timed_out`, whatever it waits for, and its cleanup runs. A step
  that still runs then, in real time, is stopped.

It does not model pause, cancel, `giveUpAfter`, or a timeout of `step.invoke`. A `waiting` row given in `options.journal` has
no wait of its own, so neither time nor an event resolves it. An event sent after the run ended is dropped.

## A real run in a test

`testWorkflow.fromRun(workflow, run)` takes the saved steps of one real run through the workflow, and says whether they
fit: the check that [`checkDeploy`](./check-deploy.md) makes for every open run. It runs no code of a step. The code
between the steps does run.

```ts
import { expect, test } from "bun:test";
import { createClient, RunId } from "@strait/ts";
import { testWorkflow } from "@strait/ts/testing";
import { onboardUser } from "../src/workflows";

test("the run of last week still fits", async () => {
  const run = await testWorkflow.fromRun(onboardUser, { client: createClient(), runId: RunId("run_01HX8BQNP4") });
  expect(run).toMatchObject({ result: "ok" });
});

test("a run from a file still fits", async () => {
  const run = await testWorkflow.fromRun(onboardUser, {
    input: { userId: "u_1", email: "ada@example.com" },
    journal: [{ name: "create-account", type: "run", state: "completed", result: { accountId: "acc_1" } }],
  });
  expect(run).toMatchObject({ result: "ok" });
});
```

The journal is what `client.runs.getJournal` gives in `steps`, all pages together, or what `journal()` of a test run
gives. A saved result may hold personal data, so look at it before you commit it. A result that the journal has only by
`result_ref` cannot be read from a file: the run is then `not_checked`. The answer has the fields of a run of
[`checkDeploy`](./check-deploy.md#the-answer): `result`, `message`, and `mismatch` with `step`, or `reason`.

## Jobs

`testJob(job, input, options?)` runs one attempt of a job as `serve()` or a worker would, on a run API in memory: the
input is checked by the job's schema, the handler gets a run context, and the result lists every call the job made to
Strait. The input and the output go through JSON, as in Strait.

```ts
import { expect, test } from "bun:test";
import { testJob } from "@strait/ts/testing";
import { sendEmail } from "./jobs";

test("sends the email", async () => {
  const result = await testJob(sendEmail, { to: "ada@example.com" });
  expect(result).toMatchObject({ status: "completed" });
});
```

| Option | What it does |
| -- | -- |
| `data`, `memory` | The run data of earlier attempts and the job memory of earlier runs, by key. |
| `attempt`, `idempotencyKey`, `deadline`, `lastCheckpoint`, `secrets` | What `ctx` says. |
| `timeout` | Stops the attempt after this time, in real time: `ctx.signal` aborts, and it fails with `retryable: true`. |
| `signal` | Cancels the run when it aborts: `ctx.signal` aborts too, and the status is `canceled`. |

| Result | Meaning |
| -- | -- |
| `status` | `completed` with `output`, `failed` with `error`, or `canceled`, whose `error` says so. |
| `data`, `memory` | The run data and the job memory at the end, by key. |
| `logs` | The lines of `ctx.log`: `level`, `message` and `data`. |
| `streamed` | The text of `ctx.chunk`, joined. |
| `spawned` | The child runs of `ctx.spawn`, `{ slug, input }`. None of them runs. |
| `calls` | Every call to Strait in order: `name` and `input`. |

Strait gets log lines once a second. When a run is canceled or timed out, the lines of its last second may not be in
Strait, and the test shows them.

A declared error keeps its `type`, `data` and `retry`, and `error.data` has the type of the errors of the job; `retryable` says whether Strait would try the run again.

## Tools

`testTool(tool, input, options?)` calls a tool of `defineTool` once, as a worker does: the input is checked by its schema,
the function runs within its `timeout`, and the output is checked. `options` has `attempt`, `idempotencyKey`, `timeout`
and `signal`. It needs `@bufbuild/protobuf`, `@connectrpc/connect` and `@connectrpc/connect-node`, as a worker does.

```ts
import { expect, test } from "bun:test";
import { defineTool } from "@strait/ts";
import { testTool } from "@strait/ts/testing";
import { z } from "zod";

const add = defineTool(
  { name: "add", input: z.object({ a: z.number(), b: z.number() }), output: z.object({ sum: z.number() }) },
  ({ a, b }) => ({ sum: a + b })
);

test("adds", async () => {
  expect(await testTool(add, { a: 1, b: 2 })).toEqual({ status: "completed", output: { sum: 3 } });
});
```

## Workers

`testWorker({ jobs, tools, slots?, drainTimeout?, reconnect?, logger? })` starts the worker of `createWorker` against a
gateway in memory, and resolves when it is connected. Use it for what one job alone cannot show: how many calls run at
once, what a deploy does to a run in flight, and what a lost connection does. Its times are real ones.

```ts
import { expect, test } from "bun:test";
import { testWorker } from "@strait/ts/testing";
import { sendEmail } from "./jobs";

test("a run in flight ends before the worker stops", async () => {
  const worker = await testWorker({ jobs: [sendEmail], slots: 1 });
  const run = worker.run(sendEmail, { to: "ada@example.com" });
  await worker.drain();
  expect(await run).toMatchObject({ status: "completed" });
});
```

| Method | What it does |
| -- | -- |
| `run(job, input, options?)` | Runs one attempt of a job. The result is that of `testJob`; the options are `attempt`, `idempotencyKey`, `data`, `memory`, `timeout` and `signal`. |
| `call(tool, input, options?)` | Calls a tool. The result is that of `testTool`. |
| `dropConnection()` | Breaks the connection, and resolves when the worker is connected again. The calls that run go on. |
| `drain()` | Drains the worker, as SIGTERM does. |
| `stop()` | Stops the worker at once and aborts its calls. |

A call that the worker did not finish before it stopped rejects with `strait.test_worker_stopped`: Strait would give it
to another worker. A worker with a wrong option rejects with the `WorkerError` of `createWorker`. Test a workflow with
`testWorkflow`.

## Errors

A use of the engine that it cannot follow fails with a `TestEngineError`. Its `code` is stable and its `message` says
where the run stands and the fix.

| Code                           | When                                                                                 |
| ------------------------------ | ------------------------------------------------------------------------------------ |
| `strait.test_no_wait`          | `resolveInvoke` named a step with no open invoke, or another child than the step invoked. The message lists the open waits. |
| `strait.test_not_json`         | An input or a payload that JSON cannot carry. The message says where.                |
| `strait.test_invalid_output`   | `resolveInvoke` got an output that the output schema of the child refuses.           |
| `strait.test_invalid_payload`  | `sendEvent` got a payload that the schema of the event refuses.                      |
| `strait.test_invalid_error`    | `resolveInvoke` got an error that the child does not declare, or data that its schema refuses. |
| `strait.test_invalid_journal`  | A row of `options.journal` or of `fromRun` that is not a row of the protocol.        |
| `strait.test_invalid_option`   | An option or a duration of `advance` that cannot be read, or a run of another workflow in `fromRun`. |
| `strait.test_not_a_workflow`   | A value that `defineWorkflow` did not make, or new code of another workflow.         |
| `strait.test_runaway`          | The run took 1,000 calls without waiting or ending.                                  |
| `strait.test_invalid_tool`     | `testTool` got a tool that no worker takes. The message says why: change the tool.   |
| `strait.test_not_on_worker`    | A job or a tool that `testWorker` was not given. Add it to `jobs` or `tools`.        |
| `strait.test_worker_stopped`   | The test worker stopped before the call ended or began. Await the call before `stop()`, or raise `drainTimeout`. |
| `strait.test_missing_package`  | `testWorker` or `testTool` without the packages of a worker. Install the ones that the message names. |

## Recorded HTTP

Code that calls the REST API can be tested against a recording: `createRecordingFetch` from `@strait/ts/node` records
requests and answers to a file, and `createReplayFetch` plays them back in order. A request past the end of the
recording fails with `strait.replay_exhausted`, and with `strict: true` one of another method or URL fails with
`strait.replay_mismatch`.

The API key, cookies, run tokens and signing secrets are written as `[secret]`. All other data of an answer is written as it
came, such as the inputs of your runs and the key in the answer that makes an API key: read the file before you commit it.

## See also

- [`workflows.md`](./workflows.md): the steps and their rules.
- [`agents.md`](./agents.md): an agent and its test, with a fake model.
- [`check-deploy.md`](./check-deploy.md): the same check for every open run.
- [`authoring.md`](./authoring.md): jobs and the run context.
