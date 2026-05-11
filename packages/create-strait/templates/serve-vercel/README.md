# Strait Serve · Vercel

Next.js App Router app exposing `POST /api/strait` for HTTPS push
deliveries.

## Run locally

```bash
bun install
export STRAIT_SIGNING_SECRET=...
export STRAIT_PROJECT_ID=...
bun run dev
```

## Deploy

```bash
vercel deploy
```

Set `STRAIT_SIGNING_SECRET` and `STRAIT_PROJECT_ID` as Vercel env vars.
The handler is at `https://<your-domain>/api/strait`.
