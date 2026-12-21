# AGENTS.md

How to work on this project. It is a worker of `@strait/ts` 0.7: a long-lived process that holds a gRPC stream to
Strait and runs the runs of its jobs. It has no public URL.

## Layout

- `src/jobs.ts`: every job, made with `defineJob(spec, run)` from `@strait/ts`, and the `jobs` list.
- `src/main.ts`: `createWorker({ jobs, queues, slots })`, `start()`, `drain()` on `SIGTERM`.

## Add a job

1. In `src/jobs.ts`, add `export const myJob = defineJob({ slug: "my-job", input: z.object({ ... }) }, async (input, ctx) => ...)`. A slug is lowercase letters, digits and dashes. `input` and `output` take any Standard Schema (zod, valibot, arktype) or an Effect `Schema`.
2. Add it to the `jobs` list: the worker registers the slugs when it connects.
3. Run `bun run typecheck`, then restart the worker.

In `run`, `ctx` has `runId`, `attempt`, a `signal` that aborts when the run is canceled or times out, and the run API: `ctx.log`, `ctx.checkpoint`, `ctx.progress`, `ctx.heartbeat` and more. For a failure that must not be retried, throw an error that carries `[DeclaredErrorTypeId]: { type: "card_declined", retry: false }` (`DeclaredErrorTypeId` from `@strait/ts/worker`).

## Environment

| Variable              | What                                                                                                                                                                                                                                                                             |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `STRAIT_API_KEY`      | An API key with the `workers:connect` scope. Never print it or commit it.                                                                                                                                                                                                        |
| `STRAIT_WORKER_ADDR`  | The worker gateway, such as `grpc.strait.dev:443`, or `localhost:50051` for a local server.                                                                                                                                                                                      |
| `STRAIT_CODE_VERSION` | The build you run, such as the git commit. Set it unless the host gives its commit (`GITHUB_SHA`, `RENDER_GIT_COMMIT`, `RAILWAY_GIT_COMMIT_SHA`, ...): without either, the version is a hash of the job definitions, which does not change when only the code inside a job does. |

## Check your work

- `bun run typecheck` must pass.
- The SDK's README ships in `node_modules/@strait/ts/README.md`, and the types carry TSDoc with an example for every export.
