<!-- HERO BANNER (to be added) -->

# @strait/ts

[![CI](https://github.com/strait-dev/strait-ts/actions/workflows/ci.yml/badge.svg)](https://github.com/strait-dev/strait-ts/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@strait/ts.svg)](https://www.npmjs.com/package/@strait/ts)
[![Node](https://img.shields.io/node/v/@strait/ts.svg)](https://www.npmjs.com/package/@strait/ts)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Types](https://img.shields.io/badge/types-built--in-blue.svg)](https://www.typescriptlang.org)

> Type-safe SDK for the [Strait](https://strait.dev) job orchestration
> platform, version 2. Define jobs, durable workflows and pipelines in
> TypeScript; run them behind HTTPS with `serve()` or on a long-lived worker.
>
> Using it from a coding agent? Point the agent at [`AGENTS.md`](./AGENTS.md).
> 0.7.0 and later need a Strait v2 server. Moving from 0.7? Read
> [`docs/migrate-0.8.md`](./docs/migrate-0.8.md). From an earlier version? Read
> [`docs/migrate-0.7.md`](./docs/migrate-0.7.md) first.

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
<summary><strong>Serve mode</strong>: HTTPS push (Vercel, Cloudflare, Lambda, Bun, …)</summary>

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
<summary><strong>Worker mode</strong>: a long-lived gRPC stream</summary>

```ts
import { defineJob } from "@strait/ts";
import { createWorker } from "@strait/ts/worker";
import { z } from "zod";

const charge = defineJob(
  {
    slug: "charge",
    name: "Charge",
    input: z.object({ customerId: z.string(), amountCents: z.number() }),
  },
  async (input, ctx) => {
    await ctx.checkpoint({ customerId: input.customerId });
    return { chargeId: "ch_123" };
  }
);

// Reads STRAIT_API_KEY and STRAIT_WORKER_ADDR. The worker also needs
// bun add @bufbuild/protobuf @connectrpc/connect @connectrpc/connect-node
const worker = createWorker({ jobs: [charge], queues: ["billing"], slots: 4 });

// Drains on SIGTERM and SIGINT, then resolves.
await worker.run();
```

The worker speaks worker protocol 1.0: it registers, sends heartbeats and
credits, refreshes its token, uploads large output by reference and reconnects
with backoff. A bad key or a protocol version the gateway refuses stops it with
a typed `WorkerError`. See [`docs/worker.md`](./docs/worker.md).

</details>

### Durable workflows

```ts
import { defineEvent, defineWorkflow } from "@strait/ts";
import { z } from "zod";

export const verified = defineEvent("user.{userId}.verified", z.object({ at: z.string() }));

export const onboard = defineWorkflow({ slug: "onboard" }, async (input: { userId: string }, step) => {
  const account = await step.run("create-account", () => ({ id: `acc_${input.userId}` }));
  await step.sleep("wait-a-day", "1d");
  const answer = await step.waitForEvent("verified", verified({ userId: input.userId }), { timeout: "3d" });
  return { account: account.id, verified: answer !== null };
});
```

Serve it with `serve({ workflows: [onboard] })` or a worker, and test it offline with `testWorkflow` from
`@strait/ts/testing`. Code outside a step runs again on every call, so side effects go inside `step.run`. See
[`docs/workflows.md`](./docs/workflows.md) and [`docs/testing.md`](./docs/testing.md). Before a deploy, `checkDeploy` says
which open runs the new code would break: [`docs/check-deploy.md`](./docs/check-deploy.md).

### 3. Trigger a run

```bash
curl -X POST https://api.strait.dev/v2/jobs/$JOB_ID/trigger \
  -H "Authorization: Bearer $STRAIT_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"payload":{"text":"long article text"}}'
```

Or from code, with the job itself:

```ts
import { createClient } from "@strait/ts";
import { summarize } from "./jobs";

const strait = createClient(); // reads STRAIT_API_KEY and STRAIT_API_URL
const run = await strait.trigger(summarize, { text: "long article text" });
const { summary } = await run.output();
```

The input and the output have the types of the job. `strait.trigger` takes a workflow too, `strait.sendEvent` sends an event,
and `createClient<App>().app.jobs.summarize.trigger(...)` needs only the type of your app. See
[`docs/client.md`](./docs/client.md).

Every operation of the REST API is a method as well, such as `strait.runs.list()`. A call to an operation that takes an
`Idempotency-Key` gets one when you give none, and keeps it on every retry, so a retry never runs a job twice. Follow a
run until it ends:

```ts fragment
for await (const message of run.messages()) {
  console.log(message.status, message.output);
}
```

`messages`, and `strait.subscribe(runId)` below it, open the stream again after a drop. The pause before it is at most 0.5 seconds, doubles up to 30 seconds,
starts again after a message, and is never shorter than the server's `Retry-After`. Strait replays no message, so the
run is read after each reopen, and its status comes as a `status_change` message when it changed. The loop throws after
10 tries in a row that failed (the first one with `retry: { maxRetries: 0 }`), and at once for 401, 403 or 404. Leaving
the loop closes the connection.

---

## Configuration

| Option | Variable read when the option is not given | Default | Description |
| -- | -- | -- | -- |
| `apiUrl` | `STRAIT_API_URL` (or `STRAIT_BASE_URL`) | `https://api.strait.dev` | The Strait API. In a browser there is no default: pass the address of your own server. |
| `apiKey` | `STRAIT_API_KEY` | none | Required, except in a browser, which refuses it. Sent as a bearer token and never printed. |
| `timeout` | inline | `"30s"` | How long one attempt may take, its body included: milliseconds, or a duration such as `"30s"`. |
| `retry` | inline | `{ maxRetries: 3, maxDelay: "30s" }` | Retries after the first request: `maxRetries: 3` sends at most 4 requests. 429 is always retried; 503 and network errors only for reads and calls with an idempotency key. |
| `headers` | inline | none | Extra headers on every request. |
| `fetch` | inline | `globalThis.fetch` | Custom `FetchLike` for tests, mocks, proxies. |

An option wins over its variable, and an empty variable counts as not set. A runtime without `process.env`, such as a
Cloudflare Worker without `nodejs_compat`, gets the options as arguments. `readStraitEnv()` from `@strait/ts/node`
gives every variable of the SDK, `STRAIT_TIMEOUT_MS` too, which `createClient()` does not read.

An API key must never be in a page: a browser shows it to every visitor. `createClient({ apiKey })` throws there. For
the pages of your users, mount `createBrowserRoute()` on your server and use the typed hooks of `@strait/react`: the
route holds the key, and lets a user trigger and read only what you allow. See [`docs/react.md`](./docs/react.md).

A dashboard for your own team can call the whole REST API through a proxy of yours that checks who is asking and adds
the key:

```ts
import { createClient } from "@strait/ts";

export const clientOf = (session: string) =>
  createClient({
    apiUrl: "https://app.example.com/api/strait",
    headers: { authorization: `Bearer ${session}` },
  });
```

There is no config file.

---

## Registration and code versions

Retries, timeouts, limits, queues and schedules are options of `defineJob` and `defineWorkflow`, next to the handler. After
each deploy, `register` brings Strait in line with the code, with an API key of the project:

```ts
import { createClient, register } from "@strait/ts";
import { app } from "./app";

await register(createClient(), app, {
  url: "https://shop.example.com/api/strait",
  signingSecret: process.env.STRAIT_SIGNING_SECRET,
});
```

It creates or updates each job at the handler URL with `?strait_job=<slug>`, sends the workflows with their code version,
and creates, updates and deletes the schedules that code made. The same code a second time writes nothing, a setting that
the code leaves out stays as the dashboard has it, and `dryRun: true` only says what would change. For an app on
`createWorker()` pass `worker: true` in place of `url`. See [`docs/register.md`](./docs/register.md).

The code version is what the running code reports, by one rule on `serve()`, every runtime and the worker: the
`codeVersion` option, else `STRAIT_CODE_VERSION`, else the host's git commit (`VERCEL_GIT_COMMIT_SHA`,
`CF_PAGES_COMMIT_SHA`, `RENDER_GIT_COMMIT`, `RAILWAY_GIT_COMMIT_SHA`, `COMMIT_REF`, `GITHUB_SHA`), else `sha256:` and
the hex of the canonical JSON of the job and workflow definitions. It needs no file system, so an edge runtime gets it
too. `resolveCodeVersion()` of `@strait/ts/node` gives it, `register` sends it when no `codeVersion` is given, and `serve()` answers it to
Strait's signed describe call with its per-build URL, workflows and jobs. A call for a code version a deploy no longer
runs is answered `version_gone`. [`docs/compatibility.md`](./docs/compatibility.md) lists the protocol versions each release
speaks.

---

## Authoring DSL

| API | Where | Description |
| -- | -- | -- |
| `defineJob` | `@strait/ts` | A slug, an input schema, [settings](./docs/register.md) and a handler; give it to `serve()` or `createWorker()`. |
| `definePipeline` | `@strait/ts` | Steps of jobs with their dependencies; `registerPipeline` creates it on `/v2/pipelines`. |

Schema adapters bridge any validator (Zod, Effect Schema, Valibot,
ArkType, custom) to the SDK's internal `SchemaAdapter` interface.
Standard Schema v1 objects are auto-detected. See
[`docs/schema-adapters.md`](./docs/schema-adapters.md).

---

## REST domains

`createClient` exposes 331 operations across 35 domains, generated from the
pinned `contracts/openapi.json`.

| Domain | What it does |
| -- | -- |
| `jobs`, `jobGroups` | Create, update, delete and trigger jobs. |
| `runs` | Read runs, their events and outputs; cancel and replay. |
| `workflows`, `pipelines` | Workflows and pipelines of jobs. |
| `projects`, `environments`, `deployments`, `bundles` | Project layout and the deployment lifecycle. |
| `events`, `eventSources`, `schedules` | What starts runs. |
| `secrets`, `apiKeys`, `webhooks`, `audit`, `usage` | Organization, billing and audit. |
| `sdk` | The routes a running job calls with its run token. |

`src/client/_generated/domains.ts` lists every method with its summary. A
method rejects with a `StraitError` whose `code` is stable and whose message
says the fix. The request and response types are in the `Api` namespace.

---

## Sub-paths

| Import | When to use |
| -- | -- |
| `@strait/ts` | Root: `createClient`, `defineJob`, `defineWorkflow`, `defineTool`, `serve`, registration, errors, branded ID types. |
| `@strait/ts/api` | The types of the REST API by name, such as `Run`. The root has them as `Api.Run`. |
| `@strait/ts/node` | `writeBundle`, `resolveCodeVersion`, `readStraitEnv`, `registerFromEnv`, `createRecordingFetch`, `createReplayFetch`. Webhooks are verified with `verifyRequest` from `@strait/ts/serve`. |
| `@strait/ts/ai` | AI SDK middleware (`withStrait`, `createStraitProvider`). |
| `@strait/ts/otel` | OpenTelemetry trace exporter helpers. |
| `@strait/ts/serve` | `serve()`, a Web handler for job calls, and `verifyRequest`. |
| `@strait/ts/serve/{cloudflare,lambda,express,next-pages,fastify,sveltekit}` | Adapters for hosts without Web `Request`. |
| `@strait/ts/worker` | `createWorker`: the long-lived gRPC worker on protocol 1.0. |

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
bun run test:packages    # @strait/react and create-strait tests
bun run build            # tsdown -> dist/ (ESM only)
bun run docs             # TypeDoc -> docs/api/
bun run bench            # worker and SSE benchmarks
```

Contributing: see [`CONTRIBUTING.md`](./CONTRIBUTING.md). Using the SDK from a coding agent:
[`AGENTS.md`](./AGENTS.md).

---

## Troubleshooting

| Symptom | Likely cause | Fix |
| -- | -- | -- |
| Serve handler 401 `strait.bad_signature` | Wrong `STRAIT_SIGNING_SECRET`. | Copy the endpoint's signing secret again. |
| Serve handler 500 `strait.raw_body_missing` | A body parser ran before the adapter. | Mount the Strait route before `express.json()`, or set `bodyParser: false`. |
| Serve handler 401 `strait.stale_signature` | The clock is more than 300 seconds off. | Sync the host clock. |
| A job's `ctx.data` or checkpoints fail with `strait.missing_run_token` | A proxy or host in front of `serve()` dropped `X-Run-Token`. | Forward every `X-*` and `Strait-*` header to `serve()` unchanged. |
| `Cannot find module '@bufbuild/protobuf'` when starting a worker | The worker's gRPC packages are optional peers. | `bun add @bufbuild/protobuf @connectrpc/connect @connectrpc/connect-node`. |
| Worker stops with `WorkerError` `upgrade_required` or `auth_failed` | The gateway refused the protocol version or the API key. | Upgrade `@strait/ts`; check `STRAIT_API_KEY` has the `workers:connect` scope. |
| `serve()` throws `strait.missing_secret` at start | No `STRAIT_SIGNING_SECRET` outside `NODE_ENV=development`. | Set it to the endpoint signing secret shown in Strait, or pass `serve({ signingSecret })`. |
| A workflow run ends `dead_letter` with `code_changed` | The code changed the steps a run already saved. | Wrap the change in `step.patched(id)`, or deploy it as a new code version. [`checkDeploy`](./docs/check-deploy.md) finds such runs before a deploy. |
| A call fails with `strait.transport` | The message says why: the connection was refused, the host was not found, the certificate was not accepted, or the connection timed out. | Check `apiUrl` and the network. `error.cause` is the error of the runtime. |
| Generated types stale | OpenAPI changed; `_generated/` is out of date. | `bun run generate:contracts` then `bun run typecheck`. |

---

## License

MIT, see [LICENSE](./LICENSE).
