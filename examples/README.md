# Examples

Small apps that run one job, `sync-inventory` ([`_shared/sync-inventory.ts`](./_shared/sync-inventory.ts)), on different
hosts. Over `serve()`, Strait calls your app by HTTPS. With `createWorker()`, your process connects to Strait.

| Example | Mode | Host |
| -- | -- | -- |
| [`serve-vercel/`](./serve-vercel) | `serve()` | Next.js App Router |
| [`serve-cloudflare/`](./serve-cloudflare) | `serve()` | Cloudflare Workers |
| [`serve-lambda/`](./serve-lambda) | `serve()` | AWS Lambda |
| [`serve-netlify/`](./serve-netlify) | `serve()` | Netlify Functions |
| [`serve-express/`](./serve-express) | `serve()` | Express |
| [`serve-fastify/`](./serve-fastify) | `serve()` | Fastify |
| [`serve-hono/`](./serve-hono) | `serve()` | Hono |
| [`serve-bun/`](./serve-bun) | `serve()` | `Bun.serve` |
| [`serve-sveltekit/`](./serve-sveltekit) | `serve()` | SvelteKit |
| [`worker-k8s/`](./worker-k8s) | `createWorker()` | Kubernetes |

[`shop/`](./shop) is a full app in two packages, with jobs, workflows, events, tools, tests and React.

For a new project of your own, use `npm create strait@latest`.

## Before you start

You need a Strait server. To run one on your machine, use the Strait CLI and Docker:
[CLI overview](https://docs.strait.dev/cli/overview). Always set `STRAIT_API_URL` to your server, such as
`http://localhost:8080`. The default, `https://api.strait.dev`, is not a server you can use.

Each example imports the shared job from `../_shared`. When you copy one into your project, copy that file too.

## Register the job

Strait must know the job before you can trigger it. With `STRAIT_API_URL`, `STRAIT_API_KEY` and, for `serve()`,
`STRAIT_SIGNING_SECRET` set, run this once from this folder, as `register.ts`:

```ts
import { createClient, defineApp, register } from "@strait/ts";

import { syncInventory } from "./_shared/sync-inventory";

await register(createClient(), defineApp({ jobs: [syncInventory] }), {
  url: "https://my-app.example.com/api/strait", // for worker-k8s: `worker: true` instead
});
```

Run it again after you change the URL or the settings of the job. See [registration](../docs/register.md).

## Trigger a job from code

```ts
import { createClient } from "@strait/ts";

import { syncInventory } from "./_shared/sync-inventory";

const client = createClient();
const run = await client.trigger(syncInventory, { sku: "abc-123" });

for await (const message of run.messages()) {
  console.log(message.status, message.output);
}
```

## Observe a run

The answer of a trigger has the run id. Read the run with:

```bash
curl "$STRAIT_API_URL/v2/runs/$RUN_ID" -H "Authorization: Bearer $STRAIT_API_KEY"
```

## Tracing

The client sends a `traceparent` header with each request. Inside a served job, `ctx.trace` has the trace headers of the
call.
