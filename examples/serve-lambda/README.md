# serve-lambda

## Description

`handler.ts` uses `toLambdaHandler` from `@strait/ts/serve/lambda`. It works behind an API Gateway REST or HTTP API, and
behind a function URL.

## Prerequisites

- An AWS account and the `sam` CLI
- The Node 22 Lambda runtime (`template.yaml` sets it)
- `STRAIT_SIGNING_SECRET`, 32 characters or more, and `STRAIT_API_URL`, the URL of your Strait server
- `template.yaml` passes only the signing secret. Add `STRAIT_API_URL` under `Environment.Variables`

## Run locally

The template has no build step, so bundle the handler first:

```bash
bun add @strait/ts zod
bun build handler.ts --target=node --format=esm --outfile=handler.mjs
sam local start-api -t template.yaml --parameter-overrides StraitSigningSecret=$STRAIT_SIGNING_SECRET
```

## Deploy

Bundle as above, then:

```bash
sam deploy -t template.yaml --guided \
  --parameter-overrides StraitSigningSecret=$STRAIT_SIGNING_SECRET
```

The endpoint URL is the URL of the HTTP API followed by `/strait`.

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

CloudWatch Logs has the logs of each call. To read the run itself, see [Observe a run](../README.md#observe-a-run).
