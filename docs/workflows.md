# Workflows

A workflow is a function that calls steps. Strait runs it as many times as the run needs: each call gets the journal
of the steps that ended, a step that is in the journal gives its saved result without running again, and the next step
runs and is saved. A call ends when the code returns, fails, or waits for something (a sleep, an event, a child run).

Workflows speak workflow protocol 1.0.

## Define one

```ts
import { Schema } from "effect";
import { defineError, defineEvent, defineWorkflow } from "@strait/ts";

const chargeCard = async (orderId: string) => ({ id: `ch_${orderId}` });
const refund = async (chargeId: string) => ({ refunded: chargeId });

export const CardDeclined = defineError("card_declined", {
  data: Schema.Struct({ code: Schema.String }),
  retry: false,
});

export const shipped = defineEvent("order.{orderId}.shipped", Schema.Struct({ tracking: Schema.String }));

export const checkout = defineWorkflow(
  {
    slug: "checkout",
    input: Schema.Struct({ orderId: Schema.String }),
    output: Schema.Struct({ status: Schema.String }),
    errors: [CardDeclined],
  },
  async (order, step) => {
    const charge = await step.run("charge", () => chargeCard(order.orderId));
    const parcel = await step.waitForEvent("shipped", shipped({ orderId: order.orderId }), { timeout: "7d" });
    if (parcel === null) {
      await step.run("refund", () => refund(charge.id));
      return { status: "refunded" };
    }
    await step.sleep("cool-off", "1d");
    return { status: `shipped ${parcel.tracking}` };
  }
);
```

`slug` names the workflow in Strait, as it does for a job, and `name` is an optional text for people. The code outside of steps runs again on every
call, so it must do the same thing each time: read the clock, random numbers and the network inside `step.run`.

The function gets a third argument, `ctx`, with `ctx.runId` and `ctx.idempotencyKey`. Both are the same in every call of
the run and in its cleanup, so they are safe outside of a step. For a call to another service inside a step, use
the key of the step, `info.idempotencyKey`: it is another one for each step.

| Step                                                             | What it does                                                                                                                                         |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `step.run(name, fn, options?)`                                   | Runs `fn` once and saves its value, which is what JSON makes of it, or what `options.schema` gives. A failed try is tried again by the retry policy. |
| `step.sleep(name, duration)`                                     | Waits for a number of milliseconds, or `"30s"`, `"5m"`, `"1h"`, `"1d"`, up to 30 days.                                                               |
| `step.sleepUntil(name, time)`                                    | Waits until a `Date` or an RFC 3339 time.                                                                                                            |
| `step.waitForEvent(name, event, { timeout?, filter? }?)`         | Waits for an [event](#events) and gives its payload, checked with its schema, or `null` after the timeout.                                           |
| `step.invoke(name, target, input, options?)`                     | Starts a child run of a workflow or job and gives its output. It takes the definition, so the input, the output and the errors are typed.  |
| `step.all(name, branches, options?)`                             | Runs branches at the same time and gives each value. Each branch gets a `step` of its own.                                                           |
| `step.race(name, branches)`                                      | Runs branches at the same time; the first that ends decides.                                                                                         |
| `step.select(name, waits)`                                       | Waits for the first of several sleeps, events and child runs.                                                                                        |
| `step.patched(id)`                                               | Whether this run takes the new way of a code change. It never changes for a run.                                                                     |
| `step.defer(name, cleanup)`                                      | Registers a cleanup that runs after the run ended, the last registered first.                                                                        |

`step.select` and two waits met at once: over `serve()` the wait written first wins; on a worker Strait gets the waits
as a map with no order and takes the label that sorts first. Do not rely on either: when the winner matters, check the
values after the select, or wait for one thing at a time.

### Retries of a step

`step.run` takes the retry policy of the step as `retry`. It replaces the policy of the workflow, the `retry` of
`defineWorkflow`, as a whole: a field you leave out of it takes Strait's default (3 attempts, exponential from 1 s),
not the workflow's value. A step without `retry` uses the policy of the workflow.

A workflow without its own `retry` has one more default: when Strait cannot reach its endpoint (no connection, 502 or
503), it makes 10 calls in a row over about 8.5 minutes. Every other failure stops after 3. A `retry` that you wrote is
followed exactly.

```ts
import { defineWorkflow } from "@strait/ts";

export const charge = defineWorkflow({ slug: "charge" }, async (input: { orderId: string }, step) =>
  step.run("charge", () => ({ charged: input.orderId }), {
    retry: { maxAttempts: 5, backoff: "exponential", initialDelay: "2s", maxDelay: "5m", giveUpAfter: "1h" },
  })
);
```

`backoff: "custom"` takes its delays from `delays: ["1s", "10s", "1m"]`. The delays are whole seconds.

### Events

`defineEvent(key, schema)` defines an event once, for the code that sends it and the code that waits for it. The parts
of the key that change are in braces, and calling the definition with them gives one event:

```ts
import { defineEvent, defineWorkflow } from "@strait/ts";
import { z } from "zod";

export const approved = defineEvent("order.{orderId}.approved", z.object({ by: z.string() }));
export const canceled = defineEvent("order.{orderId}.canceled", z.object({ reason: z.string() }));

export const review = defineWorkflow(
  { slug: "review", input: z.object({ orderId: z.string() }) },
  async ({ orderId }, step) => {
    const first = await step.select("answer", {
      approved: approved({ orderId }),
      canceled: canceled({ orderId }),
      late: { sleep: "3d" },
    });
    return first.label === "approved" ? { by: first.value?.by ?? null } : { by: null };
  }
);
```

- The payload is checked with the schema where it is waited for. One that does not fit fails the wait with
  `strait.invalid_result`. Catch it, or it ends the run.
- A part goes into the key as it is. Do not make one from text a stranger writes: with a `.` in it, it may name the
  event of someone else.
- A payload that is `null` goes through the schema too. When the schema takes `null`, `step.waitForEvent` of the Promise
  API gives `null` for it and for the timeout; the Effect API gives `Option.some(null)` and `Option.none()`.
- An event with no definition is `{ event: "some.key", schema }` in the place of one. Without `schema` its payload is
  `unknown`.

### Send an event from a step

There is no step that sends an event. Use the client inside `step.run`, with the key of the step as `dedupeKey`. A
step that is tried again then sends the event once:

```ts
import { createClient, defineEvent, defineWorkflow } from "@strait/ts";
import { z } from "zod";

const strait = createClient();
const packed = defineEvent("order.{orderId}.packed", z.object({ boxes: z.number() }));

export const pack = defineWorkflow(
  { slug: "pack", input: z.object({ orderId: z.string() }) },
  async ({ orderId }, step) => {
    await step.run("tell-packed", async (info) => {
      await strait.sendEvent(packed({ orderId }), { boxes: 2 }, { dedupeKey: info.idempotencyKey });
    });
  }
);
```

To start a run that this one does not wait for, do the same with `strait.trigger` and `idempotencyKey`. To wait for its
output, use `step.invoke`.

### Text, logs and costs of a step

A step has no `chunk`, no `log` and no `reportCost`: Strait takes these from a job. Put work that streams or that has a
cost, such as a call of a model, in a job, and start it with `step.invoke`. [`agents.md`](./agents.md) shows an agent.

### A loop that is long or never ends

A run has a limit of steps: 1,000 by default, and up to 10,000 for a project. A loop that may pass it goes on in a new
run. The last `step.run` triggers that run with what it needs to know, and with the key of the step:

```ts
import { createClient, defineWorkflow } from "@strait/ts";
import { z } from "zod";

const strait = createClient();
const Cursor = z.object({ page: z.number() });
const PAGES_IN_A_RUN = 200;

const importPage = async (page: number) => ({ more: page < 5000 });

export const importAll = defineWorkflow({ slug: "import-all", input: Cursor }, async ({ page: first }, step) => {
  for (let page = first; page < first + PAGES_IN_A_RUN; page++) {
    const { more } = await step.run("import", () => importPage(page));
    if (!more) {
      return;
    }
  }
  await step.run("go-on", async (info) => {
    await strait.trigger(importAll, { page: first + PAGES_IN_A_RUN }, { idempotencyKey: info.idempotencyKey });
  });
});
```

- With the key of the step, a step that is tried again finds the run it started and starts no second one.
- Strait does not link the two runs. The first one completes, and to cancel it does not cancel the next. Whoever waits
  for the output of the first gets it before the loop is done. Keep `ctx.runId` in the input of the next run when you
  want to find the way back.
- Do not return what that step gives: the output type of a workflow cannot depend on itself, and it does not compile.
- Make it the last step. What runs after it runs next to the new run.

### Await every step

A run whose code returns while a step nobody awaited still runs, or without ever asking for its result, ends
`dead_letter` with `strait.step_not_awaited`, also when the step worked. The error names the step and is not tried
again. The fix is to `await` the step, or to give steps that run at the same time to `step.all`:

```ts
import { defineWorkflow } from "@strait/ts";

export const checkout = defineWorkflow({ slug: "checkout" }, async (input: { orderId: string }, step) => {
  // Without this `await` the run fails: step.run("audit") was not awaited.
  await step.run("audit", () => ({ audited: input.orderId }));
  return { done: true };
});
```

- A promise may be stored and awaited later. An ignored error, `step.run(...).catch(() => {})`, is not an await: when
  the step still runs as the code returns, the run fails. The same holds for a step that lost a `Promise.race`; use
  `step.race`.
- These are not mistakes: the branches that lost a `step.race` or that `failFast` canceled, the waits a `step.select`
  did not take, and `step.defer`, which gives no result (only one that Strait could not register counts). When the code throws, its own error ends the run.
- A step that did not begin before the code returned is not started. One that runs then ends first, and is saved.
- In the Effect API the rule is for a forked step: join its fiber. A forked step that is still running when the code
  ends fails the run; one that ended before is not seen, because an Effect fiber does not say who read it.

**Runs of 0.7 in flight.** 0.7 completed such a run. On 0.8 the call that reaches the end of the code fails the run,
whether the step was saved before or not, and the run stays `dead_letter`; runs that completed are not touched. Add the
missing `await` before or together with the upgrade: it changes no step key and no order, so a run in flight goes on
with its saved steps and completes. To find these places, turn on the [lint rules](./lint.md).

### Code that changed

When the code no longer meets the saved steps of a run, the run ends `dead_letter` with `code_changed`. The message names
up to three saved steps the code did not meet and up to three new steps it met in their place. Two causes are common: a
clock, a random value or a network read outside of a step chose another way (move it into `step.run`), or a deploy
changed the steps (put the change behind `step.patched`).

[`checkDeploy`](./check-deploy.md) finds the open runs that new code would break before you deploy it.

### Names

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
  in the hash of the code version. `register` and `resolveCodeVersion` take the workflows of
  `defineWorkflow` as `serve()` does, so they send and hash what `serve()` reports.

The output of a child is checked too: `step.invoke`, and an `invoke` of `step.select`, check it with the output schema
of the definition they get, and give what that schema gives. So with a two-way schema (an Effect Schema such as
`Schema.NumberFromString`, or a Zod `z.codec`) the parent gets the decoded value of a job and of a workflow alike: a
number, or a `Date`.

Every reader checks the output again, so an output schema must take the JSON of what it gives. A schema that goes one
way only does not, such as `z.string().transform((text) => new Date(text))`: it does not compile as `output`, and where
the types cannot show it the run ends with `strait.invalid_output`. Use `z.codec`, or an Effect Schema that encodes to
JSON (`Schema.DateFromString`, not `Schema.Date`). A workflow or a job without an `output` schema gives what JSON makes
of the value its code returned, and `null` when it returns nothing.

An output that does not fit, and the payload of an event that does not fit the `schema` of its wait, give a
`WorkflowError` with the type `strait.invalid_result`, which names the step and the field and is never tried again.
Catch it, or it ends the run `dead_letter`.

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
import { defineError, defineEvent, defineWorkflow } from "@strait/ts/effect";

const CardDeclined = defineError("card_declined", {
  data: Schema.Struct({ code: Schema.String }),
  retry: false,
});

const shipped = defineEvent("order.{orderId}.shipped", Schema.Struct({ tracking: Schema.String }));

const chargeCard = (orderId: string) =>
  orderId.startsWith("blocked")
    ? Effect.fail(new CardDeclined({ code: "blocked" }))
    : Effect.succeed({ id: `ch_${orderId}` });

export const checkout = defineWorkflow(
  {
    slug: "checkout",
    input: Schema.Struct({ orderId: Schema.String }),
    errors: [CardDeclined],
  },
  (order, step) =>
    Effect.gen(function* () {
      const charge = yield* step.run("charge", chargeCard(order.orderId));
      const parcel = yield* step.waitForEvent("shipped", shipped({ orderId: order.orderId }), { timeout: "7d" });
      return Option.match(parcel, {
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
- The code may fail only with the errors of `errors` and those of the SDK. Another one does not compile, and the
  compiler names it: declare it, catch it, or end with `Effect.orDie`.
- `step.waitForEvent` gives an `Option`.
- The code of a workflow needs no service: provide what it uses inside it.
- A step is stopped by interruption, so its info has no `signal`.

Both flavors run on one engine: the same workflow written in each sends the same saves and leaves the same journal.
`serve()`, `createWorker()` and `step.invoke` take a workflow of either flavor.

## Run them

Over HTTP, with [`serve()`](./serve.md#workflow-calls):

```ts
import { defineWorkflow } from "@strait/ts";
import { serve } from "@strait/ts/serve";
import { jobs } from "./jobs";

const checkout = defineWorkflow({ slug: "checkout" }, async (input: { orderId: string }, step) =>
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

const checkout = defineWorkflow({ slug: "checkout" }, async (input: { orderId: string }, step) =>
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
`version_gone`, and Strait moves the run to the version that answers or holds it, as the workflow's
`versionGonePolicy` says. The version of a deploy is `codeVersion`, else `STRAIT_CODE_VERSION`, else the host's git
commit, else `sha256:` and the hash of what the job and workflow definitions declare (slugs, schemas, settings,
schedules), not the code inside them ([rule](./compatibility.md#code-versions)).

## Protocol versions

The client speaks workflow protocol 1.0 only. `serve()` refuses a call of any other version with
`Strait-Refusal: protocol_unsupported`, naming `minimum_version` and `maximum_version` and which side to update. A save
that Strait answers with `upgrade_required` or `server_older` ends the call failed with `strait.protocol_error` and a
message that says what to update.

## Testing

`testWorkflow` from `@strait/ts/testing` runs a workflow in the test process, on the same core and with the same
replay rules as the server, with a clock that moves only when the test says so. [`testing.md`](./testing.md) says how.

## See also

- [`agents.md`](./agents.md): an agent that streams, calls tools and waits for a person.
- [`testing.md`](./testing.md): the test engine.
- [`check-deploy.md`](./check-deploy.md): the check of the open runs before a deploy.
- [`serve.md`](./serve.md): the HTTPS side.
- [`worker.md`](./worker.md): the gRPC side.
- [`effect.md`](./effect.md): the two entries.
