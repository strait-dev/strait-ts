# Strait on Hono

A [Hono](https://hono.dev) app on Node that runs jobs of [Strait](https://strait.dev). Strait calls it at `POST /api/strait`. Made with `create-strait`.
Runs on Node 22.18 or later, and on Bun.

## Start

```bash
npm install
npm test
npm run dev
```

Then call the job from a second terminal, the way Strait does:

```bash
npm run call
```

It prints `200` and the output of the job. None of this needs an account or a secret: `npm run dev` accepts calls that
nobody signed. In production the handler needs `STRAIT_SIGNING_SECRET` and accepts only calls that Strait signed.

## Deploy

Copy `.env.example` to `.env` and fill it in. Add `STRAIT_API_URL`, the URL of your Strait server, such as
`http://localhost:8080` for a local one. Always set it: Strait is self-hosted, and the default is not a server you can
use. The signing secret is yours to make: 32 characters or more.

1. Put this project on a host that runs Node or Bun, behind HTTPS, with `STRAIT_SIGNING_SECRET` and `STRAIT_API_URL` in its environment. Start it with `npm start`. It listens on `PORT`, or 3000.
2. Tell Strait about the jobs, their settings and the URL. Do it after each deploy:

```bash
npm run register
```

The same code a second time changes nothing.

## Code version

Strait keeps apart the builds of your code by their code version. Set `STRAIT_CODE_VERSION` to the build you deploy, such as the git commit, unless the host gives its commit (`RENDER_GIT_COMMIT`, `RAILWAY_GIT_COMMIT_SHA`, `GITHUB_SHA`, ...). Without either, it is a hash of the job definitions, which does not change when only the code inside a job does.

## Files

- `src/jobs.ts`: the jobs and their settings.
- `src/app.ts`: the list of everything this project runs.
- `src/main.ts`: the handler.
- `test/`: the tests. They need no server and no network.
- `scripts/call.ts`: calls a job of the local server. `npm run call -- <slug> <input as JSON>` calls another one.
- `scripts/register.ts`: registers the app with Strait.
- `AGENTS.md`: how to work on this project, for coding agents.

## Docs

They come with the package, so they fit the version that is installed. The site is <https://docs.strait.dev>.

- Jobs: `node_modules/@strait/ts/docs/authoring.md`
- Serve: `node_modules/@strait/ts/docs/serve.md`
