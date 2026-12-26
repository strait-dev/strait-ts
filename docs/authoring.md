# Jobs, apps and pipelines

A job is a slug, an input schema and a handler. The schema types the input the
handler gets; the value the handler returns is the result of the run.

## defineJob

```ts
import { defineJob, serve } from "@strait/ts";
import { z } from "zod";

export const sendEmail = defineJob(
  {
    slug: "send-email",
    name: "Send Email",
    input: z.object({ to: z.string(), subject: z.string() }),
  },
  async (input, ctx) => {
    ctx.log.info("sending", { to: input.to });
    await ctx.checkpoint({ stage: "rendered" });
    return { delivered: true };
  }
);

export const POST = serve({ jobs: [sendEmail] });
```

`input` takes a Standard Schema (Zod 3.24+, Valibot 1.0+, ArkType 2.0+), an
Effect Schema, or an adapter from [`schema-adapters.md`](./schema-adapters.md).
An input that does not match fails the run with `strait.invalid_input`, which is
not retried. Give `output` to check the result as well: a handler that returns a
wrong or missing field then does not compile. The schema must take the JSON of
what it gives, because each reader checks the output again; see
[Input and output](./workflows.md#input-and-output).

`errors` lists the errors of `defineError` the job may end with. A workflow that
invokes the job gets each one as its class.

The job carries its types: `InputOf`, `OutputOf` and `ErrorOf` read what a
caller sends, what a reader gets and how it can fail. Give the job to `serve()` (see [`serve.md`](./serve.md)) or
to `createWorker()` (see [`worker.md`](./worker.md)). The server routes a call
to a job with `?strait_job=<slug>` on the endpoint URL. Retries, timeouts,
limits, the queue and schedules are options of `defineJob` too; see
[`register.md`](./register.md).

From Effect, `defineJob` of `@strait/ts/effect` takes a handler that returns
an `Effect`; its `ctx` is the run context with every call as an `Effect`. The
job is the same kind of job and goes to the same `serve()` or `createWorker()`.

```ts
import { Effect, Schema } from "effect";
import { defineJob } from "@strait/ts/effect";

export const sendEmail = defineJob(
  { slug: "send-email", input: Schema.Struct({ to: Schema.String }) },
  (input, ctx) =>
    Effect.gen(function* () {
      yield* ctx.log.info(`sending to ${input.to}`);
      return { sent: true };
    }),
);
```

## One value for the whole service

`defineApp` puts the jobs, workflows and events of a service in one value. Two
jobs of one slug, two workflows of one slug and two events of one key do not
compile; where the types cannot show it, `defineApp` throws
`strait.invalid_config`.

```ts
import { defineApp, defineEvent, defineJob, serve } from "@strait/ts";
import { z } from "zod";

const sendEmail = defineJob({ slug: "send-email", input: z.object({ to: z.string() }) }, async () => null);
const bounced = defineEvent("email.{id}.bounced", z.object({ reason: z.string() }));

export const app = defineApp({ jobs: [sendEmail], events: [bounced] });
export type App = typeof app;
export const POST = serve({ jobs: app.jobs, workflows: app.workflows });
```

`createClient<App>()` triggers by slug with that type alone: see [Trigger runs](./client.md#with-only-the-type-of-the-app).
[Events](./workflows.md#events) says what `defineEvent` gives.

## The run context

The handler's `ctx` talks to `/v2/sdk/runs/{run_id}/...` with the run token the
server sent with the call.

```ts fragment
ctx.runId, ctx.attempt, ctx.signal       // the attempt
ctx.secrets, ctx.previousError           // from the server
ctx.lastCheckpoint, ctx.lastCheckpointAt // resume after a retry
ctx.idempotencyKey                       // the same on every attempt of the run: give it to a service you call
ctx.deadline                             // when the attempt must have ended, a Date, or undefined
ctx.trace                                // the inbound trace context
ctx.log.info(message, data)              // batched to POST events, 500 per call
ctx.annotate({ customer: "acme" })       // at most 50, keys 128 and values 1024 characters
ctx.progress(percent, message, { step, eta: "30s" })
ctx.heartbeat()                          // also sent every 30 seconds while the handler runs
ctx.checkpoint(state)
ctx.saveOutput(key, value, { schema })   // a named value next to the output
ctx.data.get/set/delete/list(key)        // run data
ctx.memory.get/set/delete/list(key)      // job memory, set takes { ttl: "1d" }
ctx.spawn(sendReceipt, input)            // starts a child run by its definition, and does not wait for it
ctx.continueAsNew(input)                 // starts the next run of this job; this one goes on, so return after it
ctx.reportCost(costMicrousd) // adds to the cost of this execution; the SDK sends the sum
ctx.chunk(text, { streamId, done })
```

A job does not wait for an event or for the output of a child: that is what a
[workflow](./workflows.md) is for, with `step.waitForEvent` and `step.invoke`.

When the server answers `claim_lost` or `run_ended`, the attempt is over:
`ctx.signal` aborts, the handler's result is dropped, and nothing more is sent.

## Pipelines

```ts
import { definePipeline, type JobId, registerPipeline } from "@strait/ts";
import { chargeOrder as fetchOrders, shipOrder as buildReport } from "./jobs";

declare const fetchId: JobId;
declare const reportId: JobId;

const nightly = definePipeline({
  slug: "nightly",
  steps: {
    fetch: { job: fetchOrders },
    report: { job: buildReport, dependsOn: ["fetch"] },
  },
});

// The ids of the jobs, by slug, from their registration.
await registerPipeline(client, nightly, { "fetch-orders": fetchId, "build-report": reportId });
```

`definePipeline` refuses unknown dependencies and cycles. `registerPipeline`
creates the pipeline with `POST /v2/pipelines`, steps in dependency order.

A pipeline is a fixed graph of jobs that Strait runs without calling your code between them. When the next step depends on
a result, or you need to wait, write a [workflow](./workflows.md).

## See also

- [`schema-adapters.md`](./schema-adapters.md): bringing your own validator.
- [`serve.md`](./serve.md): the HTTPS side.
- [`worker.md`](./worker.md): the gRPC side.
- [`workflows.md`](./workflows.md): workflows, which call steps.
