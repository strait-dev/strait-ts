# How we write Effect

The SDK is Effect inside, end to end. Everything that can be Effect is Effect. Promises exist only in the Promise API
adapter at the edge (`@strait/ts`) and in the host adapters of `serve`, which receive the host's request object.
`@strait/ts/effect` gives the same names as Effects.

This page is for coding agents and people. The rule pages of [`Effect-TS/tsgo`](https://github.com/Effect-TS/tsgo)
explain each diagnostic.

## The rules

| Instead of | We use |
|---|---|
| `async` functions, `new Promise`, `try`/`catch` in core code | `Effect.fn` for every function that returns an Effect, `Effect.gen`, typed failures |
| `class X extends Error` | `Schema.TaggedError`, so errors are typed, encodable and match by `_tag` |
| `JSON.parse`, `JSON.stringify`, hand checks | `Schema` decode and encode, for every value that crosses a seam |
| `fetch` | `HttpClient` from `effect/http` |
| `node:crypto`, `crypto.subtle`, `crypto.randomUUID` | `effect/crypto`: `Mac`, `Digest`, `SecureRandom` |
| `Date.now`, `setTimeout`, `Math.random` | `Clock` and `DateTime`, `Effect.sleep` and `Schedule`, `Random` |
| `process.env` | `Config` |
| `console` | `Effect.log` and `Logger` |
| `AbortController` | `Effect.abortSignal`, fiber interruption |
| `Bun.*`, `node:fs`, `node:path`, `node:child_process` in scripts | `@effect/platform-bun`: `BunRuntime.runMain`, `FileSystem`, `Path`, `ChildProcess` |
| A module-level object with functions | A service (`Context.Service`) with a `Layer` for each adapter of a port |

## How it is enforced

`bun run typecheck` runs `effect-tsgo tsc`, TypeScript 7 with the Effect language service. Every Correctness,
Anti-pattern and Effect-native diagnostic is an error and fails the check; Style diagnostics are warnings. The settings are
in `tsconfig.json` under `plugins`.

Effect 4 marks some modules unstable. `allowedUnstableApis` in `tsconfig.json` names the ones we use (`effect/http`,
`effect/crypto`, `effect/FileSystem`, `effect/Path`, `effect/process`, `@effect/platform-bun`); any other unstable API
fails the check.

Two places may step outside the rules, and both are named in `tsconfig.json`, not in comments: the Promise API adapter
(it calls `Effect.runPromise` at the edge) and the host adapters in `src/serve/<host>.ts`.

`tsconfig.json` also has a legacy list: v1 files that later PRs rewrite. Each entry names the PR that removes it. Never add
an entry; new code follows every rule.

## Examples

An error, a schema and a function that returns an Effect:

```ts
import { Effect, Schema } from "effect"

class RunNotFound extends Schema.TaggedError<RunNotFound, { readonly brand: unique symbol }>()("RunNotFound", {
  runId: Schema.String,
}) {}

const Run = Schema.Struct({ id: Schema.String, status: Schema.Literals(["queued", "completed"]) })
const decodeRun = Schema.decodeUnknownEffect(Schema.fromJsonString(Run))

const loadRun = Effect.fn("loadRun")(function* (body: string) {
  const run = yield* decodeRun(body)
  if (run.status !== "completed") {
    return yield* RunNotFound.make({ runId: run.id })
  }
  return run
})
```

A port is a service; each adapter is a `Layer`:

```ts
import { Context, Effect, Layer } from "effect"

class Runs extends Context.Service<Runs, {
  readonly get: (runId: string) => Effect.Effect<typeof Run.Type, RunNotFound>
}>()("@strait/ts/workflow/ports/Runs") {}

const RunsInMemory = Layer.succeed(Runs, {
  get: (runId) => Effect.fail(RunNotFound.make({ runId })),
})
```

Time, retries and config come from Effect, so tests control them with `TestClock` and a `ConfigProvider`:

```ts
import { Clock, Config, Effect, Schedule } from "effect"

const baseUrl = Config.String("STRAIT_BASE_URL")

const poll = Effect.fn("poll")(function* (runId: string) {
  const runs = yield* Runs
  const started = yield* Clock.currentTimeMillis
  const run = yield* runs.get(runId).pipe(
    Effect.retry({ schedule: Schedule.exponential("100 millis"), times: 5 }),
  )
  yield* Effect.logDebug("polled", { ms: (yield* Clock.currentTimeMillis) - started })
  return run
})
```

A script runs on `@effect/platform-bun`:

```ts
import { BunRuntime, BunServices } from "@effect/platform-bun"
import { Effect, FileSystem } from "effect"

const main = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const pin = yield* fs.readFileString("contracts/pin.json")
  yield* Effect.log(pin)
})

BunRuntime.runMain(main.pipe(Effect.provide(BunServices.layer)))
```

## Effect 4 names

Effect 4 renamed much of Effect 3. When the `outdatedApi` diagnostic fires, use the name it gives. The common ones:
`Either` is `Result`, `Context.Tag` is `Context.Service`, `Schema.decodeUnknown` is `Schema.decodeUnknownEffect`,
`Schema.Literal(a, b)` is `Schema.Literals([a, b])`, `Schema.Union(a, b)` is `Schema.Union([a, b])`, and
`Effect.timeoutFail` is `Effect.timeoutOrElse`.
