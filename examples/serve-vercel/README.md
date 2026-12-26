# serve-vercel

## Description

`route.ts` exports `serve()` from `@strait/ts/serve` as `POST` of a Next.js App Router route. No adapter is needed, on
the Node and the Edge runtime.

## Prerequisites

- A Vercel account and the `vercel` CLI
- Node 22 or later
- `STRAIT_SIGNING_SECRET`, 32 characters or more, and `STRAIT_API_URL`, the URL of your Strait server, both set in the Vercel project

## Run locally

From this folder, make a project and copy the files:

```bash
bunx create-next-app@latest my-app --app --ts --no-src-dir
mkdir -p my-app/app/api/strait my-app/app/api/_shared
cp route.ts my-app/app/api/strait/
cp ../_shared/sync-inventory.ts my-app/app/api/_shared/
cd my-app && bun add @strait/ts zod
bun run dev
```

## Deploy

```bash
vercel deploy --prod
```

The endpoint URL is `https://<your-domain>/api/strait`.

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

The function logs of Vercel show each call. To read the run itself, see [Observe a run](../README.md#observe-a-run).
