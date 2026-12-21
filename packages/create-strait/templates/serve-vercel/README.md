# Strait Serve on Vercel

A Next.js App Router app that answers Strait at `POST /api/strait`. Made with `create-strait` for `@strait/ts` 0.7.

## Run locally

```bash
bun install
export STRAIT_SIGNING_SECRET=...
bun run dev
```

## Deploy

`vercel deploy`. Set `STRAIT_SIGNING_SECRET` as an environment variable of the project.

Then register the jobs with Strait, once per deploy:

```bash
export STRAIT_API_URL=https://api.strait.dev
export STRAIT_API_KEY=...            # an API key of the project
export STRAIT_HANDLER_URL=https://<your-domain>/api/strait
bun run register
```

Each job is registered at the handler URL with `?strait_job=<slug>`. The same code a second time changes nothing.

## Code version

On Vercel the code version is the git commit of the deploy (`VERCEL_GIT_COMMIT_SHA`) and the URL of the build is `VERCEL_URL`: nothing to set.

## Files

- `src/jobs.ts`: the jobs, made with `defineJob`, and the `jobs` list.
- `app/api/strait/route.ts`: mounts `serve()` with the jobs.
- `scripts/register.ts`: registers the jobs after a deploy.
- `AGENTS.md`: how to work on this project, for coding agents.

## Docs

- Serve: <https://docs.strait.dev/sdk/typescript/serve>
- Jobs: <https://docs.strait.dev/sdk/typescript/jobs>
