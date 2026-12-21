# serve-vercel

## Description

`serve()` execution mode running on Vercel via the Next.js App Router.
The route at `app/api/strait/route.ts` exports `serve()` from
`@strait/ts/serve` as `POST`: a route handler takes a Web `Request`, so
Vercel needs no adapter, on the Node and the Edge runtime alike.

Each delivery is a signed POST: `serve()` checks the `X-Strait-Signature`
HMAC over the exact body bytes (300 seconds either way), routes to the job
by `?strait_job=<slug>` in the endpoint URL or by `X-Job-Id`, and answers
with the job's output.

## Prerequisites

- Vercel account + `vercel` CLI installed
- `STRAIT_API_KEY`, `STRAIT_PROJECT_ID`, `STRAIT_SIGNING_SECRET` set as Vercel env vars
- Node 20+ runtime configured for the route

## Run locally

Drop `route.ts` into a fresh Next.js 14+ app router project:

```bash
bunx create-next-app@latest my-app --app --ts
cp route.ts my-app/app/api/strait/route.ts
cd my-app && bun install @strait/ts
bun run dev
```

## Deploy

```bash
vercel deploy
```

Set `endpointUrl` on your job to `https://<your-domain>/api/strait`.

## Trigger a run

```bash
# $JOB_ID is the job's id (job_...), from the dashboard or `client.jobs.list()`.
curl -X POST "https://api.strait.dev/v2/jobs/$JOB_ID/trigger" \
  -H "Authorization: Bearer $STRAIT_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"payload":{"sku":"abc-123"}}'
```

## Observe

Vercel function logs show each delivery; the Strait dashboard shows
the run + duration + result.
