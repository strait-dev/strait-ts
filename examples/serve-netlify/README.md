# serve-netlify

## Description

Netlify Functions take a Web `Request` and return a `Response`, so `strait.ts` exports `serve()` as the function. It
sets the path `/api/strait`.

## Prerequisites

- A Netlify account and the `netlify` CLI
- A Node 22 or later function runtime
- `STRAIT_SIGNING_SECRET`, 32 characters or more, and `STRAIT_API_URL`, the URL of your Strait server, both set for the site

## Run locally

Copy the files into your project, keeping the import path:

```bash
mkdir -p netlify/functions netlify/_shared
cp strait.ts netlify/functions/
cp ../_shared/sync-inventory.ts netlify/_shared/
bun add @strait/ts zod
netlify dev
```

## Deploy

```bash
netlify deploy --prod
```

The endpoint URL is `https://<your-site>.netlify.app/api/strait`.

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

The function logs of Netlify show each call. To read the run itself, see [Observe a run](../README.md#observe-a-run).
