---
"@strait/ts": minor
---

`@strait/ts` is Promise-only and `@strait/ts/effect` is the Effect API.

- No declaration of `@strait/ts`, `@strait/ts/serve` and the host, node, ai
  and otel entries imports `effect`: async users never import Effect, and
  the input schema type of a job is a local Standard Schema interface.
- `@strait/ts/effect` has the same names returning Effects: `makeClient`,
  the `StraitClient` service and `clientLayer`, `defineJob` with an Effect
  handler, the `RunApi` service and `httpRunApiLayer`, `runJob`,
  `executeAttempt`, `makeMemoryRunApi`, `effectSchema`, and `StraitError` as
  a `Schema.TaggedError`.
- Removed from `@strait/ts`: `effectSchema` (pass an Effect Schema as is,
  or import it from `@strait/ts/effect`).
- `JobContext` has `signed` and `apiUrl`. The run context of a `serve()` call
  calls `serve({ apiUrl })` before `STRAIT_API_URL`. A signed call that lost
  its `X-Run-Token` on the way fails its first run context call with the
  declared, non-retried error `strait.missing_run_token`, whose message says
  to forward the headers; before, its data went to an in-memory run API and
  vanished. Unsigned local calls keep the in-memory run API.
- `retry.attempts` is the number of retries after the first request:
  `attempts: 2` sends up to 3 requests.
- `bun run build` runs `check:docs`: every public export has TSDoc and an
  example, and every example compiles with tsgo.
