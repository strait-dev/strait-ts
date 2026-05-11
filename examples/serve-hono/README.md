# serve-hono

## Description

`serve()` execution mode running inside a Hono app. `server.ts` mounts
the strait handler at `POST /api/strait`, verifies the HMAC signature on
each delivery, and dispatches to the matching `defineJob`. Demonstrates
the `toHonoHandler` adapter from `@strait/ts/serve/hono`. Works on Bun,
Node, Deno, Cloudflare Workers, or any runtime Hono targets.

## Prerequisites

- Bun 1.3+ (or Node 20+)
- `STRAIT_SIGNING_SECRET` exported in the environment
- `hono` installed alongside `@strait/ts`

## Run locally

```bash
bun install hono @strait/ts
bun run --hot server.ts
```

## Deploy

Pick the Hono target that matches your platform (`hono/cloudflare-workers`,
`hono/node-server`, `hono/bun`, `hono/deno`). The adapter does not change
between targets.

## Trigger a run

```bash
curl -X POST https://api.strait.dev/v1/jobs/sync-inventory/trigger \
  -H "Authorization: Bearer $STRAIT_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"sku":"abc-123"}'
```

## Observe

Hono logs each request via its logger middleware; the Strait dashboard
shows the run + duration + result.
