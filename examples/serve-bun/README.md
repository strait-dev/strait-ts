# serve-bun

## Description

`serve()` execution mode running directly on `Bun.serve`. `server.ts`
routes `POST /api/strait` to `serve()` from `@strait/ts/serve`, which is a
Web `(Request) => Promise<Response>` handler: Bun needs no adapter.

Each delivery is a signed POST: `serve()` checks the `X-Strait-Signature`
HMAC over the exact body bytes (300 seconds either way), routes to the job
by `?strait_job=<slug>` in the endpoint URL or by `X-Job-Id`, and answers
with the job's output.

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
# $JOB_ID is the job's id (job_...), from the dashboard or `client.jobs.list()`.
curl -X POST "https://api.strait.dev/v2/jobs/$JOB_ID/trigger" \
  -H "Authorization: Bearer $STRAIT_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"payload":{"sku":"abc-123"}}'
```

## Observe

`bun run server.ts` logs each request to stdout; the Strait dashboard
shows the run + duration + result.
