# serve-cloudflare

## Description

`serve()` execution mode running on Cloudflare Workers. `worker.ts`
exports `toCloudflareHandler` from `@strait/ts/serve/cloudflare`, which
builds `serve()` from the Worker's bindings, so the signing secret comes
from `env` rather than `process.env`.

Each delivery is a signed POST: `serve()` checks the `X-Strait-Signature`
HMAC over the exact body bytes (300 seconds either way), routes to the job
by `?strait_job=<slug>` in the endpoint URL or by `X-Job-Id`, and answers
with the job's output.

## Prerequisites

- Cloudflare account + `wrangler` CLI installed
- `STRAIT_SIGNING_SECRET` set via `wrangler secret put`
- `compatibility_date >= 2024-09-23` for native `Request`/`Response`

## Run locally

```bash
bun install @strait/ts
wrangler dev worker.ts
```

## Deploy

```bash
wrangler secret put STRAIT_SIGNING_SECRET
wrangler deploy
```

Set `endpointUrl` on your job to `https://<worker-name>.<account>.workers.dev`.

## Trigger a run

```bash
# $JOB_ID is the job's id (job_...), from the dashboard or `client.jobs.list()`.
curl -X POST "https://api.strait.dev/v2/jobs/$JOB_ID/trigger" \
  -H "Authorization: Bearer $STRAIT_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"payload":{"sku":"abc-123"}}'
```

## Observe

`wrangler tail` streams worker logs; the Strait dashboard shows the run
+ duration + result.
