# Authoring jobs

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
not retried. Give `output` to check the result as well.

The job is a `ServeJob`: give it to `serve()` (see [`serve.md`](./serve.md)) or
to `createWorker()` (see [`worker.md`](./worker.md)). The server routes a call
to a job with `?strait_job=<slug>` on the endpoint URL. Retries, timeouts and
queues are settings of the job on the server, not of the code.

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

## The run context

The handler's `ctx` talks to `/v2/sdk/runs/{run_id}/...` with the run token the
server sent with the call.

```ts fragment
ctx.runId, ctx.attempt, ctx.signal       // the attempt
ctx.secrets, ctx.previousError           // from the server
ctx.lastCheckpoint, ctx.lastCheckpointAt // resume after a retry
ctx.trace                                // the inbound trace context
ctx.log.info(message, data)              // batched to POST events, 500 per call
ctx.annotate({ customer: "acme" })       // at most 50, keys 128 and values 1024 characters
ctx.progress(percent, message, { step, etaSecs })
ctx.heartbeat()                          // also sent every 30 seconds while the handler runs
ctx.checkpoint(state)
ctx.output(key, value, { schema })
ctx.data.get/set/delete/list(key)        // run data
ctx.memory.get/set/delete/list(key)      // job memory, set takes { ttlSecs }
ctx.spawn(jobSlug, payload, { awaitCompletion })
ctx.continue(payload)
ctx.waitForEvent(eventKey, { timeoutSecs, filter })
ctx.reportCost(costMicrousd) // adds to the cost of this execution; the SDK sends the sum
ctx.chunk(text, { streamId, done })
```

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

## See also

- [`schema-adapters.md`](./schema-adapters.md): bringing your own validator.
- [`serve.md`](./serve.md): the HTTPS side.
- [`worker.md`](./worker.md): the gRPC side.
- [`workflows.md`](./workflows.md): workflows, which call steps.
