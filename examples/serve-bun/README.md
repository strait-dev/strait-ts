# serve-bun

## Description

`server.ts` serves `serve()` from `@strait/ts/serve` at `POST /api/strait` with `Bun.serve`. No adapter is needed.

## Prerequisites

- Bun 1.3 or later
- `STRAIT_SIGNING_SECRET`, 32 characters or more, and `STRAIT_API_URL`, the URL of your Strait server

## Run locally

```bash
bun add @strait/ts zod
bun --watch server.ts   # port 3000, or PORT
```

## Deploy

Use any host that runs Bun. Put it behind HTTPS and set both variables. The endpoint URL ends with `/api/strait`.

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

`serve()` logs each failed attempt to the console. To read the run itself, see [Observe a run](../README.md#observe-a-run).
