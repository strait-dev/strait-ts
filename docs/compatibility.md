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
| 0.7.0 | 1.0 | 1.0 | `59240787e6ab` |
<!-- compatibility:end -->

The source of this table is `compatibility.json`. `bun run check:compat` fails when it disagrees with the code (the
protocol versions the worker and `serve()` speak), with `contracts/pin.json`, with the contracts test data, or with
this page; `bun run check:compat --write` writes the table above.

## Code versions

A deploy has a code version: `sha256:` and the hex of `.strait/bundle.json`, the file `writeBundle()` from
`@strait/ts/node` writes in the build. The same code writes the same file, so it has the same version; a change to a
job or a workflow definition gives a new one. `STRAIT_CODE_VERSION`, or the `codeVersion` option of `serve()` and
`createWorker()`, sets it instead.

When Strait calls a deploy for a code version it no longer runs, the deploy answers `version_gone` with the version it
runs: `serve()` as a 410 refusal, a worker as the `version_gone` outcome. Strait then moves the run to the version that
answered or holds it, as the workflow's `version_gone_policy` (`move_on` or `hold`) says.
