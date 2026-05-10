# serve-bun

## Description

`serve()` execution mode running directly on `Bun.serve`. `server.ts`
mounts the strait handler at `POST /api/strait`, verifies the HMAC
signature on each delivery, and dispatches to the matching `defineJob`.
Demonstrates the `toBunHandler` adapter from `@strait/ts/serve/bun`.

## Prerequisites

- Bun 1.3+
- `STRAIT_SIGNING_SECRET` exported in the environment

## Run locally

```bash
bun install @strait/ts
bun run --hot server.ts
```

## Deploy

Any Bun-friendly host works (Fly.io, Railway, Render, bare metal). Put a
TLS terminator in front and pass `STRAIT_SIGNING_SECRET` in the env.

## Trigger a run

```bash
curl -X POST https://api.strait.dev/v1/jobs/sync-inventory/trigger \
  -H "Authorization: Bearer $STRAIT_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"sku":"abc-123"}'
```

## Observe

`bun run server.ts` logs each request to stdout; the Strait dashboard
shows the run + duration + result.
