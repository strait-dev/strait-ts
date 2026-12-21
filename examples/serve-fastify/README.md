# serve-fastify

## Description

`serve()` execution mode running inside a Fastify app. `server.ts`
registers `toFastifyPlugin` from `@strait/ts/serve/fastify` under the
`/api/strait` prefix.

Each delivery is a signed POST: `serve()` checks the `X-Strait-Signature`
HMAC over the exact body bytes (300 seconds either way), routes to the job
by `?strait_job=<slug>` in the endpoint URL or by `X-Job-Id`, and answers
with the job's output.

## Prerequisites

- Node 20+
- `STRAIT_SIGNING_SECRET` exported in the environment

## Run locally

```bash
bun install fastify @strait/ts
bun run server.ts
```

## Deploy

Any Node-compatible host works (Fly.io, Render, EC2, ECS, Lambda via
`@fastify/aws-lambda`). Run `node dist/server.js` behind a TLS
terminator.

## Trigger a run

```bash
# $JOB_ID is the job's id (job_...), from the dashboard or `client.jobs.list()`.
curl -X POST "https://api.strait.dev/v2/jobs/$JOB_ID/trigger" \
  -H "Authorization: Bearer $STRAIT_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"payload":{"sku":"abc-123"}}'
```

## Observe

Fastify's built-in logger emits structured JSON for each request; the
Strait dashboard shows the run + duration + result.
