# Strait Serve · Hono

Minimal Hono app exposing `POST /api/strait` for HTTPS push deliveries.

## Run

```bash
bun install
export STRAIT_SIGNING_SECRET=...
export STRAIT_PROJECT_ID=...
bun run dev
```

## Deploy

Hono runs on Bun, Node, Cloudflare Workers, Deno, and AWS Lambda. See
<https://hono.dev/getting-started> for the runtime that matches your
target.
