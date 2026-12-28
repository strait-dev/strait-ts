# Compatibility

Each release of `@strait/ts` speaks one version of each protocol: the worker protocol (`contracts/proto/worker/v1`,
what `createWorker()` sends on its stream) and the workflow protocol (`contracts/protocol/workflow/v1`, what `serve()`
answers and what registration sends). The table lists only releases that were tested: each row names the strait commit
whose contracts (`contracts/pin.json`) the release was built and tested against.

A server says which protocol versions it accepts in `apps/strait/internal/workers/protocol/releases.json`. A worker
whose version the server no longer accepts stops with `upgrade_required` and the versions the server takes.

<!-- compatibility:start -->
| @strait/ts | Worker protocol | Workflow protocol | Server contracts (strait commit) |
|---|---|---|---|
| 0.8.4 | 1.0 | 1.0 | `2f6239e89a61` |
| 0.8.3 | 1.0 | 1.0 | `6e4ff3aed268` |
| 0.8.2 | 1.0 | 1.0 | `6e4ff3aed268` |
| 0.8.1 | 1.0 | 1.0 | `fad40ec836c6` |
| 0.8.0 | 1.0 | 1.0 | `fad40ec836c6` |
| 0.7.2 | 1.0 | 1.0 | `59240787e6ab` |
| 0.7.1 | 1.0 | 1.0 | `59240787e6ab` |
| 0.7.0 | 1.0 | 1.0 | `59240787e6ab` |
<!-- compatibility:end -->

The source of this table is `compatibility.json`. `bun run check:compat` fails when it disagrees with the code (the
protocol versions the worker and `serve()` speak), with `contracts/pin.json`, with the contracts test data, or with
this page; `bun run check:compat --write` writes the table above.

## Code versions

A deploy has a code version: what the running code reports, by one rule on `serve()`, every runtime and the worker.

1. The `codeVersion` option of `serve()`, `createWorker()`, `register()` or `resolveCodeVersion()` of
   `@strait/ts/node`.
2. `STRAIT_CODE_VERSION`.
3. The git commit the host gives, the first that is set: `VERCEL_GIT_COMMIT_SHA`, `CF_PAGES_COMMIT_SHA`,
   `RENDER_GIT_COMMIT`, `RAILWAY_GIT_COMMIT_SHA`, `COMMIT_REF`, `GITHUB_SHA`.
4. `sha256:` and the hex of the canonical JSON of the job and workflow definitions (each list sorted by slug, every
   object with its keys sorted, no spaces). The same code gives the same version; a change to a definition gives a
   new one. No file is read, so an edge runtime gets it too.

`serve()` reports it to Strait's signed describe call (`X-Strait-Call: describe`) with the per-build URL, the
workflows and the jobs; see [`serve.md`](./serve.md#the-describe-call). `.strait/bundle.json`, which `writeBundle()`
writes, is the file the CLI imports; the code version is not a hash of it.

When Strait calls a deploy for a code version it no longer runs, the deploy answers `version_gone` with the version it
runs: `serve()` as a 410 refusal, a worker as the `version_gone` outcome. Strait then moves the run to the version that
answered or holds it, as the workflow's `version_gone_policy` (`move_on` or `hold`) says.
