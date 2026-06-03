# Examples

Ten minimal demos covering the two execution modes Strait supports:
HTTPS push via `serve()` and long-lived gRPC via `worker()`. Each demo
exposes the same trivial `sync-inventory` job so the comparison is
apples-to-apples. Replace the placeholder secrets / endpoints before
running.

| Example | Mode | Notes |
| -- | -- | -- |
| [`serve-vercel/`](./serve-vercel) | `serve()` | Next.js app router, `app/api/strait/route.ts` |
| [`serve-cloudflare/`](./serve-cloudflare) | `serve()` | Workers `fetch(req, env, ctx)` handler |
| [`serve-lambda/`](./serve-lambda) | `serve()` | AWS Lambda + API Gateway HTTP API |
| [`serve-netlify/`](./serve-netlify) | `serve()` | Netlify Functions |
| [`serve-express/`](./serve-express) | `serve()` | Express middleware |
| [`serve-hono/`](./serve-hono) | `serve()` | Hono (Bun / Node / Workers / Deno) |
| [`serve-bun/`](./serve-bun) | `serve()` | Raw `Bun.serve` |
| [`serve-sveltekit/`](./serve-sveltekit) | `serve()` | SvelteKit `+server.ts` |
| [`serve-fastify/`](./serve-fastify) | `serve()` | Fastify plugin (raw-body required) |
| [`worker-k8s/`](./worker-k8s) | `worker()` | Long-lived gRPC stream, runs in Kubernetes |

Each subfolder has the same 6-section README: Description, Prerequisites,
Run locally, Deploy, Trigger a run, Observe.

## Beyond `serve()`

Snippets for capabilities that aren't tied to a framework adapter. The
`serve-express` example also shows verifying **notification webhooks**
(`verifyNotificationWebhook`) and the `jobIds` multi-job routing map.

**Stream a run's events (SSE-first, polling backfill):**

```ts
import { createClient } from "@strait/ts";

const client = createClient({ apiKey: process.env.STRAIT_API_KEY! });
const { runId } = await syncInventory.trigger(client, { sku: "ABC" });

for await (const event of client.subscribeToRun(runId)) {
  console.log(`[${event.type}] ${event.message ?? ""}`);
}
```

**Outbound distributed tracing** — when `@opentelemetry/api` is installed and
a span is active, the client injects `traceparent`/`tracestate`/`baggage`
automatically (disable with `tracePropagation: false`). Inside a served job,
`ctx.trace` carries the inbound context.

**Admin (operator-only, opt-in subpath):**

```ts
import { createAdminClient } from "@strait/ts/admin";

const admin = createAdminClient({ apiKey: process.env.STRAIT_ADMIN_KEY! });
const dead = await admin.dlq.list({ masked: true });
await admin.dlq.replay({ runId: dead.data?.[0]?.run_id });
```
