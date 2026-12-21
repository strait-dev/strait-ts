---
"@strait/ts": minor
---

Move to Effect 4.2.1 (pinned exactly), TypeScript 7.1 through `@effect/tsgo`, and tsdown. The package is ESM only and
needs Node 22 or later.

Removed: `defineWorkflow`, `defineDag`, the DAG `step` builders and `validateDag` (`definePipeline` replaces them),
`defineAgent`, `createStraitTools` and `createStraitAgent` from `@strait/ts/ai`, the admin outbox calls,
`DagValidationError`, and the `@strait/ts/fsm` and `@strait/ts/testing` entries. `createRecordingFetch` and
`createReplayFetch` move to `@strait/ts/node`. `xstate` and `@standard-schema/spec` are no longer dependencies.
