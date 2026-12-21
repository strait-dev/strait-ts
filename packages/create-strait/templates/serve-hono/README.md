# Strait Serve on Hono

A Hono app that answers Strait at `POST /api/strait`. Made with `create-strait` for `@strait/ts` 0.7.

## Run locally

```bash
bun install
export STRAIT_SIGNING_SECRET=...
bun run dev
```

## Deploy

Hono runs on Bun, Node, Cloudflare Workers, Deno and AWS Lambda: see <https://hono.dev/docs/getting-started/basic> for yours.

Then register the jobs with Strait, once per deploy:

```bash
export STRAIT_API_URL=https://api.strait.dev
export STRAIT_API_KEY=...            # an API key of the project
export STRAIT_HANDLER_URL=https://<your-domain>/api/strait
bun run register
```

Each job is registered at the handler URL with `?strait_job=<slug>`. The same code a second time changes nothing.

## Code version

Set `STRAIT_CODE_VERSION` to the build you deploy (such as the git commit) unless the host gives one. Without one, `serve()` reports a hash of the job definitions.

## Files

- `src/jobs.ts`: the jobs, made with `defineJob`, and the `jobs` list.
- `src/main.ts`: mounts `serve()` with the jobs.
- `scripts/register.ts`: registers the jobs after a deploy.
- `AGENTS.md`: how to work on this project, for coding agents.

## Docs

- Serve: <https://docs.strait.dev/sdk/typescript/serve>
- Jobs: <https://docs.strait.dev/sdk/typescript/jobs>
