# Strait Serve · Cloudflare Workers

Cloudflare Worker that handles `POST /api/strait` HTTPS push deliveries.

## Run locally

```bash
bun install
wrangler secret put STRAIT_SIGNING_SECRET
bun run dev
```

## Deploy

```bash
bun run deploy
```

Set `STRAIT_PROJECT_ID` in `wrangler.toml` (or as a Worker variable).
