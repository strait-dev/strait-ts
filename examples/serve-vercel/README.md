# serve-vercel

## Description

`serve()` execution mode running on Vercel via the Next.js App Router.
The handler at `app/api/strait/route.ts` verifies the HMAC signature on
each delivery and dispatches to the matching `defineJob`. Demonstrates
the `toVercelHandler` adapter from `@strait/ts/serve/vercel`.

## Prerequisites

- Vercel account + `vercel` CLI installed
- `STRAIT_API_KEY`, `STRAIT_PROJECT_ID`, `STRAIT_SIGNING_SECRET` set as Vercel env vars
- Node 20+ runtime configured for the route

## Run locally

Drop `route.ts` into a fresh Next.js 14+ app router project:

```bash
bunx create-next-app@latest my-app --app --ts
cp route.ts my-app/app/api/strait/route.ts
cd my-app && bun install @strait/ts
bun run dev
```

## Deploy

```bash
vercel deploy
```

Set `endpointUrl` on your job to `https://<your-domain>/api/strait`.

## Trigger a run

```bash
curl -X POST https://api.strait.dev/v1/jobs/sync-inventory/trigger \
  -H "Authorization: Bearer $STRAIT_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"sku":"abc-123"}'
```

## Observe

Vercel function logs show each delivery; the Strait dashboard shows
the run + duration + result.
