# serve-sveltekit

## Description

`+server.ts` uses `toSvelteKitHandler` from `@strait/ts/serve/sveltekit`, and takes the signing secret from
`$env/dynamic/private`.

## Prerequisites

- A SvelteKit 2 project on Node 22 or later, or a Cloudflare or Vercel adapter
- `STRAIT_SIGNING_SECRET`, 32 characters or more, and `STRAIT_API_URL`, the URL of your Strait server

## Run locally

From this folder, make a project and copy the files:

```bash
bunx sv create my-app
mkdir -p my-app/src/routes/api/strait my-app/src/routes/api/_shared
cp +server.ts my-app/src/routes/api/strait/
cp ../_shared/sync-inventory.ts my-app/src/routes/api/_shared/
cd my-app && bun add @strait/ts zod
bun run dev
```

Set `STRAIT_API_URL` in the shell or the host: `serve()` reads it from the environment of the process.

## Deploy

Build with `bun run build` and deploy with your adapter. The endpoint URL is `https://<your-domain>/api/strait`.

## Trigger a run

[Register the job](../README.md#register-the-job) once, then:

```bash
# $JOB_ID is the id (job_...) of sync-inventory, from client.jobs.list().
curl -X POST "$STRAIT_API_URL/v2/jobs/$JOB_ID/trigger" \
  -H "Authorization: Bearer $STRAIT_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"payload":{"sku":"abc-123"}}'
```

## Observe

The function logs of your host show each call. To read the run itself, see [Observe a run](../README.md#observe-a-run).
