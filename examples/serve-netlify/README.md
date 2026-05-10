# serve-netlify

## Description

`serve()` execution mode running on Netlify Functions. `strait.ts`
verifies the HMAC signature on each delivery and dispatches to the
matching `defineJob`. Demonstrates the `toNetlifyHandler` adapter from
`@strait/ts/serve/netlify`.

## Prerequisites

- Netlify account + `netlify` CLI installed
- `STRAIT_SIGNING_SECRET` set in the site's environment
- Node 20+ function runtime

## Run locally

```bash
mkdir -p netlify/functions
cp strait.ts netlify/functions/strait.ts
bun install @strait/ts
netlify dev
```

## Deploy

```bash
netlify deploy --prod
```

Set `endpointUrl` on your job to `https://<your-site>.netlify.app/.netlify/functions/strait`.

## Trigger a run

```bash
curl -X POST https://api.strait.dev/v1/jobs/sync-inventory/trigger \
  -H "Authorization: Bearer $STRAIT_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"sku":"abc-123"}'
```

## Observe

Netlify function logs show each delivery; the Strait dashboard shows
the run + duration + result.
