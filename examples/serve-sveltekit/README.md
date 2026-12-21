# serve-sveltekit

## Description

`serve()` execution mode running on SvelteKit. The endpoint at
`src/routes/api/strait/+server.ts` uses `toSvelteKitHandler` from
`@strait/ts/serve/sveltekit`.

Each delivery is a signed POST: `serve()` checks the `X-Strait-Signature`
HMAC over the exact body bytes (300 seconds either way), routes to the job
by `?strait_job=<slug>` in the endpoint URL or by `X-Job-Id`, and answers
with the job's output.

## Prerequisites

- SvelteKit 2+ project
- `STRAIT_SIGNING_SECRET` set in the deploy target's environment
- Node 20+ adapter (or Cloudflare/Vercel adapters — the handler is
  framework-agnostic)

## Run locally

Drop `+server.ts` into a fresh SvelteKit project at
`src/routes/api/strait/+server.ts`:

```bash
bunx sv create my-app
cp +server.ts my-app/src/routes/api/strait/+server.ts
cd my-app && bun install @strait/ts
bun run dev
```

## Deploy

```bash
bun run build
# then deploy via your chosen adapter (vercel, cloudflare, node, …)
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

Your deploy target's function logs show each delivery; the Strait
dashboard shows the run + duration + result.
