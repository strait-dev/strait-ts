# serve-hono

## Description

`serve()` execution mode running inside a Hono app. `server.ts` passes
`c.req.raw` to `serve()` from `@strait/ts/serve`, which is a Web
`(Request) => Promise<Response>` handler: Hono needs no adapter. Works on
Bun, Node, Deno, Cloudflare Workers, or any runtime Hono targets.

Each delivery is a signed POST: `serve()` checks the `X-Strait-Signature`
HMAC over the exact body bytes (300 seconds either way), routes to the job
by `?strait_job=<slug>` in the endpoint URL or by `X-Job-Id`, and answers
with the job's output.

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
# $JOB_ID is the job's id (job_...), from the dashboard or `client.jobs.list()`.
curl -X POST "https://api.strait.dev/v2/jobs/$JOB_ID/trigger" \
  -H "Authorization: Bearer $STRAIT_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"payload":{"sku":"abc-123"}}'
```

## Observe

Hono logs each request via its logger middleware; the Strait dashboard
shows the run + duration + result.
