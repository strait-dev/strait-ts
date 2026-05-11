# serve-fastify

## Description

`serve()` execution mode running inside a Fastify app. `server.ts` mounts
the strait handler at `POST /api/strait`, verifies the HMAC signature on
each delivery, and dispatches to the matching `defineJob`. Demonstrates
the `toFastifyHandler` adapter from `@strait/ts/serve/fastify`.

## Prerequisites

- Node 20+
- `STRAIT_SIGNING_SECRET` exported in the environment
- `fastify-raw-body` registered with `runFirst: true` so the adapter
  sees the unmodified body bytes (Fastify's default JSON parser would
  otherwise re-serialise the payload and break the HMAC check)

## Run locally

```bash
bun install fastify fastify-raw-body @strait/ts
bun run server.ts
```

## Deploy

Any Node-compatible host works (Fly.io, Render, EC2, ECS, Lambda via
`@fastify/aws-lambda`). Run `node dist/server.js` behind a TLS
terminator.

## Trigger a run

```bash
curl -X POST https://api.strait.dev/v1/jobs/sync-inventory/trigger \
  -H "Authorization: Bearer $STRAIT_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"sku":"abc-123"}'
```

## Observe

Fastify's built-in logger emits structured JSON for each request; the
Strait dashboard shows the run + duration + result.
