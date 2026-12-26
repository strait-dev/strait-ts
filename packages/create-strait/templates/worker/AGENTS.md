# AGENTS.md

This project runs jobs of Strait with `@strait/ts` 0.8. It is a worker: a process that holds a connection to Strait and runs the jobs Strait sends. It has no public URL.

## Commands

| Command             | What it does                                                                                              |
| ------------------- | --------------------------------------------------------------------------------------------------------- |
| `npm install`       | Installs the packages.                                                                                    |
| `npm test`          | Runs the tests. No server, key or network.                                                                |
| `npm run typecheck` | Checks the types.                                                                                         |
| `npm run dev`       | Starts the worker, and again when a file changes. Needs `STRAIT_API_KEY` in `.env`.                       |
| `npm run register`  | Tells Strait about the jobs and their settings. It changes the Strait project, so run it only when asked to. |

Before you say that work is done, `npm run typecheck` and `npm test` must pass.

## Layout

- `src/jobs.ts`: the jobs, made with `defineJob`, with their settings.
- `src/app.ts`: `defineApp`, the list of everything this project runs.
- `src/main.ts`: the worker. It reads `src/app.ts`, so a new job or workflow needs no change here.
- `test/`: one test or more for each job, with `testJob` and `node:test`.

## Add a job

1. In `src/jobs.ts`, export a `defineJob({ slug, input, output }, async (input, ctx) => ...)`. A slug has lowercase letters, digits and dashes. `input` and `output` are Zod schemas.
2. Add it to `jobs` in `src/app.ts`.
3. Add a test in `test/`: `const result = await testJob(myJob, input)`, then check `result.status` and `result.output`.

## Rules

- Import a file with its extension, `./jobs.ts`: the code runs as it is, without a build. For the same reason write no `enum` and no `namespace`.
- A job can run more than once, since a failed attempt is tried again. Give `ctx.idempotencyKey` to each service that you call.
- Pass `ctx.signal` to `fetch`: it aborts when the attempt must end.
- For a failure that must not be tried again, throw an error of `defineError("card_declined", { retry: false })`.
- Retries, timeouts, concurrency and schedules are options of `defineJob`. `npm run register` sends them to Strait.
- A job does not wait. To sleep, or to wait for an event or for another job, write a workflow with `defineWorkflow`, add it to `workflows` in `src/app.ts` and test it with `testWorkflow`.

## Environment

`.env.example` has them. Never print or commit the key or the secret.

| Variable              | Who reads it                                                                                      |
| --------------------- | ------------------------------------------------------------------------------------------------- |
| `STRAIT_API_KEY`      | The worker and `npm run register`. A key with the `workers:connect` scope.                        |
| `STRAIT_WORKER_ADDR`  | The worker: the gateway of your server, `localhost:50051` for a local one.                        |
| `STRAIT_API_URL`      | Always set it: the URL of your Strait server, such as `http://localhost:8080`.                    |
| `STRAIT_CODE_VERSION` | The build you deploy. Not needed when the host gives its git commit, such as `RENDER_GIT_COMMIT`. |

## More

`node_modules/@strait/ts/AGENTS.md` has every task with code, and `node_modules/@strait/ts/docs/` has the guides.
