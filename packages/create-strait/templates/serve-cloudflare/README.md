# Strait on Cloudflare Workers

A Cloudflare Worker that runs jobs of [Strait](https://strait.dev). Strait calls it at `POST /api/strait`. Made with `create-strait`.
Needs Node 22.19 or later on your machine, for Wrangler.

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

1. Run `npm run deploy`, then give the Worker its secret: `npx wrangler secret put STRAIT_SIGNING_SECRET`. It answers no call before that. Give it `STRAIT_API_URL` too, as a variable in `wrangler.toml` under `[vars]`.
2. Tell Strait about the jobs, their settings and the URL. Do it after each deploy:

```bash
npm run register
```

The same code a second time changes nothing.

## Code version

Strait keeps apart the builds of your code by their code version. Set it with each deploy, such as `npx wrangler deploy --var STRAIT_CODE_VERSION:<git commit>`. Without it, it is a hash of the job definitions, which does not change when only the code inside a job does.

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
