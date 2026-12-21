# Strait Worker

A long-lived worker of `@strait/ts` 0.7: it holds one gRPC stream to the Strait worker gateway and runs the jobs
of `src/jobs.ts`. Made with `create-strait`.

## Run

```bash
bun install
export STRAIT_API_KEY=...                  # an API key with the workers:connect scope
export STRAIT_WORKER_ADDR=grpc.strait.dev:443
export STRAIT_CODE_VERSION=$(git rev-parse HEAD)
bun run dev
```

The worker registers its jobs, gets their runs pushed to it and reports the results. `Ctrl-C` lets the runs in
flight finish, then stops.

## Code version

Set `STRAIT_CODE_VERSION` to the build you run, such as the git commit, unless your host gives one
(`GITHUB_SHA`, `RENDER_GIT_COMMIT`, `RAILWAY_GIT_COMMIT_SHA`, ...). Without either, the version is a hash of the job
definitions (slugs and schemas), which stays the same when only the code inside a job changes, so two different
builds could report one version.

## Files

- `src/jobs.ts`: the jobs, made with `defineJob`, and the `jobs` list.
- `src/main.ts`: `createWorker({ jobs })`, started and drained on `SIGTERM`.
- `AGENTS.md`: how to work on this project, for coding agents.

## Docs

- Worker: <https://docs.strait.dev/sdk/typescript/worker>
