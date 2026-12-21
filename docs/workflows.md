# Workflows

A workflow is a function that calls steps. Strait runs it as many times as the run needs: each call gets the journal
of the steps that ended, a step that is in the journal gives its saved result without running again, and the next step
runs and is saved. A call ends when the code returns, fails, or waits for something (a sleep, an event, a child run).

Workflows speak workflow protocol 1.0, pinned in `contracts/protocol/workflow/v1`. The client is checked against its
vectors: `step-keys.json`, `replay.json`, `messages.json`, `signatures.json` and every case of `flows.json`.

## Define one

```ts
import { Schema } from "effect";
import { defineError, defineWorkflow } from "@strait/ts";

const chargeCard = async (orderId: string) => ({ id: `ch_${orderId}` });
const refund = async (chargeId: string) => ({ refunded: chargeId });

export const CardDeclined = defineError("card_declined", {
  data: Schema.Struct({ code: Schema.String }),
  retry: false,
});

export const checkout = defineWorkflow(
  {
    name: "checkout",
    input: Schema.Struct({ orderId: Schema.String }),
    output: Schema.Struct({ status: Schema.String }),
    errors: [CardDeclined],
  },
  async (order, step) => {
    const charge = await step.run("charge", () => chargeCard(order.orderId));
    const shipped = await step.waitForEvent("shipped", {
      event: `order.shipped:${order.orderId}`,
      schema: Schema.Struct({ tracking: Schema.String }),
      timeout: "7d",
    });
    if (shipped === null) {
      await step.run("refund", () => refund(charge.id));
      return { status: "refunded" };
    }
    await step.sleep("cool-off", "1d");
    return { status: `shipped ${shipped.tracking}` };
  }
);
```

The name is the slug of the workflow in Strait, as `slug` is for a job. The code outside of steps runs again on every
call, so it must do the same thing each time: read the clock, random numbers and the network inside `step.run`.

| Step                                                             | What it does                                                                                                                                         |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `step.run(name, fn, options?)`                                   | Runs `fn` once and saves its value, which is what JSON makes of it, or what `options.schema` gives. A failed try is tried again by the retry policy. |
| `step.sleep(name, duration)`                                     | Waits for a number of milliseconds, or `"30s"`, `"5m"`, `"1h"`, `"1d"`, up to 30 days.                                                               |
| `step.sleepUntil(name, time)`                                    | Waits until a `Date` or an RFC 3339 time.                                                                                                            |
| `step.waitForEvent(name, { event, timeout?, filter?, schema? })` | Waits for an event and gives its payload, or what `schema` gives, or `null` after the timeout.                                                       |
| `step.invoke(name, target, input, options?)`                     | Starts a child run of a workflow, job or pipeline and gives its output.                                                                              |
| `step.all(name, branches, options?)`                             | Runs branches at the same time and gives each value. Each branch gets a `step` of its own.                                                           |
| `step.race(name, branches)`                                      | Runs branches at the same time; the first that ends decides.                                                                                         |
| `step.select(name, waits)`                                       | Waits for the first of several sleeps and events.                                                                                                    |
| `step.patched(id)`                                               | Whether this run takes the new way of a code change. It never changes for a run.                                                                     |
| `step.defer(name, cleanup)`                                      | Registers a cleanup that runs after the run ended, the last registered first.                                                                        |

`step.select` and two waits met at once: over `serve()` the wait written first wins; on a worker Strait gets the waits
as a map with no order and takes the label that sorts first. Do not rely on either: when the winner matters, check the
values after the select, or wait for one thing at a time.

A name has 1 to 255 characters and no control characters. Two steps with one name in one branch get the counters 0, 1,
and so on. A patch id is a name too: `step.patched("ship")` and `step.run("ship")` in one branch would get one step key,
so the second of them is refused with `strait.invalid_step`. Give a patch an id that no step of its branch uses, such as
`ship-v2`.

## Input and output

`input` and `output` are optional schemas, and the types of the code come from them.

- The input is checked at the start of each call, before any step, and the code gets what the schema gives. An input
  that does not fit ends the run with `strait.invalid_input`, never tried again: its message and `data.field` name the
  field.
- The output is checked before the run completes; an Effect Schema encodes it, as the output of a job is. An output
  that does not fit ends the run with `strait.invalid_output`, never tried again.
- Both types start with `strait.`, so Strait ends the run `dead_letter` (`job_error`) at once and keeps the error, as
  for every error of its own types. Only a type of yours with `retry: false` ends a run `failed`.
- The JSON Schema of `input` is the `input_schema` of the workflow in registration and in the describe answer. The
  JSON Schema of `output` is its `result_schema` in the describe answer; registration has no field for it. Both count
  in the hash of the code version. `register`, `registerWorkflows` and `resolveCodeVersion` take the workflows of
  `defineWorkflow` as `serve()` does, so they send and hash what `serve()` reports.

Every schema of the workflow API takes the same thing: an Effect Schema as it is, or any Standard Schema (Zod,
Valibot, ArkType), as `defineJob` does. That holds for `input`, `output`, the `data` of `defineError`, and the `schema`
of `step.run`, `step.waitForEvent` and an event wait of `step.select`. An Effect Schema encodes what the code gives
before it is saved or sent (the result of a step, the data of an error, the output) and decodes what comes back, so a
`Schema.NumberFromString` field is a number in the code and a string in the journal. Any other schema checks the JSON
and gives what it gives.

## Errors

`defineError(type, { data?, retry? })` declares a type of error: one class, whose `_tag` is its type. Throw it from the
code or a step: Strait saves its type and data, and with `retry: false` does not try the step again. List it in
`errors` and a step, or a parent that invokes the workflow, gets it back as the class with its data checked by its
schema. Any other error is a `WorkflowError` with its `type`, `message`, `data`, `retry` and `step`.

## The Effect API

`@strait/ts/effect` has the same `defineWorkflow`, with code that is an `Effect` and steps that return Effects:

```ts
import { Effect, Option, Schema } from "effect";
import { defineError, defineWorkflow } from "@strait/ts/effect";

const CardDeclined = defineError("card_declined", {
  data: Schema.Struct({ code: Schema.String }),
  retry: false,
});

const chargeCard = (orderId: string) =>
  orderId.startsWith("blocked")
    ? Effect.fail(new CardDeclined({ code: "blocked" }))
    : Effect.succeed({ id: `ch_${orderId}` });

export const checkout = defineWorkflow(
  {
    name: "checkout",
    input: Schema.Struct({ orderId: Schema.String }),
    errors: [CardDeclined],
  },
  (order, step) =>
    Effect.gen(function* () {
      const charge = yield* step.run("charge", chargeCard(order.orderId));
      const shipped = yield* step.waitForEvent("shipped", {
        event: `order.shipped:${order.orderId}`,
        timeout: "7d",
      });
      return Option.match(shipped, {
        onNone: () => ({ status: "refunded", charge: charge.id }),
        onSome: () => ({ status: "done", charge: charge.id }),
      });
    }).pipe(
      Effect.catchTag("card_declined", (declined) =>
        Effect.succeed({ status: "declined", charge: declined.data.code })
      )
    )
);
```

- A step fails with an `UndeclaredError`, a `WorkflowError` whose `_tag` is `"WorkflowError"`, or with a declared
  error as its class, so `Effect.catchTag` takes `"WorkflowError"` and the type of each declared error, also when the
  errors of several steps or branches meet in one effect. A failure of step code that is not a workflow error is saved
  as an undeclared error and comes back as an `UndeclaredError`.
- `step.waitForEvent` gives an `Option`.
- The code of a workflow needs no service: provide what it uses inside it.
- A step is stopped by interruption, so its info has no `signal`.

Both flavors run on one engine: the same workflow written in each sends the same saves and leaves the same journal
(`test/parity/parity.test.ts`). `serve()`, `createWorker()` and `step.invoke` take a workflow of either flavor.

## Run them

Over HTTP, with [`serve()`](./serve.md#workflow-calls):

```ts
import { defineWorkflow } from "@strait/ts";
import { serve } from "@strait/ts/serve";
import { jobs } from "./jobs";

const checkout = defineWorkflow({ name: "checkout" }, async (input: { orderId: string }, step) =>
  step.run("charge", () => ({ charged: input.orderId }))
);

export const POST = serve({
  jobs,
  workflows: [checkout],
  codeVersion: process.env.GIT_SHA,
});
```

On a [worker](./worker.md), with the stream to the gateway:

```ts
import { defineWorkflow } from "@strait/ts";
import { createWorker } from "@strait/ts/worker";

const checkout = defineWorkflow({ name: "checkout" }, async (input: { orderId: string }, step) =>
  step.run("charge", () => ({ charged: input.orderId }))
);

await createWorker({
  workflows: [checkout],
  codeVersion: process.env.GIT_SHA,
}).start();
```

Each call runs against the Strait API with the run token of the call: `POST /v2/sdk/runs/{run_id}/steps` saves steps
(on a worker, saves go on the stream as `step_save`), `GET` of the same route reads pages of a long journal, and
`/values` holds results over the inline limit of the project, which go by reference and are checked by SHA-256.

The code version says which build a call needs. A handler or a worker answers a call of another version with
`version_gone`, and Strait moves the run to a handler of its version or holds it, as the workflow's
`version_gone_policy` says. The version of a deploy is `codeVersion`, else `STRAIT_CODE_VERSION`, else the host's git
commit, else `sha256:` and the hash of the job and workflow definitions, where a workflow counts as its slug (its
name), the JSON Schema of its input as `input_schema` and of its output as `result_schema`
([rule](./compatibility.md#code-versions)).

## Protocol versions

The client speaks workflow protocol 1.0 only. `serve()` refuses a call of any other version with
`Strait-Refusal: protocol_unsupported`, naming `minimum_version` and `maximum_version` and which side to update. A save
that Strait answers with `upgrade_required` or `server_older` ends the call failed with `strait.protocol_error` and a
message that says what to update.

## Testing

`testWorkflow` from `@strait/ts/testing` runs a workflow in the test process, on the same core and with the same
replay rules as the server, with a clock that moves only when the test says so. [`testing.md`](./testing.md) says how.

## See also

- [`testing.md`](./testing.md): the test engine.
- [`serve.md`](./serve.md): the HTTPS side.
- [`worker.md`](./worker.md): the gRPC side.
- [`effect.md`](./effect.md): the two entries.
