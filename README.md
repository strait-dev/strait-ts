<!-- HERO BANNER (to be added) -->

# @strait/ts

[![CI](https://github.com/strait-dev/strait-ts/actions/workflows/ci.yml/badge.svg)](https://github.com/strait-dev/strait-ts/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@strait/ts.svg)](https://www.npmjs.com/package/@strait/ts)
[![Node](https://img.shields.io/node/v/@strait/ts.svg)](https://www.npmjs.com/package/@strait/ts)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Types](https://img.shields.io/badge/types-built--in-blue.svg)](https://www.typescriptlang.org)

> Type-safe SDK for the [Strait](https://strait.dev) job orchestration
> platform. Define jobs, workflows, DAGs, and AI agents in TypeScript;
> run them via HTTPS push or a long-lived gRPC worker.

[Website](https://strait.dev) · [Docs](https://docs.strait.dev) · [API reference](https://docs.strait.dev/api) · [npm](https://www.npmjs.com/package/@strait/ts) · [Platform](https://github.com/strait-dev/strait)

---

## Get Started

### 1. Install

```bash
bun add @strait/ts          # Bun
pnpm add @strait/ts         # pnpm
npm install @strait/ts      # npm
```

Or scaffold a fresh project from a template:

```bash
bunx create-strait@latest
```

### 2. Pick an execution mode

<details>
<summary><strong>Serve mode</strong> — HTTPS push (Vercel, Cloudflare, Lambda, Bun, …)</summary>

```ts
// app/api/strait/route.ts
import { serve } from "@strait/ts/serve";
import { summarize } from "./jobs";

// A Web (Request) => Promise<Response> handler: mount it as is on Next.js,
// Bun, Deno, Hono, Netlify or Vercel Edge. It reads STRAIT_SIGNING_SECRET.
export const POST = serve({ jobs: [summarize] });
```

The handler verifies the `X-Strait-Signature` HMAC over the exact body bytes
(300 seconds either way), routes by `?strait_job=<slug>` or `X-Job-Id`, and
calls `run(input, ctx)`. Cloudflare, Lambda, Express, Fastify, SvelteKit and
the Next.js Pages Router have small adapters. See [`docs/serve.md`](./docs/serve.md).

</details>

<details>
<summary><strong>Worker mode</strong> — long-lived gRPC bidi-stream</summary>

```ts
import { createClient, defineJob, zodSchema } from "@strait/ts";
import { createWorker } from "@strait/ts/worker";
import { createConnectWorkerTransport } from "@strait/ts/worker/transport";

const charge = defineJob({
  name: "Charge",
  slug: "charge",
  projectId: "proj_123",
  executionMode: "worker",
  schema: zodSchema({
    parse: (input) => input as { customerId: string; amountCents: number },
    toJSON: () => ({ type: "object" }),
  }),
  run: async (payload, ctx) => {
    await ctx.heartbeat();
    return { chargeId: "ch_…" };
  },
});

const worker = createWorker({
  workerId: "wkr_1",
  name: "billing",
  queues: ["billing"],
  slotsTotal: 4,
  jobs: [charge],
  transportFactory: () =>
    createConnectWorkerTransport({
      baseUrl: "https://api.strait.dev",
      apiKey: process.env.STRAIT_API_KEY!,
    }),
  clientFactory: (jwt) => createClient({ apiKey: jwt }),
});

await worker.start();
process.on("SIGTERM", async () => {
  await worker.drain();
  await worker.stop();
});
```

The worker registers itself, sends heartbeats, dispatches assignments
through a per-run JWT-scoped client, and reconnects with backoff on
disconnect. See [`docs/worker.md`](./docs/worker.md).

</details>

### 3. Trigger a run

```bash
curl -X POST https://api.strait.dev/v1/jobs/summarize/trigger \
  -H "Authorization: Bearer $STRAIT_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"text":"long article text"}'
```

Or programmatically:

```ts
import { createClient } from "@strait/ts";

const client = createClient({ apiKey: process.env.STRAIT_API_KEY! });
const { runId } = await summarize.trigger(client, { text: "…" });
const result   = await summarize.triggerAndWait(client, { text: "…" });
```

Stream a run's events in real time (SSE-first, with automatic polling
backfill on reconnect and a final drain at terminal status):

```ts
for await (const event of client.subscribeToRun(runId)) {
  console.log(`[${event.type}] ${event.message ?? ""}`);
}
```

---

## Configuration

| Option | Env / source | Default | Description |
| -- | -- | -- | -- |
| `apiKey` | `STRAIT_API_KEY` | — | Required. Bearer token for the Strait control plane. |
| `baseUrl` | `STRAIT_BASE_URL` | `https://api.strait.dev` | Override for self-hosted or staging. |
| `authType` | `STRAIT_AUTH_TYPE` | `bearer` | `bearer` \| `apiKey`. |
| `timeoutMs` | `STRAIT_TIMEOUT_MS` | `30000` | Request timeout. |
| `fetch` | inline | `globalThis.fetch` | Custom `FetchLike` for tests, mocks, proxies. |
| `tracePropagation` | inline | `true` | Inject W3C trace headers on outbound requests when `@opentelemetry/api` + an active span are present. Set `false` to disable. |

Config sources, in precedence order:

1. Inline `createClient({ apiKey, baseUrl, ... })` arguments.
2. Environment variables (read by `createClientFromEnv()`).
3. `strait.json` in the cwd or any parent (read by
   `createClientFromConfigFile()` from `@strait/ts/node`).

---

## Authoring DSL

| API | Where | Description |
| -- | -- | -- |
| `defineJob` | `@strait/ts` | Single-handler unit of work with schema + lifecycle hooks. |
| `defineEvent` | `@strait/ts` | Typed external event (`waitForEvent`). |

Schema adapters bridge any validator (Zod, Effect Schema, Valibot,
ArkType, custom) to the SDK's internal `SchemaAdapter` interface.
Standard Schema v1 objects are auto-detected. See
[`docs/schema-adapters.md`](./docs/schema-adapters.md).

---

## REST domains

`createClient` exposes 273+ generated operations across 31 domains.

| Domain | What it does |
| -- | -- |
| `jobs` | Create / update / delete / trigger jobs and their versions. |
| `runs` | Read run state, stream events, attach annotations / logs / outputs. |
| `workflows`, `workflowRuns`, `stepRuns` | Workflow DAG runtime. |
| `agents`, `agentRuns` | AI agent runtime. |
| `dags` | DAG-tagged workflow management. |
| `projects`, `environments`, `deployments` | Project layout + deployment lifecycle. |
| `events`, `eventSources` | External event ingestion. |
| `state`, `memory` | Run-scoped state and durable memory. |
| `apiKeys`, `webhooks`, `auditLogs`, `usage` | Org / billing / audit. |

The full list lives in the generated `src/domains/index.ts`. Every
domain has both Promise (`client.jobs.create(...)`) and Result
(`client.jobs.createResult(...)`) variants.

---

## Sub-paths

| Import | When to use |
| -- | -- |
| `@strait/ts` | Root: `createClient`, `defineJob`, schema adapters, branded ID types. |
| `@strait/ts/node` | Config file discovery, `createClientFromEnv`, webhook verification (`verifyWebhookSignatureWithTimestamp`, `verifyNotificationWebhook`), `createRecordingFetch`, `createReplayFetch`. |
| `@strait/ts/admin` | Opt-in operator surface: `createAdminClient` (dead-letter queue). |
| `@strait/ts/ai` | AI SDK middleware (`withStrait`, `createStraitProvider`). |
| `@strait/ts/otel` | OpenTelemetry trace exporter helpers. |
| `@strait/ts/serve` | `serve()`, a Web handler for job calls, and `verifyRequest`. |
| `@strait/ts/serve/{cloudflare,lambda,express,next-pages,fastify,sveltekit}` | Adapters for hosts without Web `Request`. |
| `@strait/ts/worker` | `createWorker` + dispatch + reconnect. |
| `@strait/ts/worker/transport` | `createConnectWorkerTransport`. |

---

## Architecture

```
+-------------------------------------------------------+
|  createClient() / createPromiseClient()               |
|  Returns: StraitClient (BaseClient + HighLevelAPI)    |
+-------------------------------------------------------+
        |                              |
        v                              v
+---------------------+      +-------------------------+
| .operations         |      | .createJob()            |
| .operationsPromise  |      | .jobs.create()          |
| .domains            |      | .createJobResult()      |
+---------------------+      +-------------------------+
        |                              |
        v                              v
+-------------------------------------------------------+
|  HTTP client (Effect.gen + Effect.withSpan)           |
|  Schema encode -> auth -> fetch -> error map -> decode|
+-------------------------------------------------------+
        |
        v
  Runtime + Config (StraitRuntimeTag, FetchLike)
        |
        v
  fetch()  (global, custom, or mock)
```

Tech stack: TypeScript 7 (strict) · Effect 4 · `@bufbuild/protobuf` +
`@connectrpc/connect-node` (worker) · ai-sdk (AI
integration). Runtime peer deps are optional: the SDK's generated
client has zero runtime dependencies on protobuf, OpenTelemetry, or
fastify/hono adapters.

For a fuller breakdown see [`docs/architecture.md`](./docs/architecture.md).

---

## Development

```bash
bun install
bun run run-all          # format + lint + typecheck
bun test                 # SDK tests (500+)
cd packages/react && bun test
bun run build            # tsdown -> dist/ (ESM only)
bun run docs             # TypeDoc -> docs/api/
bun run bench            # worker dispatch micro-benchmark
```

Contributing: see [`CONTRIBUTING.md`](./CONTRIBUTING.md). Operating
guide: [`AGENTS.md`](./AGENTS.md).

---

## Troubleshooting

| Symptom | Likely cause | Fix |
| -- | -- | -- |
| `ERR_MODULE_NOT_FOUND` running raw Node ESM | Pre-0.4.0 `dist/` used extensionless imports. | Upgrade to `@strait/ts >= 0.4.0` (ESM only, Node 22 or newer). |
| Serve handler 401 `strait.bad_signature` | Wrong `STRAIT_SIGNING_SECRET`. | Copy the endpoint's signing secret again. |
| Serve handler 500 `strait.raw_body_missing` | A body parser ran before the adapter. | Mount the Strait route before `express.json()`, or set `bodyParser: false`. |
| Serve handler 401 `strait.stale_signature` | The clock is more than 300 seconds off. | Sync the host clock. |
| Worker reconnects in tight loop | `transportFactory` throws. | Inspect `onReconnect` events; verify `apiKey` + `baseUrl`. |
| `Schema adapter required` | Passed a plain object as `schema`. | Wrap with `zodSchema(...)`, `effectSchema(...)`, or supply a Standard Schema. |
| Generated types stale | OpenAPI changed; `_generated/` is out of date. | `bun run generate:contracts` then `bun run typecheck`. |

---

## License

MIT — see [LICENSE](./LICENSE).
