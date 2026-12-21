# serve-lambda

## Description

`serve()` execution mode running on AWS Lambda behind API Gateway
(REST or HTTP API) or a function URL. `handler.ts` uses
`toLambdaHandler` from `@strait/ts/serve/lambda`.

Each delivery is a signed POST: `serve()` checks the `X-Strait-Signature`
HMAC over the exact body bytes (300 seconds either way), routes to the job
by `?strait_job=<slug>` in the endpoint URL or by `X-Job-Id`, and answers
with the job's output.

## Prerequisites

- AWS account + `sam` (or `sst`/`serverless`) CLI installed
- `STRAIT_SIGNING_SECRET` available to the function (Parameter Store, Secrets Manager, or env var)
- Node 20+ Lambda runtime

## Run locally

```bash
bun install @strait/ts
sam local start-api -t template.yaml
```

## Deploy

```bash
sam build
sam deploy --parameter-overrides StraitSigningSecret=$STRAIT_SIGNING_SECRET
```

Set `endpointUrl` on your job to the deployed API Gateway URL.

## Trigger a run

```bash
# $JOB_ID is the job's id (job_...), from the dashboard or `client.jobs.list()`.
curl -X POST "https://api.strait.dev/v2/jobs/$JOB_ID/trigger" \
  -H "Authorization: Bearer $STRAIT_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"payload":{"sku":"abc-123"}}'
```

## Observe

CloudWatch Logs receives each invocation; the Strait dashboard shows
the run + duration + result.
