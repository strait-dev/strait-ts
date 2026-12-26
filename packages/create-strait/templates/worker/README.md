# Strait worker

A long-lived process that runs jobs of [Strait](https://strait.dev). It connects to Strait and gets its runs over that
connection, so it needs no public URL. Made with `create-strait`. Runs on Node 22.18 or later, and on Bun.

## Start

```bash
npm install
npm test
```

The tests run the job on a real worker with Strait in memory. They need no account and no key.

## Connect to Strait

Copy `.env.example` to `.env` and fill it in. The worker does not start without `STRAIT_API_KEY`, a key with the
`workers:connect` scope. Set `STRAIT_WORKER_ADDR` to the worker gateway of your server, `localhost:50051` for a local
one. Add `STRAIT_API_URL`, the URL of the server, such as `http://localhost:8080`. Always set it: Strait is
self-hosted, and the default is not a server you can use. Then:

```bash
npm run register
npm run dev
```

`register` tells Strait about the jobs and their settings. `dev` connects the worker and starts it again when a file
changes. Ctrl-C lets the runs in flight end first.

## Deploy

1. Put this project on a host that keeps a process running, with `STRAIT_API_KEY`, `STRAIT_WORKER_ADDR` and
   `STRAIT_API_URL` in its environment. Start it with `npm start`. Give it at least 35 seconds to stop: it lets the runs in flight end.
2. Run `npm run register` after each deploy. The same code a second time changes nothing.

## Code version

Strait keeps apart the builds of your code by their code version. Set `STRAIT_CODE_VERSION` to the build you deploy, such as the git commit, unless the host gives its commit (`RENDER_GIT_COMMIT`, `RAILWAY_GIT_COMMIT_SHA`, `GITHUB_SHA`, ...). Without either, it is a hash of the job definitions, which does not change when only the code inside a job does.

## Files

- `src/jobs.ts`: the jobs and their settings.
- `src/app.ts`: the list of everything this project runs.
- `src/main.ts`: the worker.
- `test/`: the tests.
- `scripts/register.ts`: registers the app with Strait.
- `AGENTS.md`: how to work on this project, for coding agents.

## Docs

They come with the package, so they fit the version that is installed. The site is <https://docs.strait.dev>.

- Jobs: `node_modules/@strait/ts/docs/authoring.md`
- Worker: `node_modules/@strait/ts/docs/worker.md`
