# serve-lambda

## Description

`serve()` execution mode running on AWS Lambda behind API Gateway HTTP
API. `handler.ts` verifies the HMAC signature on each delivery and
dispatches to the matching `defineJob`. Demonstrates the
`toLambdaHandler` adapter from `@strait/ts/serve/lambda`.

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
curl -X POST https://api.strait.dev/v1/jobs/sync-inventory/trigger \
  -H "Authorization: Bearer $STRAIT_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"sku":"abc-123"}'
```

## Observe

CloudWatch Logs receives each invocation; the Strait dashboard shows
the run + duration + result.
