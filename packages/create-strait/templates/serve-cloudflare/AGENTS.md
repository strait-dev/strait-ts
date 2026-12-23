# AGENTS.md

This project runs jobs of Strait with `@strait/ts` 0.8. It is a `serve()` handler: Strait calls `POST /api/strait` over HTTPS to run a job.

## Commands

| Command                                  | What it does                                                                                                          |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `npm install`                            | Installs the packages.                                                                                                |
| `npm test`                               | Runs the tests. No server, key or network.                                                                            |
| `npm run typecheck`                      | Checks the types.                                                                                                     |
| `npm run dev`                            | Starts the handler on port 8787. It does not end by itself. Needs no secret.                                          |
| `npm run call -- <slug> <input as JSON>` | Calls a job of that server and prints the status and the output.                                                      |
| `npm run register`                       | Tells Strait about the jobs, their settings and the URL. It changes the Strait project, so run it only when asked to. |

Before you say that work is done, `npm run typecheck` and `npm test` must pass.

## Layout

- `src/jobs.ts`: the jobs, made with `defineJob`, with their settings.
- `src/app.ts`: `defineApp`, the list of everything this project runs.
- `src/main.ts`: the handler. It reads `src/app.ts`, so a new job or workflow needs no change here.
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
- Do not read or parse the body before `serve()`: the signature covers its exact bytes.
- The secrets of a Worker are bindings, not `process.env`. `src/` has the types of Workers, `scripts/` and `test/` those of Node.

## Environment

`.env.example` has them. Never print or commit the key or the secret.

| Variable                | Who reads it                                                                                           |
| ----------------------- | ------------------------------------------------------------------------------------------------------ |
| `STRAIT_SIGNING_SECRET` | The handler checks each call with it, and `npm run register` gives it to Strait. Needed in production. |
| `STRAIT_API_KEY`        | `npm run register`.                                                                                    |
| `STRAIT_HANDLER_URL`    | `npm run register`: the public URL of the handler.                                                     |
| `STRAIT_API_URL`        | Only when Strait is not at `https://api.strait.dev`.                                                   |
| `STRAIT_CODE_VERSION`   | The build you deploy. Set it with each deploy.                                                         |

## More

`node_modules/@strait/ts/AGENTS.md` has every task with code, and `node_modules/@strait/ts/docs/` has the guides.
