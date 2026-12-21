# Workflows

A workflow is a function that calls steps. Strait runs it as many times as the run needs: each call gets the journal
of the steps that ended, a step that is in the journal gives its saved result without running again, and the next step
runs and is saved. A call ends when the code returns, fails, or waits for something (a sleep, an event, a child run).

Workflows speak workflow protocol 1.0, pinned in `contracts/protocol/workflow/v1`. The client is checked against its
vectors: `step-keys.json`, `replay.json`, `messages.json`, `signatures.json` and every case of `flows.json`.

## Define one

```ts
import { defineError, defineWorkflow } from "@strait/ts";

export const CardDeclined = defineError("card_declined", { retry: false });

export const checkout = defineWorkflow(
  { name: "checkout", errors: [CardDeclined] },
  async (input: { orderId: string }, step) => {
    const charge = await step.run("charge", () => chargeCard(input.orderId));
    const shipped = await step.waitForEvent("shipped", {
      event: `order.shipped:${input.orderId}`,
      timeout: "7d",
    });
    if (shipped === null) {
      await step.run("refund", () => refund(charge.id));
      return { status: "refunded" };
    }
    await step.sleep("cool-off", "1d");
    return { status: "done", tracking: shipped };
  }
);
```

The name is the slug of the workflow in Strait. The code outside of steps runs again on every call, so it must do the
same thing each time: read the clock, random numbers and the network inside `step.run`.

| Step                                                    | What it does                                                                                                                                         |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `step.run(name, fn, options?)`                          | Runs `fn` once and saves its value, which is what JSON makes of it, or what `options.schema` gives. A failed try is tried again by the retry policy. |
| `step.sleep(name, duration)`                            | Waits for a number of milliseconds, or `"30s"`, `"5m"`, `"1h"`, `"1d"`, up to 30 days.                                                               |
| `step.sleepUntil(name, time)`                           | Waits until a `Date` or an RFC 3339 time.                                                                                                            |
| `step.waitForEvent(name, { event, timeout?, filter? })` | Waits for an event and gives its payload, or `null` after the timeout.                                                                               |
| `step.invoke(name, target, input, options?)`            | Starts a child run of a workflow, job or pipeline and gives its output.                                                                              |
| `step.all(name, branches, options?)`                    | Runs branches at the same time and gives each value. Each branch gets a `step` of its own.                                                           |
| `step.race(name, branches)`                             | Runs branches at the same time; the first that ends decides.                                                                                         |
| `step.select(name, waits)`                              | Waits for the first of several sleeps and events.                                                                                                    |
| `step.patched(id)`                                      | Whether this run takes the new way of a code change. It never changes for a run.                                                                     |
| `step.defer(name, cleanup)`                             | Registers a cleanup that runs after the run ended, the last registered first.                                                                        |

A name has 1 to 255 characters and no control characters. Two steps with one name in one branch get the counters 0, 1,
and so on.

## Errors

`defineError(type, { data?, retry? })` declares a type of error: one class, whose `_tag` is its type. Throw it from the
code or a step: Strait saves its type and data, and with `retry: false` does not try the step again. List it in
`errors` and a step, or a parent that invokes the workflow, gets it back as the class with its data checked by its
schema. Any other error is a `WorkflowError` with its `type`, `message`, `data`, `retry` and `step`.

## The Effect API

`@strait/ts/effect` has the same `defineWorkflow`, with code that is an `Effect` and steps that return Effects:

```ts
import { Effect, Option } from "effect";
import { defineWorkflow } from "@strait/ts/effect";

import { CardDeclined } from "./errors";

export const checkout = defineWorkflow(
  { name: "checkout", errors: [CardDeclined] },
  (input: { orderId: string }, step) =>
    Effect.gen(function* () {
      const charge = yield* step.run("charge", chargeCard(input.orderId));
      const shipped = yield* step.waitForEvent("shipped", {
        event: `order.shipped:${input.orderId}`,
        timeout: "7d",
      });
      return Option.match(shipped, {
        onNone: () => ({ status: "refunded", charge: charge.id }),
        onSome: (tracking) => ({ status: "done", tracking }),
      });
    }).pipe(
      Effect.catchTag("card_declined", () =>
        Effect.succeed({ status: "declined" })
      )
    )
);
```

- A step fails with a `WorkflowError`, or with a declared error as its class, so `Effect.catchTag` takes its type. A
  failure of step code that is not a workflow error is saved as an undeclared error and comes back as a
  `WorkflowError`.
- `step.waitForEvent` gives an `Option`.
- The code of a workflow needs no service: provide what it uses inside it.
- A step is stopped by interruption, so its info has no `signal`.

Both flavors run on one engine: the same workflow written in each sends the same saves and leaves the same journal
(`test/parity/parity.test.ts`). `serve()`, `createWorker()` and `step.invoke` take a workflow of either flavor.

## Run them

Over HTTP, with [`serve()`](./serve.md#workflow-calls):

```ts
import { serve } from "@strait/ts/serve";

export const POST = serve({
  jobs,
  workflows: [checkout],
  codeVersion: process.env.GIT_SHA,
});
```

On a [worker](./worker.md), with the stream to the gateway:

```ts
import { createWorker } from "@strait/ts/worker";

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
commit, else `sha256:` and the hash of the job and workflow definitions, where a workflow counts as `{ slug: name }`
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
