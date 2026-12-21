---
"@strait/ts": minor
---

The code version is what the running code reports, and `serve()` answers the describe call.

- One rule on `serve()`, every runtime and the worker: the `codeVersion` option, else `STRAIT_CODE_VERSION`, else
  the host's git commit (`VERCEL_GIT_COMMIT_SHA`, `CF_PAGES_COMMIT_SHA`, `RENDER_GIT_COMMIT`,
  `RAILWAY_GIT_COMMIT_SHA`, `COMMIT_REF`, `GITHUB_SHA`), else `sha256:` and the hex of the canonical JSON of the job
  and workflow definitions. No file system is needed, so edge runtimes get it too.
- `resolveCodeVersion()` (Promise in `@strait/ts`, Effect in `@strait/ts/effect`) gives it; `register()`,
  `registerFromEnv()` and `writeBundle()` use it when no `codeVersion` is given.
- Breaking: the hash of `.strait/bundle.json` is no longer the default code version. `readCodeVersion()` and
  `bundleCodeVersionFor()` are gone from `@strait/ts/node`; use `resolveCodeVersion()`.
- `serve()` answers Strait's signed describe call (`X-Strait-Call: describe`, run id `dsc_<ulid>`) with
  `{ protocol, sdk, code_version, url, workflows, jobs }`; unsigned is 401. New options: `workflows`, `url` (the
  per-build URL, else `VERCEL_URL`, `CF_PAGES_URL`, `DEPLOY_URL` or `RENDER_EXTERNAL_URL`) and `env` (the variables
  to read; `toCloudflareHandler` passes the Worker's `env`).
