# serve-netlify

## Description

`serve()` execution mode running on Netlify Functions. Functions 2.0
take a Web `Request` and return a `Response`, so `strait.ts` exports
`serve()` from `@strait/ts/serve` as the function: Netlify needs no
adapter.

Each delivery is a signed POST: `serve()` checks the `X-Strait-Signature`
HMAC over the exact body bytes (300 seconds either way), routes to the job
by `?strait_job=<slug>` in the endpoint URL or by `X-Job-Id`, and answers
with the job's output.

## Prerequisites

- Netlify account + `netlify` CLI installed
- `STRAIT_SIGNING_SECRET` set in the site's environment
- Node 20+ function runtime

## Run locally

```bash
mkdir -p netlify/functions
cp strait.ts netlify/functions/strait.ts
bun install @strait/ts
netlify dev
```

## Deploy

```bash
netlify deploy --prod
```

Set `endpointUrl` on your job to `https://<your-site>.netlify.app/.netlify/functions/strait`.

## Trigger a run

```bash
# $JOB_ID is the job's id (job_...), from the dashboard or `client.jobs.list()`.
curl -X POST "https://api.strait.dev/v2/jobs/$JOB_ID/trigger" \
  -H "Authorization: Bearer $STRAIT_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"payload":{"sku":"abc-123"}}'
```

## Observe

Netlify function logs show each delivery; the Strait dashboard shows
the run + duration + result.
