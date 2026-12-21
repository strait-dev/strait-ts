# create-strait

Scaffold a new Strait project in seconds.

```bash
bunx create-strait@latest
# or: pnpm create strait
# or: npm create strait
```

## What it does

Drops a runnable starter into a fresh directory based on the template
you pick:

| Template | What you get |
| -- | -- |
| `worker` | Long-lived gRPC worker + one `defineJob` example |
| `serve-vercel` | Next.js App Router app with `app/api/strait/route.ts` |
| `serve-cloudflare` | Cloudflare Worker + `wrangler.toml` |
| `serve-bun` | Single-file `Bun.serve` app that routes `POST /api/strait` to `serve()` |
| `serve-hono` | Minimal Hono app that passes `c.req.raw` to `serve()` |

## CLI

```bash
bunx create-strait                          # interactive (prompts for name + template)
bunx create-strait my-app                   # name first, prompts for template
bunx create-strait my-app --template=worker # fully non-interactive
```

After scaffolding, follow the printed `cd → bun install → bun run dev`
steps. Each template's README has platform-specific deploy notes.
