# AGENTS.md

How to work on this project. It is a `serve()` handler of `@strait/ts` 0.7: Strait calls it over HTTPS to run jobs.

## Layout

- `src/jobs.ts`: every job, made with `defineJob(spec, run)` from `@strait/ts`, and the `jobs` list.
- `app/api/strait/route.ts`: `serve({ jobs })` mounted at `POST /api/strait`. Do not parse the body before `serve()` sees it: the signature covers the exact bytes.
- `scripts/register.ts`: `register(client, { url, jobs })` after a deploy.

## Add a job

1. In `src/jobs.ts`, add `export const myJob = defineJob({ slug: "my-job", input: z.object({ ... }), output: z.object({ ... }) }, async (input, ctx) => ...)`. A slug is lowercase letters, digits and dashes. `input` and `output` take any Standard Schema (zod, valibot, arktype) or an Effect `Schema`.
2. Add it to the `jobs` list. `serve()` routes by `?strait_job=<slug>`.
3. Run `bun run typecheck`, then deploy and `bun run register`.

In `run`, `ctx` has `runId`, `attempt`, a `signal` that aborts at the deadline, and the run API: `ctx.log`, `ctx.checkpoint`, `ctx.progress`, `ctx.chunk` (text a UI reads live), `ctx.spawn` and more. For a failure that must not be retried, throw an error that carries `[DeclaredErrorTypeId]: { type: "card_declined", retry: false }` (`DeclaredErrorTypeId` from `@strait/ts/serve`).

## Environment

| Variable                                                 | Where              | What                                                                                          |
| -------------------------------------------------------- | ------------------ | --------------------------------------------------------------------------------------------- |
| `STRAIT_SIGNING_SECRET`                                  | the handler        | Checks the signature of each call. `serve()` refuses to start without it outside development. |
| `STRAIT_CODE_VERSION`                                    | the handler        | The build you deploy. Not needed on Vercel: the commit is read from `VERCEL_GIT_COMMIT_SHA`.  |
| `STRAIT_API_URL`, `STRAIT_API_KEY`, `STRAIT_HANDLER_URL` | `bun run register` | Where to register, with which key, and the public URL of the handler.                         |

Never print `STRAIT_API_KEY` or `STRAIT_SIGNING_SECRET`, and never commit them.

## Check your work

- `bun run typecheck` must pass.
- The SDK's README ships in `node_modules/@strait/ts/README.md`, and the types carry TSDoc with an example for every export.
