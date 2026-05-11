# serve-cloudflare

## Description

`serve()` execution mode running on Cloudflare Workers. The `fetch`
handler in `worker.ts` verifies the HMAC signature on each delivery and
dispatches to the matching `defineJob`. Demonstrates the
`toCloudflareHandler` adapter from `@strait/ts/serve/cloudflare`.

## Prerequisites

- Cloudflare account + `wrangler` CLI installed
- `STRAIT_SIGNING_SECRET` set via `wrangler secret put`
- `compatibility_date >= 2024-09-23` for native `Request`/`Response`

## Run locally

```bash
bun install @strait/ts
wrangler dev worker.ts
```

## Deploy

```bash
wrangler secret put STRAIT_SIGNING_SECRET
wrangler deploy
```

Set `endpointUrl` on your job to `https://<worker-name>.<account>.workers.dev`.

## Trigger a run

```bash
curl -X POST https://api.strait.dev/v1/jobs/sync-inventory/trigger \
  -H "Authorization: Bearer $STRAIT_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"sku":"abc-123"}'
```

## Observe

`wrangler tail` streams worker logs; the Strait dashboard shows the run
+ duration + result.
