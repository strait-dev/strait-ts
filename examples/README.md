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

[`shop/`](./shop) is a full app in two packages, with jobs, workflows, events, tools, tests and React. The type gates
of [`type-tests/`](../type-tests) compile it, so its types are checked on every change.

## Beyond `serve()`

Snippets for capabilities that aren't tied to a host. The `serve-express` example also shows checking a
**notification webhook** with `verifyRequest`.

**Trigger a job and follow its run:**

```ts
import { createClient } from "@strait/ts";

const client = createClient({ baseUrl: "https://api.strait.dev", apiKey: process.env.STRAIT_API_KEY ?? "" });
const run = await client.jobs.trigger({ path: { job_id: jobId }, body: { payload: { sku: "ABC" } } });

for await (const message of client.subscribe(run.id)) {
  console.log(message.type, message.status);
}
```

**Outbound distributed tracing:** when `@opentelemetry/api` is installed and a span is active, the client sends
`traceparent`, `tracestate` and `baggage`. Inside a served job, `ctx.trace` carries the inbound context.
