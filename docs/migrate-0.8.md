# Move to 0.8

0.8.0 makes the types of the SDK carry your definitions: a slug, an input, an output, an error or an event that is wrong
does not compile. The wire, the step keys and the hash of a code version are the same, so runs that 0.7 started go on.

Let the compiler lead: update the package, run `tsc`, and fix each error with the section it belongs to.

Other changes of 0.8.0 are in the changelog: `createClient()` reads the environment, and some helpers left the root
entry.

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

`ctx.waitForEvent` takes an event of `defineEvent`, no longer a key. `step.waitForEvent` and `step.select` take one too,
and still take `{ event, schema }`.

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

The timeout of `ctx.waitForEvent` is a duration: `{ timeout: "3d" }` for `{ timeoutSecs: 259_200 }`.

### `ctx.spawn` takes the job

```ts fragment
await ctx.spawn("send-receipt", { orderId }, { awaitCompletion: true, awaitTimeoutSecs: 600 }); // 0.7
await ctx.spawn(sendReceipt, { orderId }, { waitForRun: true, timeout: "10m" });                // 0.8
```

The input is checked with the schema of the child before the run is started. `ctx.continue` checks the input of its own
job in the same way.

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

### An event with a `null` payload

In 0.7 a wait for an event with a schema gave `null` for a payload that was `null`, without asking the schema. Now the
schema is asked. When it does not take `null`, the run ends with `strait.invalid_result`, also a run of 0.7 that already
passed the wait. If you send events without a payload, make the schema take `null`, such as `z.object({ ... }).nullable()`.

### Types

- `Job` and `WorkflowDefinition` have other type parameters. Read a definition with `InputOf`, `OutputOf`, `OutputJsonOf`
  and `ErrorOf`, or take any one as `AnyJob` or `AnyWorkflow`.
- `JobTarget` and `TargetErrors` are gone.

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

## New

- [`createClient<App>()`](./client.md#with-only-the-type-of-the-app) triggers by slug, with only the type of an app.
- [`defineApp`](./authoring.md#one-value-for-the-whole-service) puts the jobs, workflows and events of a service in one
  value, and refuses two of one slug.
- An error about a step, such as `strait.invalid_step`, shows your line first in its stack.
