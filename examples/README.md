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
