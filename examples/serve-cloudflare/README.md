# serve-cloudflare

## Description

`worker.ts` exports `toCloudflareHandler` from `@strait/ts/serve/cloudflare`. The signing secret comes from the
bindings of the Worker.

## Prerequisites

- A Cloudflare account and the `wrangler` CLI
- `STRAIT_SIGNING_SECRET`, 32 characters or more, and `STRAIT_API_URL`, the URL of your Strait server

## Run locally

Put `STRAIT_SIGNING_SECRET` in `.dev.vars`, which git must ignore. Then:

```bash
bun add @strait/ts zod
wrangler dev worker.ts   # port 8787
```

The job saves progress and checkpoints through the Strait API. So `worker.ts` must also pass
`apiUrl: env.STRAIT_API_URL`, with `STRAIT_API_URL` among the variables of the Worker. Without it, a Worker with no
`nodejs_compat` flag calls the default, `https://api.strait.dev`, which is not a server.

## Deploy

```bash
wrangler secret put STRAIT_SIGNING_SECRET
wrangler deploy worker.ts --var STRAIT_API_URL:https://strait.example.com
```

The endpoint URL is `https://<worker-name>.<account>.workers.dev`.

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

`wrangler tail` streams the logs of the Worker. To read the run itself, see [Observe a run](../README.md#observe-a-run).
