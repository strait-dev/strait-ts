# Authoring DSL

The authoring DSL turns local code into Strait-registered jobs. Everything is type-safe end-to-end:
the schema you supply drives both the registration body and the
`run(payload, ctx)` payload type.

## defineJob

```ts
import { defineJob, zodSchema } from "@strait/ts";

const sendEmailJob = defineJob({
  name: "Send Email",
  slug: "send-email",
  projectId: "proj_123",
  executionMode: "http", // or "worker" — see below
  schema: zodSchema({
    parse: (input) => input as { to: string; subject: string },
    toJSON: () => ({ type: "object" }),
  }),
  run: async (payload, ctx) => {
    await ctx.heartbeat();
    return { delivered: true };
  },
});
```

| Method | What it does |
| -- | -- |
| `register(client)` | `POST /v1/jobs` — registers the job + project. |
| `trigger(client, input)` | Validates input via schema, returns `RunId`. |
| `triggerAndWait(...)` | Trigger + poll `waitForRun` until terminal. |
| `triggerResult(...)` | Same as `trigger`, but returns `SdkResult<...>`. |
| `batchTrigger(...)` | Fan-out trigger via `/v1/jobs/{id}/trigger/bulk`. |
| `run(payload, ctx)` | Local execution handler invoked by serve/worker. |

## Execution mode

`executionMode: "http" | "worker"` selects the transport:

- `"http"` — the platform delivers a webhook to `endpointUrl`. The
  serve handler verifies the HMAC and dispatches to `run`. See
  [`docs/serve.md`](./serve.md).
- `"worker"` — the platform queues the run; a long-lived
  `createWorker` process picks it up via gRPC. See
  [`docs/worker.md`](./worker.md).

If `executionMode` is omitted, it is derived from whether `endpointUrl`
is set.

## RunContext

Every `run(payload, ctx)` invocation receives a JWT-scoped `RunContext`:

```ts
ctx.heartbeat()                  // keep-alive
ctx.checkpoint(state)            // persist progress
ctx.progress({ percent, ... })   // structured progress
ctx.log(level, message)          // structured logs
ctx.usage({ tokens, costMicrousd })
ctx.toolCall({ tool, input, output })
ctx.output(value)                // streaming output
ctx.waitForEvent(name, ...)
ctx.spawn(jobOrWorkflow, input)  // child runs
ctx.continue(checkpointKey)
ctx.annotate(annotations)
ctx.complete() / ctx.fail(err)
ctx.signal                       // AbortSignal
```

The HTTP variant uses the regular SDK client; the worker variant uses a
client scoped to the run by the run token that comes with each call.

## See also

- [`docs/schema-adapters.md`](./schema-adapters.md) — bringing your own validator.
- [`docs/serve.md`](./serve.md) — HTTPS push side of `executionMode: "http"`.
- [`docs/worker.md`](./worker.md) — gRPC side of `executionMode: "worker"`.
