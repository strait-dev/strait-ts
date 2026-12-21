# Strait Serve · Bun

A single-file `Bun.serve` app that handles Strait HTTPS push deliveries
with `serve()`, a Web `(Request) => Promise<Response>` handler.

## Run

```bash
bun install
export STRAIT_SIGNING_SECRET=...
export STRAIT_PROJECT_ID=...
bun run dev
```

The handler listens on `http://localhost:3000` and verifies each
incoming request's HMAC signature before dispatching to the matching
job.

## Deploy

Bun runs anywhere Node 20+ does (Fly, Railway, Render, raw VPS). Build a
container with a single `CMD ["bun", "run", "src/main.ts"]`.
