# Move to 0.7

0.7.0 needs a server of **Strait 2.0 or later**. Earlier versions work only with Strait 1 and are deprecated: keep them
only while your server is Strait 1. Move the server and the SDK together. This guide compares with 0.6, the last code for Strait 1. 0.1.x on npm
has the same job, workflow and client shapes, and no `serve()` or worker.

This guide shows the names of 0.7. Some have another name since 0.8: go on with [`migrate-0.8.md`](./migrate-0.8.md).

The short version:

- `defineJob({ slug, input }, handler)` replaces `defineJob({ name, slug, projectId, executionMode, schema, run })`.
- `serve({ jobs })` replaces `createServeHandler({ signingSecret, jobs })` and most host adapters.
- `createWorker({ queues, slots, jobs })` replaces the worker with `slotsTotal`, `transportFactory` and `clientFactory`.
- `client.jobs.trigger(...)` and `client.subscribe(...)` replace `job.trigger(client, ...)` and `client.subscribeToRun(...)`.
- `defineWorkflow` is now a durable workflow in code. The old step list is `definePipeline`.
- `ctx.state` is `ctx.data`.

Each change has a section below. A coding agent can do this move: point it at this file and the root `AGENTS.md`.

## Install

```bash
bun add @strait/ts@^0.7.0 effect@4.2.1
```

- ESM only, Node 22 or later. `require("@strait/ts")` no longer works.
- Workers also need `@bufbuild/protobuf @connectrpc/connect @connectrpc/connect-node`. They are optional peers, so
  projects that only use `serve()` do not install them.
- `@strait/react` moves to 0.7.0 with it.

## Jobs

Before:

```ts fragment
import { defineJob, zodSchema } from "@strait/ts";

const summarize = defineJob({
  name: "Summarize",
  slug: "summarize",
  projectId: "proj_123",
  executionMode: "http",
  schema: zodSchema(z.object({ text: z.string() })),
  run: async (payload, ctx) => {
    await ctx.heartbeat();
    return { summary: payload.text.slice(0, 80) };
  },
});
```

After:

```ts
import { defineJob } from "@strait/ts";
import { Schema } from "effect";

export const summarize = defineJob(
  { slug: "summarize", input: Schema.Struct({ text: Schema.String }) },
  async (input, ctx) => {
    await ctx.heartbeat();
    return { summary: input.text.slice(0, 80) };
  }
);
```

- The handler is the second argument. `run` is gone.
- `input` takes the schema itself: an Effect Schema or any Standard Schema (Zod 3.24+, Valibot 1+, ArkType 2+).
  The wrappers `zodSchema(...)`, `effectSchema(...)`, `standardSchema(...)` and `customSchema(...)` are no longer
  needed: remove them. 0.8 has only `customSchema` and `effectSchema`.
- `projectId` is gone: the API key or the signed call says which project.
- `executionMode` is gone: a job served by `serve()` runs over HTTPS, a job given to `createWorker` runs on a worker.
- `name` and `description` stay, and are optional.
- `ctx.state` is `ctx.data`, a store with `get`, `set`, `delete` and `list`. `ctx.memory` keeps its name.
- To stop retries, throw a declared error from `defineError(type, { retry: false })` instead of a special error
  class.
- `strait.json` is no longer read. Settings live in code and environment variables.

## Serve over HTTPS

Before:

```ts fragment
import { createServeHandler } from "@strait/ts/serve";
import { toVercelHandler } from "@strait/ts/serve/vercel";

export const POST = toVercelHandler({
  handler: createServeHandler({ signingSecret: process.env.STRAIT_SIGNING_SECRET!, jobs: [summarize] }),
});
```

After:

```ts
// app/api/strait/route.ts
import { serve } from "@strait/ts";
import { summarize } from "../../../src/jobs";

export const POST = serve({ jobs: [summarize] });
```

- `serve()` reads `STRAIT_SIGNING_SECRET` itself and refuses to start without it, except with
  `NODE_ENV=development`. Pass `secret` to give it another way.
- It returns a plain `(request: Request) => Promise<Response>`. Next.js App Router, Bun, Deno, Hono, Netlify and
  Vercel Edge take it as it is, so `@strait/ts/serve/vercel`, `/netlify`, `/hono` and `/bun` are removed.
- `@strait/ts/serve/cloudflare`, `/lambda`, `/express`, `/fastify` and `/sveltekit` stay. `/next-pages` is new, for
  the Next.js Pages Router.
- Strait now routes to a job with `?strait_job=<slug>` on the endpoint URL. One endpoint serves every job and
  workflow you pass.
- The signature is now over `timestamp.run_id.body` in `X-Strait-Signature: v1=<hex>`. `signatureHeader` and
  `timestampHeader` options are gone.
- The `jobIds` option is gone: Strait sends the slug.
- Forward every `X-*` and `Strait-*` header unchanged. Without `X-Run-Token`, calls that need the run API answer
  `strait.missing_run_token`.

### Checking a webhook yourself

`@strait/ts/node` no longer has `verifyWebhookSignature`, `computeWebhookSignature`, `parseStraitSignatureHeader` or
`verifyNotificationWebhook`. Use `verifyRequest`, which runs on every runtime:

```ts
import { SignatureRefusal, verifyRequest } from "@strait/ts/serve";

export async function POST(request: Request) {
  try {
    await verifyRequest(request.clone(), process.env.STRAIT_SIGNING_SECRET ?? "");
  } catch (error) {
    if (error instanceof SignatureRefusal) return new Response(error.code, { status: 401 });
    throw error;
  }
  return Response.json(await request.json());
}
```

During a secret rotation, pass both secrets as a list.

## Workers

Before:

```ts fragment
import { createWorker } from "@strait/ts/worker";
import { createConnectWorkerTransport } from "@strait/ts/worker/transport";

const worker = createWorker({
  workerId: "wkr_1",
  name: "billing",
  queues: ["billing"],
  slotsTotal: 4,
  jobs: [charge],
  transportFactory: () => createConnectWorkerTransport({ baseUrl: "http://localhost:50051", apiKey: "..." }),
  clientFactory: (jwt) => createClient({ apiKey: jwt }),
});
```

After:

```ts
import { createWorker } from "@strait/ts/worker";
import { chargeOrder } from "./jobs";

// Reads STRAIT_API_KEY (scope workers:connect) and STRAIT_WORKER_ADDR.
export const worker = createWorker({ queues: ["billing"], slots: 4, jobs: [chargeOrder] });
```

- `slotsTotal` is `slots`.
- `transportFactory`, `clientFactory` and `@strait/ts/worker/transport` are gone. The worker opens its own stream and
  its own run API client.
- `workerId` and `name` are optional; Strait gives the worker an id.
- The worker reconnects on its own. It stops with a `WorkerError` only for what reconnecting cannot fix: a bad or
  ended key, a protocol version or worker id the gateway refuses, a quota, a broken option, or reconnects used up.
  `error.code` says which, such as `auth_failed` or `upgrade_required`.
- `taskSigningSecret` is `signingSecret`. `backoff` is `reconnect`.
- `onPermanentFailure`, `onReconnect`, `onTaskResult`, `onError` and `logger` are gone. Use the `WorkerError` from
  `start()`, `onNotice`, and the OpenTelemetry spans from `@strait/ts/otel`.
- A worker can run workflows too: pass them in `workflows`.

## The client

Before:

```ts fragment
const client = createClient({ apiKey: process.env.STRAIT_API_KEY! });
const { runId } = await summarize.trigger(client, { text: "..." });
for await (const event of client.subscribeToRun(runId)) console.log(event.type);
```

After:

```ts fragment
import { createClient, JobId } from "@strait/ts";

const client = createClient({ baseUrl: process.env.STRAIT_API_URL ?? "", apiKey: process.env.STRAIT_API_KEY ?? "" });

const triggered = await client.jobs.trigger({
  path: { job_id: JobId("job_01HX8BQNP4") },
  body: { payload: { text: "a long article" } },
});
if (triggered.id !== undefined) {
  for await (const message of client.subscribe(triggered.id)) console.log(message.type);
}
```

- Every REST operation is `client.<domain>.<method>({ path, query, body })`, made from the v2 OpenAPI file. Jobs no
  longer have `trigger` or `triggerAndWait` methods; use `client.jobs.trigger` and `client.triggerAndWait`.
- A trigger body is `{ payload }`, not the payload itself. The route is `POST /v2/jobs/{job_id}/trigger`.
- A debounced or batched trigger starts no run yet, so `id` can be missing.
- Ids have prefixes (`job_`, `run_`, `wf_`, ...) and brand types: build them with `JobId(...)`, `RunId(...)` and the
  other constructors.
- Lists return `{ data, has_more, next_cursor }`. `client.paginate` walks them.
- Errors are one class, `StraitError`, with `code`, `message`, `field`, `requestId` and `status`. The many error
  classes of earlier versions are gone.
- `subscribeToRun` is `subscribe`.
- `STRAIT_BASE_URL` still works, but `STRAIT_API_URL` is the name to use.
- `@strait/ts/admin` is gone: its operations are on the client.

## Workflows and pipelines

Before 0.7, `defineWorkflow` took a list of steps that ran jobs in order: a DAG. That is now `definePipeline`, on
`/v2/pipelines`:

```ts
import { definePipeline } from "@strait/ts";
import { chargeOrder, reserveStock, shipOrder } from "./jobs";

export const fulfilOrder = definePipeline({
  slug: "fulfil-order",
  steps: {
    reserve: { job: reserveStock },
    charge: { job: chargeOrder, dependsOn: ["reserve"] },
    ship: { job: shipOrder, dependsOn: ["charge"] },
  },
});
```

`defineWorkflow` is new: a durable function made of steps, which sleeps, waits for events and calls other runs. See
`docs/workflows.md` and the "A workflow" section of `AGENTS.md`.

## Removed or no longer needed

| Before 0.7 | 0.7 |
|---|---|
| `defineAgent`, `createStraitTools` | Removed. `@strait/ts/ai` keeps cost tracking for the Vercel AI SDK. |
| `@strait/ts/fsm` | Removed. Use a workflow. |
| `@strait/ts/admin` | Removed. Its operations are on the client. |
| `@strait/ts/worker/transport` | Removed. The worker opens its own stream. |
| `@strait/ts/serve/vercel`, `/netlify`, `/hono`, `/bun` | Removed. `serve()` is already a fetch handler. |
| `zodSchema`, `effectSchema`, `standardSchema`, `customSchema` wrappers | No longer needed. Pass the schema itself. |
| `strait.json` | Removed. Use code and environment variables. |
| `projectId`, `executionMode` | Removed. |

## Testing

`@strait/ts/testing` now runs jobs and workflows on the same engine as production, offline:

```ts
import { expect, test } from "bun:test";
import { testJob } from "@strait/ts/testing";
import { summarize } from "../src/jobs";

test("summarize", async () => {
  expect(await testJob(summarize, { text: "hello" })).toMatchObject({ status: "completed" });
});
```

The v1 test client and run context fakes are gone. For workflows use `testWorkflow`; see `docs/testing.md`.
