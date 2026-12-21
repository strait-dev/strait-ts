# create-strait

Scaffold a new Strait project in seconds.

```bash
bunx create-strait@latest
# or: pnpm create strait
# or: npm create strait
```

## What it does

Drops a runnable starter on `@strait/ts` 0.7 into a fresh directory, based on
the template you pick. Every template has its jobs in `src/jobs.ts` (made with
`defineJob` and zod), a `README.md` with the deploy steps, and an `AGENTS.md`
that tells a coding agent how to work on it.

| Template           | What you get                                                            |
| ------------------ | ----------------------------------------------------------------------- |
| `worker`           | Long-lived worker on one gRPC stream (worker protocol 1.0)              |
| `serve-vercel`     | Next.js App Router app with `app/api/strait/route.ts`                   |
| `serve-cloudflare` | Cloudflare Worker + `wrangler.toml`                                     |
| `serve-bun`        | Single-file `Bun.serve` app that routes `POST /api/strait` to `serve()` |
| `serve-hono`       | Minimal Hono app that passes `c.req.raw` to `serve()`                   |

## CLI

```bash
bunx create-strait                          # interactive (prompts for name + template)
bunx create-strait my-app                   # name first, prompts for template
bunx create-strait my-app --template=worker # fully non-interactive
```

After scaffolding, follow the printed steps (`cd`, `bun install`,
`bun run dev`). Each serve template has `bun run register`, which registers
its jobs with Strait after a deploy; its README has the deploy notes.
