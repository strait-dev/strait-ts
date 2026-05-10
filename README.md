# @strait/ts

The TypeScript SDK for [Strait](https://strait.dev). Define jobs and workflows, trigger them from your code, and stream results back. The same surface is available across all five Strait SDKs.

## Install

```bash
npm install @strait/ts
```

Or with Bun:

```bash
bun add @strait/ts
```

## Quick Start

```ts
import { createClient } from "@strait/ts";

const client = createClient({
  baseUrl: "https://api.strait.dev",
  auth: { type: "bearer", token: "sk_live_..." },
});

// List jobs
const jobs = await client.jobs.list({});

// Trigger a job
const run = await client.triggerJob({
  pathParams: { jobID: "job_abc" },
  body: { payload: { sku: "ABC-123" } },
});

console.log("Run ID:", run.id);
```

## Execution modes

Strait orchestrates; your code runs on your infrastructure. Pick one of two transports per job:

### `serve()` — HTTPS push

A signed webhook arrives at your endpoint when a run starts. Use this for serverless platforms.

```ts
// app/api/strait/route.ts (Next.js / Vercel)
import { toVercelHandler } from "@strait/ts/serve/vercel";
import { createServeHandler } from "@strait/ts/serve";
import { syncInventory } from "@/jobs/sync-inventory";

const handler = createServeHandler({
  signingSecret: process.env.STRAIT_SIGNING_SECRET!,
  jobs: [syncInventory],
  // Optional: build a per-run scoped client when run_token_jwt is in the body.
  clientFactory: (jwt) => createClient({
    baseUrl: "https://api.strait.dev",
    auth: { type: "runToken", token: jwt },
  }),
});

export const POST = toVercelHandler(handler);
```

Adapters are available at `@strait/ts/serve/{vercel,cloudflare,lambda,netlify,express}`. The HMAC scheme signs `${timestamp}.${body}` and rejects requests with a clock skew over five minutes.

### `worker()` — long-lived gRPC stream

A persistent process holds a bidirectional stream against `WorkerService.StreamTasks`, claiming work and reporting back. Use this for Kubernetes, ECS, or anywhere you keep a process alive.

```ts
import { createWorker } from "@strait/ts/worker";
import { createClient } from "@strait/ts";
import { syncInventory } from "./jobs/sync-inventory";

const worker = createWorker({
  workerId: "wkr-1",
  name: "billing-worker",
  queues: ["default"],
  slotsTotal: 8,
  jobs: [syncInventory],
  transportFactory: () => myConnectTransport(),
  clientFactory: (jwt) => createClient({
    baseUrl: "https://api.strait.dev",
    auth: { type: "runToken", token: jwt },
  }),
});

await worker.start();
process.on("SIGTERM", async () => {
  await worker.drain();
  await worker.stop();
});
```

`createWorker` handles registration, heartbeats, exponential-backoff reconnect, and graceful drain. Each task assignment carries a `run_token_jwt` that scopes `RunContext` (`ctx.checkpoint`, `ctx.heartbeat`, `ctx.memory`, etc) for the run.

`transportFactory` returns any object satisfying the `WorkerTransport` shape (`send` / `receive` / `close`); the SDK ships hand-typed wire types so you can plug in `@connectrpc/connect` or `@grpc/grpc-js` without pulling a codegen dependency through `@strait/ts`. A vendored `worker.proto` is available under `proto/` if you want native protobuf-es classes.

### Selecting the mode

`defineJob` accepts an optional `executionMode: "http" | "worker"`. If omitted, it is derived from `endpointUrl`: present → `http`, absent → `worker`.

```ts
defineJob({ slug: "ping", endpointUrl: "https://...", run });   // http
defineJob({ slug: "scan", run });                               // worker
defineJob({ slug: "scan", executionMode: "worker", run });      // explicit
```

Runnable demos for each mode live under `examples/`.

## Configuration

### From `strait.json` (recommended)

Create a `strait.json` at your project root:

```json
{
  "$schema": "https://strait.dev/schema.json",
  "project": {
    "id": "proj_abc123",
    "name": "My Project"
  },
  "sdk": {
    "base_url": "https://api.strait.dev",
    "auth_type": "apiKey",
    "timeout_ms": 30000
  }
}
```

Then load the client from it:

```ts
import { createClientFromConfigFile } from "@strait/ts/node";

// Reads strait.json from working directory + STRAIT_API_KEY from env
const client = await createClientFromConfigFile();

// Or specify a custom directory
const client = await createClientFromConfigFile({ cwd: "/path/to/project" });

// Or an explicit file path
const client = await createClientFromConfigFile({ configPath: "/path/to/custom-config.json" });
```

Only the `sdk` section is read from the file. Auth tokens are **never** loaded from disk — they come from the `STRAIT_API_KEY` environment variable.

### From environment variables

```ts
import { createClientFromEnv } from "@strait/ts/node";

// Reads STRAIT_BASE_URL, STRAIT_API_KEY, STRAIT_AUTH_TYPE, STRAIT_TIMEOUT_MS
const client = createClientFromEnv();
```

### Inline

```ts
import { createClient } from "@strait/ts";

const client = createClient({
  baseUrl: "https://api.strait.dev",
  auth: { type: "bearer", token: "sk_live_..." },
  timeoutMs: 5000,
  defaultHeaders: { "X-Custom": "value" },
});
```

### Override precedence

Environment variables always win over `strait.json`:

| `strait.json` field | Env var | Wins |
|---|---|---|
| `sdk.base_url` | `STRAIT_BASE_URL` | env var |
| `sdk.auth_type` | `STRAIT_AUTH_TYPE` | env var |
| `sdk.timeout_ms` | `STRAIT_TIMEOUT_MS` | env var |
| *(not in file)* | `STRAIT_API_KEY` | env var (only source) |

## Authoring DSL

```ts
import { defineJob, zodSchema } from "@strait/ts";
import { z } from "zod";

const job = defineJob({
  name: "Sync Inventory",
  slug: "sync-inventory",
  endpointUrl: "https://worker.dev/jobs/sync",
  projectId: "proj_1",
  schema: z.object({ sku: z.string() }),
  maxConcurrency: 5,
  maxAttempts: 3,
  retryStrategy: "exponential",
  timeoutSecs: 300,
  run: async (payload, ctx) => {
    ctx.logger.info("Starting sync", { sku: payload.sku });
    const result = await syncInventory(payload.sku);
    await ctx.reportProgress(100, "Done");
    return result;
  },
  onSuccess: async ({ payload, output, ctx }) => {
    ctx.logger.info("Sync complete", { sku: payload.sku });
  },
  onFailure: async ({ payload, error, ctx }) => {
    ctx.logger.error("Sync failed", { sku: payload.sku });
  },
});

// Register and trigger
await job.register(client, { projectId: "proj_1" });
await job.trigger(client, { payload: { sku: "ABC-123" } });

// Trigger and wait for completion
const run = await job.triggerAndWait(client, { payload: { sku: "ABC-123" } });

// Batch trigger
await job.batchTrigger(client, {
  items: [
    { payload: { sku: "ABC-123" } },
    { payload: { sku: "DEF-456" }, priority: 10 },
  ],
});
```

### Schema adapters

Pass any Standard Schema v1 object directly — Zod 3.24+, Valibot 1.0+, ArkType 2.0+ are auto-detected — or wrap a schema with an explicit adapter:

```ts
import { zodSchema, effectSchema, standardSchema, customSchema } from "@strait/ts";

// Zod (auto-detected or explicit)
defineJob({ schema: z.object({ sku: z.string() }), ... });
defineJob({ schema: zodSchema(myZodSchema), ... });

// Effect Schema
defineJob({ schema: effectSchema(Schema.Struct({ sku: Schema.String })), ... });

// Any Standard Schema v1
defineJob({ schema: standardSchema(myValibotSchema), ... });

// Custom validation function
defineJob({ schema: customSchema((input) => validate(input)), ... });
```

## Workflow DAG

```ts
import { defineWorkflow, step } from "@strait/ts";

const pipeline = defineWorkflow({
  name: "Order Pipeline",
  slug: "order-pipeline",
  projectId: "proj_1",
  schema: z.object({ orderId: z.string() }),
  maxConcurrentRuns: 10,
  maxParallelSteps: 3,
  steps: [
    step.job("validate", "job_validate"),
    step.job("charge", "job_charge", {
      dependsOn: ["validate"],
      onFailure: "fail_workflow",
      retryMaxAttempts: 3,
    }),
    step.approval("review", {
      dependsOn: ["charge"],
      approvalTimeoutSecs: 3600,
    }),
    step.waitForEvent("confirm", "shipping.confirmed", {
      dependsOn: ["review"],
      eventTimeoutSecs: 86400,
    }),
    step.sleep("cooldown", 60, { dependsOn: ["confirm"] }),
    step.subWorkflow("notify", "wf_notifications", { dependsOn: ["cooldown"] }),
  ],
});

// Register and trigger
await pipeline.register(client);
await pipeline.trigger(client, { payload: { orderId: "ord_123" } });
```

### AI step builder

`step.ai()` adds an AI step with defaults tuned for longer-running model work: 600s timeout, 5 retries with exponential backoff, and the `large` resource class.

```ts
const steps = [
  step.job("extract", "job_extract"),
  step.ai("summarize", "job_summarize", { dependsOn: ["extract"] }),
];
```

### DAG definitions

`defineDag()` is `defineWorkflow()` with the definition branded as `dag` — useful when you want the kind to read clearly in your codebase:

```ts
import { defineDag, step } from "@strait/ts";

const dag = defineDag({
  name: "ETL Pipeline",
  slug: "etl-pipeline",
  projectId: "proj_1",
  schema: z.object({ source: z.string() }),
  steps: [
    step.job("extract", "job_extract"),
    step.job("transform", "job_transform", { dependsOn: ["extract"] }),
    step.job("load", "job_load", { dependsOn: ["transform"] }),
  ],
});
```

## Durable AI Agents

`defineAgent()` builds an agent that tracks cost, counts iterations, and survives process restarts. Use it when a single LLM call isn't enough and you need a loop you can budget.

```ts
import { defineAgent } from "@strait/ts";

const agent = defineAgent({
  name: "Research Agent",
  slug: "research-agent",
  endpointUrl: "https://worker.dev/agents/research",
  projectId: "proj_1",
  schema: z.object({ topic: z.string() }),
  maxCostMicrousd: 5_000_000,
  run: async (payload, ctx) => {
    while (!ctx.isBudgetExceeded()) {
      const result = await doResearch(payload.topic);
      await ctx.checkpoint({ lastResult: result });
      await ctx.reportUsage?.({
        provider: "openai",
        model: "gpt-4o",
        costMicrousd: result.cost,
      });
    }
    return { summary: "done" };
  },
});
```

`AgentRunContext` exposes:

| Property / Method | Description |
|---|---|
| `ctx.iteration` | Current iteration index (auto-incremented on checkpoint) |
| `ctx.accumulatedCostMicrousd()` | Total cost so far in micro-USD |
| `ctx.isBudgetExceeded()` | Whether the cost budget has been exceeded |

Defaults: `strait.kind=agent` tag, 600s timeout, 5 attempts, exponential backoff.

## AI SDK Integration

Wrap any [Vercel AI SDK v6](https://ai.vercel.dev) model so token usage, tool calls, and streamed output flow back to Strait without extra code.

```ts
import { createStraitAgent, createStraitProvider } from "@strait/ts/ai";
import { openai } from "@ai-sdk/openai";

// Middleware approach — wrap any model
const middleware = createStraitProvider(ctx, {
  providerName: "openai",
  reportUsage: true,
  logToolCalls: true,
  streamToStrait: true,
});

// Agent approach — full ToolLoopAgent with Strait tools
const agent = createStraitAgent(ctx, {
  model: openai("gpt-4o"),
  instructions: "You are a helpful assistant.",
  tools: myTools,
  straitTools: { checkpoint: true, spawn: true, saveOutput: true },
});
```

Built-in tools the agent can call:

| Tool | Description |
|---|---|
| `strait_checkpoint` | Save agent state for durable execution |
| `strait_spawn` | Spawn a child job run |
| `strait_save_output` | Save a structured output |
| `strait_wait_for_event` | Pause and wait for an external event |
| `strait_state_get` | Read from durable run-scoped KV state |
| `strait_state_set` | Write to durable run-scoped KV state |
| `strait_memory_get` | Read from durable job-scoped memory (persists across runs) |
| `strait_memory_set` | Write to durable job-scoped memory (persists across runs) |
| `strait_complete` | Mark the run as completed |

## Event Definitions

`defineEvent()` declares a typed event with schema validation:

```ts
import { defineEvent } from "@strait/ts";

const approvalEvent = defineEvent(
  "approval.granted",
  z.object({ approvedBy: z.string(), orderId: z.string() })
);

const parsed = await approvalEvent.parse(rawData);
```

## RunContext

Every job and agent handler receives a `RunContext`. Use it to checkpoint state, emit progress, log structured events, and reach the Strait runtime mid-run.

```ts
import { createRunContextFromClient } from "@strait/ts";

const ctx = createRunContextFromClient(client, "run_123", { attempt: 1 });
await ctx.state?.set("key", value);
```

| Method | Description |
|---|---|
| `ctx.checkpoint(state)` | Persist intermediate state for resume |
| `ctx.reportProgress(percent, message)` | Report progress (0-100) |
| `ctx.heartbeat()` | Keep the run alive |
| `ctx.reportUsage(metrics)` | Report LLM token/cost usage |
| `ctx.logToolCall(name, input, output)` | Log an external tool invocation |
| `ctx.saveOutput(key, value, schema)` | Save a named output artifact |
| `ctx.streamChunk(chunk, options)` | Stream incremental output |
| `ctx.waitForEvent(eventKey, options)` | Pause until an external event fires |
| `ctx.spawn(options)` | Spawn a child run |
| `ctx.continue(payload)` | Continue to the next iteration |
| `ctx.annotate(annotations)` | Attach key-value annotations |
| `ctx.complete(result)` | Mark the run as completed |
| `ctx.fail(error)` | Mark the run as failed |
| `ctx.state.get(key)` | Read from the run's KV store (run-scoped) |
| `ctx.state.set(key, value)` | Write to the run's KV store (run-scoped) |
| `ctx.state.delete(key)` | Delete from the run's KV store |
| `ctx.state.list()` | List all keys in the run's KV store |
| `ctx.memory.get(key)` | Read from the job's persistent memory (survives across runs) |
| `ctx.memory.set(key, value, ttlSecs?)` | Write a memory entry with optional TTL |
| `ctx.memory.delete(key)` | Delete a memory entry |
| `ctx.memory.list()` | List every memory entry for this job |
| `ctx.logger` | Structured logger (`info`, `warn`, `error`) forwarded to Strait |

`ctx.state` is **run-scoped** — cleared at the end of each run. `ctx.memory` is **job-scoped** and survives across runs of the same job.

## Test Harness

`createTestContext()` returns an in-memory `RunContext` plus a `TestRunRecord` that captures every side effect — enough to unit-test your handlers without a live API.

```ts
import { createTestContext } from "@strait/ts";

const { ctx, record } = createTestContext("test-run");
await myJobHandler(payload, ctx);

expect(record.checkpoints).toHaveLength(1);
expect(record.completed).toBe(true);
expect(record.stateStore.get("key")).toBe("expected");
```

Fields on `TestRunRecord`:

| Field | Type | Description |
|---|---|---|
| `record.checkpoints` | `Record[]` | States passed to `checkpoint()` |
| `record.logs` | `{ level, message, data }[]` | Log entries |
| `record.usageReports` | `{ provider, model, ... }[]` | Usage reports |
| `record.toolCalls` | `{ toolName, input, output, ... }[]` | Tool call logs |
| `record.outputs` | `{ key, value }[]` | Saved outputs |
| `record.progressUpdates` | `{ percent, message }[]` | Progress updates |
| `record.stateStore` | `Map<string, unknown>` | Final run-scoped KV state |
| `record.memoryStore` | `Map<string, { value, ttlSecs? }>` | Final job-scoped memory entries |
| `record.streamChunks` | `{ chunk, streamId, done }[]` | Streamed chunks |
| `record.heartbeats` | `number` | Heartbeat count |
| `record.spawns` | `{ jobSlug, projectId, payload }[]` | Spawned child runs |
| `record.events` | `{ eventKey, timeoutSecs, ... }[]` | Events waited on |
| `record.annotations` | `Record<string, string>[]` | Annotations |
| `record.continuations` | `{ payload }[]` | Continuations |
| `record.completed` | `boolean` | Whether `complete()` was called |
| `record.failed` | `boolean` | Whether `fail()` was called |
| `record.failError` | `string \| undefined` | Error message from `fail()` |
| `record.result` | `Record \| undefined` | Result passed to `complete()` |

## Serve Handler

`createServeHandler()` is the HTTP entry point for jobs you host yourself. It verifies the request signature, routes the incoming `job_slug` to one of your registered jobs, and invokes its `run()` with a wired `RunContext`. The handler shape is framework-agnostic — wrap it for Hono, Express, Next.js, or anything that speaks HTTP.

```ts
import { createClientFromEnv, createServeHandler } from "@strait/ts";

const client = createClientFromEnv();

const handler = createServeHandler({
  jobs: [syncJob, summarizeJob],
  signingSecret: process.env.STRAIT_SIGNING_SECRET,
  client,
  onError: (err) => console.error("serve error", err),
});

// Adapt to your framework, e.g. Hono:
app.post("/api/strait", async (c) => {
  const res = await handler({
    method: c.req.method,
    url: c.req.url,
    headers: Object.fromEntries(c.req.raw.headers),
    body: await c.req.text(),
  });
  return c.body(res.body, res.status, res.headers);
});
```

| Option | Type | Description |
|---|---|---|
| `jobs` | `ServeJob[]` | Job definitions the handler can dispatch to |
| `signingSecret` | `string \| undefined` | HMAC secret used to verify the signature header |
| `signatureHeader` | `string \| undefined` | Header name carrying the signature (default `x-strait-signature`) |
| `client` | `StraitClient \| undefined` | When supplied, jobs get a wired `RunContext` so logs, checkpoints, state, memory, etc. reach the API. When omitted, those calls become no-ops |
| `onError` | `(err) => void` | Invoked for any unhandled error during dispatch |

Pass a `client` whenever you want logs, checkpoints, progress, and usage to land in Strait. Skip it for thin payload-only deployments — the runtime calls just do nothing in that mode.

## Composition Helpers

```ts
import {
  withRetry,
  waitForRun,
  paginate,
  collectAll,
  triggerAndWait,
  withIdempotency,
} from "@strait/ts";

// Retry with exponential backoff
const result = await withRetry(() => client.triggerJob({ ... }), {
  attempts: 5,
  delayMs: 250,
  factor: 2,
  jitter: "full",
});

// Wait for a run to complete
const run = await waitForRun(
  (input) => client.getRun(input),
  "run_123",
  { timeoutMs: 60_000 },
);

// Paginate through results
for await (const job of paginate((q) => client.listJobs({ query: q }))) {
  console.log(job.id);
}

// Or collect all into an array
const allJobs = await collectAll(paginate((q) => client.listJobs({ query: q })));

// Trigger and wait combined
const finalRun = await triggerAndWait(
  (input) => client.triggerJob({ pathParams: { jobID: "job_1" }, body: input }),
  (input) => client.getRun(input),
  { payload: { sku: "ABC-123" } },
);

// Idempotency header
await client.triggerJob(withIdempotency(
  { pathParams: { jobID: "job_1" }, body: { payload: { sku: "ABC-123" } } },
  "unique-key-123",
));
```

### Cost budget

`createCostTracker()` accumulates cost across retries and iterations. `withCostBudget()` aborts the operation as soon as the limit is hit.

```ts
import { createCostTracker, withCostBudget } from "@strait/ts";

const tracker = createCostTracker({
  maxCostMicrousd: 5_000_000,
  warningThreshold: 0.8,
  onWarning: (current, max) => console.warn(`Cost warning: ${current}/${max}`),
});

const result = await withCostBudget(async (t) => {
  t.add(200_000);
  return await callExpensiveModel();
}, { maxCostMicrousd: 5_000_000 });
```

### Checkpoint resume

`withCheckpointResume()` lets a function pick up where it left off after a crash or restart.

```ts
import { withCheckpointResume } from "@strait/ts";

const result = await withCheckpointResume(
  ctx,
  lastCheckpoint,
  async (state, update) => {
    for (let i = state.nextIndex; i < 100; i++) {
      await doStep(i);
      update({ nextIndex: i + 1 });
    }
    return "done";
  },
  { initialState: { nextIndex: 0 }, checkpointInterval: 5 },
);
```

### Deployment lifecycle

One-call helpers that chain create → finalize (→ promote) so a deploy is a single async call:

```ts
import {
  createAndFinalizeDeployment,
  createFinalizePromoteDeployment,
} from "@strait/ts";

// Create + finalize
const { created, finalized } = await createAndFinalizeDeployment(client, {
  create: {
    body: {
      project_id: "proj_1",
      environment: "staging",
      runtime: "node",
      artifact_uri: "s3://bucket/build.tar.gz",
    },
  },
});

// Create + finalize + promote (full deploy)
const { promoted } = await createFinalizePromoteDeployment(client, {
  create: {
    body: {
      project_id: "proj_1",
      environment: "production",
      runtime: "node",
      artifact_uri: "s3://bucket/build.tar.gz",
    },
  },
});
```

## FSM State Machines

```ts
import { canTransitionRun, isTerminalRunStatus } from "@strait/ts/fsm";

canTransitionRun("executing", "COMPLETE"); // true
isTerminalRunStatus("completed");           // true
```

Or drive the underlying XState machines yourself:

```ts
import { createActor } from "xstate";
import { runMachine, workflowRunMachine, stepRunMachine } from "@strait/ts/fsm";

const actor = createActor(runMachine);
actor.start();
actor.send({ type: "ENQUEUE" });
actor.send({ type: "DEQUEUE" });
actor.send({ type: "EXECUTE" });
actor.getSnapshot().value; // "executing"
```

## Middleware

Hook into every request, response, and error — useful for logging, metrics, request rewriting, or response transformation:

```ts
const client = createClient(
  {
    baseUrl: "https://api.strait.dev",
    auth: { type: "bearer", token: "sk_live_..." },
  },
  {
    middleware: [
      {
        onRequest: ({ method, url }) => console.log(`-> ${method} ${url}`),
        onResponse: ({ status, durationMs }) => console.log(`<- ${status} (${durationMs}ms)`),
        onError: ({ error }) => console.error("Error:", error),
      },
    ],
  }
);
```

## Custom Fetch

Pass your own `fetch` to mock HTTP, route through a proxy, or instrument requests at the network layer:

```ts
const client = createClient(
  {
    baseUrl: "https://api.strait.dev",
    auth: { type: "bearer", token: "sk_live_..." },
  },
  { fetch: myCustomFetch }
);
```

## Error Handling

Every error extends `Schema.TaggedError`, so you can match on `_tag` for typed handling:

```ts
import { createClient } from "@strait/ts";

try {
  await client.getRun({ pathParams: { runID: "nonexistent" } });
} catch (error) {
  switch (error._tag) {
    case "NotFoundError":
      console.log("Not found:", error.message);
      break;
    case "UnauthorizedError":
      console.log("Auth error:", error.message);
      break;
    case "RateLimitedError":
      console.log("Rate limited:", error.message);
      break;
    default:
      console.log("Error:", error);
  }
}
```

Or use the `Result` variants if you'd rather not throw:

```ts
const result = await client.triggerJobResult({
  pathParams: { jobID: "job_1" },
  body: { payload: { sku: "ABC-123" } },
});

if (result.ok) {
  console.log("Run:", result.output.id);
} else {
  console.log("Error:", result.error);
}
```

| Error type | HTTP status | Description |
|---|---|---|
| `TransportError` | — | Network or fetch failure |
| `DecodeError` | — | JSON decode or schema validation failure |
| `ValidationError` | — | Config or input failed validation |
| `UnauthorizedError` | 401, 403 | Authentication or authorization failed |
| `NotFoundError` | 404 | Resource not found |
| `ConflictError` | 409 | Duplicate or other conflict |
| `RateLimitedError` | 429 | Rate limit hit (carries `retryAfterMs`) |
| `ApiError` | other | Any other non-success HTTP response |
| `TimeoutError` | — | Polling helper hit its timeout |
| `DagValidationError` | — | Workflow DAG is invalid (cycle, missing ref) |
| `CostBudgetExceededError` | — | Cost tracker exceeded its limit |

## Exports

| Import path | Description |
|---|---|
| `@strait/ts` | Client, config, errors, authoring DSL, composition helpers, schema adapters |
| `@strait/ts/node` | Node.js config file discovery, env loading, `createClientFromConfigFile`, `createClientFromEnv` |
| `@strait/ts/fsm` | XState run, workflow, step state machines |
| `@strait/ts/ai` | AI SDK v6 provider middleware, agent, tools |
| `@strait/ts/testing` | Recording / replay fetch wrappers for deterministic integration tests |
| `@strait/ts/otel` | OpenTelemetry tracer/exporter wiring helpers |

## Development

```bash
bun install
bun test                          # 390+ tests for the SDK
cd packages/react && bun test     # 40+ tests for @strait/react
bun run typecheck
bun run lint
bun run build
```
