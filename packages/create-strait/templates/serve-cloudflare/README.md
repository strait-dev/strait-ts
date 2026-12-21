# Strait Serve on Cloudflare Workers

A Cloudflare Worker that answers Strait at `POST /api/strait`. Made with `create-strait` for `@strait/ts` 0.7.

## Run locally

```bash
bun install
wrangler secret put STRAIT_SIGNING_SECRET
bun run dev
```

## Deploy

`bun run deploy`.

Then register the jobs with Strait, once per deploy:

```bash
export STRAIT_API_URL=https://api.strait.dev
export STRAIT_API_KEY=...            # an API key of the project
export STRAIT_HANDLER_URL=https://<your-domain>/api/strait
bun run register
```

Each job is registered at the handler URL with `?strait_job=<slug>`. The same code a second time changes nothing.

## Code version

The Worker's bindings are its environment. On Cloudflare Pages the code version is `CF_PAGES_COMMIT_SHA`; on Workers, set `STRAIT_CODE_VERSION` in `wrangler.toml` for each deploy. Without one, `serve()` reports a hash of the job definitions.

## Files

- `src/jobs.ts`: the jobs, made with `defineJob`, and the `jobs` list.
- `src/main.ts`: mounts `serve()` with the jobs.
- `scripts/register.ts`: registers the jobs after a deploy.
- `AGENTS.md`: how to work on this project, for coding agents.

## Docs

- Serve: <https://docs.strait.dev/sdk/typescript/serve>
- Jobs: <https://docs.strait.dev/sdk/typescript/jobs>
