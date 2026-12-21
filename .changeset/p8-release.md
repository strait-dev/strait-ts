---
"@strait/ts": minor
---

0.7.0 needs a Strait v2 server. Earlier versions speak v1 and are deprecated: move the server and the SDK together.

- Jobs: `defineJob({ slug, input }, handler)`, with an Effect Schema or any Standard Schema passed directly.
- Durable workflows in code: `defineWorkflow` with `step.run`, `sleep`, `waitForEvent`, `invoke`, `all`, `race`,
  `select`, `patched` and `defer`, and declared errors from `defineError`. The old step list is `definePipeline`.
- `serve({ jobs, workflows })`: one fetch handler for every host, reading `STRAIT_SIGNING_SECRET`.
- `createWorker({ queues, slots, jobs, workflows })` on worker protocol 1.0.
- A REST client made from the v2 OpenAPI file, `@strait/ts/testing` for offline tests, and `@strait/ts/effect` for
  Effect code.
- The package ships `AGENTS.md`, the guides in `docs/`, `llms.txt` and `llms-full.txt` for coding agents.

Every change and how to move: `docs/migrate-0.7.md`.
