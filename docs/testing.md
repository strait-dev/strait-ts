# Testing workflows and jobs

`@strait/ts/testing` runs a workflow or a job in the test process, with no server, no key and no network. A workflow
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
  const run = testWorkflow(checkout, { input: { orderId: "ord_1" } });
  expect(await run.drive()).toMatchObject({ status: "waiting" });
  await run.sendEvent(paid({ orderId: "ord_1" }), { amount: 30 });
  expect(await run.advance("10m")).toMatchObject({ status: "completed", output: { shipped: true } });
  expect(run.journal().map((row) => row.name)).toEqual(["charge", "paid", "cool-off", "ship"]);
});
```

## The run under test

`testWorkflow(workflow, options)` starts a run and gives a handle. Nothing runs until the test calls a method. Each
method that changes the run sends the calls Strait would send, one after the other, until the run ends or waits, and
gives the outcome.

| Method                         | What it does                                                                                                     |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| `drive()`                      | Sends the calls that are due.                                                                                    |
| `advance(by?)`                 | Moves the clock by milliseconds or `"30s"`, `"5m"`, `"1h"`, `"1d"`; without `by`, to the next time the run waits for. Sleeps, event timeouts, retries and calls whose time came go on at their time, in order. |
| `sendEvent(event, payload)`    | Sends an event of `defineEvent`, or `{ event, schema }` for a wait with a plain key. The payload is typed and checked by the schema. Then it goes as `POST /v2/events` would send it: the oldest open wait for its key whose filter fits takes it, or it is kept for a wait that opens later. |
| `resolveInvoke(step, child, result)` | Ends the child run of an open `step.invoke` with `{ output }` or `{ error }`, typed by the definition of the child. The output is the JSON the child ends with. The error is one the child declares, or `{ message }` for any other failure. In a select, `result.label` names the branch. |
| `crash(at?)`                   | Arms a crash of the next call, as a process that dies after a save (the default) or before it (`when: "before_save"`). |
| `replaceCode(workflow)`        | Deploys new code of the same workflow on the same code version: the next calls run it over the saved journal.   |
| `journal()`                    | The rows Strait holds, with the field names of the protocol.                                                     |
| `outcome()`                    | Where the run stands, without sending a call.                                                                    |

The options are `input` (required when the workflow takes one), `journal` (rows saved before the first call, as a run
that ran before), `now` (the time the run starts, a `Date`, an ISO string or epoch milliseconds), `codeVersion`
(default `test`) and `retry` (the retry policy of the workflow, as `register()` sends it).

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
  const run = testWorkflow(pay, { input: { orderId: "ord_1" } });
  await run.drive();
  const { output } = await run.resolveInvoke("charge", chargeCard, { output: { chargeId: "ch_1" } });
  expect(output?.chargeId).toBe("ch_1");
});

test("a declined card ends the run", async () => {
  const run = testWorkflow(pay, { input: { orderId: "ord_1" } });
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
| `status`  | `queued` (a call is due later), `waiting`, `completed`, `failed` or `dead_letter`.                          |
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

It does not model run deadlines, pause, cancel, or `giveUpAfter`. A `waiting` row given in `options.journal` has
no wait of its own, so neither time nor an event resolves it. An event sent after the run ended is dropped.

## Jobs

`testJob(job, input, options?)` runs one attempt of a job as `serve()` or a worker would, on a run API in memory: the
input is checked by the job's schema, the handler gets a run context, and the result lists every call the job made to
Strait (log lines, progress, checkpoints, run data, memory, spawns). `options` sets `attempt`, `deadline`,
`idempotencyKey`, `lastCheckpoint` and `secrets`.

```ts
import { expect, test } from "bun:test";
import { testJob } from "@strait/ts/testing";
import { sendEmail } from "./jobs";

test("sends the email", async () => {
  const result = await testJob(sendEmail, { to: "ada@example.com" });
  expect(result).toMatchObject({ status: "completed" });
});
```

A declared error keeps its `type`, `data` and `retry`, and `error.data` has the type of the errors of the job; `retryable` says whether Strait would try the run again.

## Errors

A use of the engine that it cannot follow fails with a `TestEngineError`. Its `code` is stable and its `message` says
where the run stands and the fix.

| Code                           | When                                                                                 |
| ------------------------------ | ------------------------------------------------------------------------------------ |
| `strait.test_no_wait`          | `resolveInvoke` named a step with no open invoke, or another child than the step invoked. The message lists the open waits. |
| `strait.test_not_json`         | An input or a payload that JSON cannot carry.                                        |
| `strait.test_invalid_output`   | `resolveInvoke` got an output that the output schema of the child refuses.           |
| `strait.test_invalid_payload`  | `sendEvent` got a payload that the schema of the event refuses.                      |
| `strait.test_invalid_error`    | `resolveInvoke` got an error that the child does not declare, or data that its schema refuses. |
| `strait.test_invalid_journal`  | A row of `options.journal` that is not a row of the protocol.                        |
| `strait.test_invalid_option`   | An option or a duration of `advance` that cannot be read.                            |
| `strait.test_not_a_workflow`   | A value that `defineWorkflow` did not make, or new code of another workflow.         |
| `strait.test_runaway`          | The run took 1,000 calls without waiting or ending.                                  |

## Recorded HTTP

Code that calls the REST API can be tested against a recording: `createRecordingFetch` from `@strait/ts/node` records
requests and answers to a file, and `createReplayFetch` plays them back in order. A request past the end of the
recording fails with `strait.replay_exhausted`, and with `strict: true` one of another method or URL fails with
`strait.replay_mismatch`.

## See also

- [`workflows.md`](./workflows.md): the steps and their rules.
- [`authoring.md`](./authoring.md): jobs and the run context.
