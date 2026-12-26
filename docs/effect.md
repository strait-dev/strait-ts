# How we write Effect

The SDK is Effect inside, end to end. Everything that can be Effect is Effect. Promises exist only in the Promise API
adapter at the edge (`@strait/ts`) and in the host adapters of `serve`, which receive the host's request object.
`@strait/ts/effect` gives the same names as Effects.

## The two entries

`@strait/ts` is the Promise API. Every function returns a Promise, and no declaration it ships names an Effect
type: a user of it never imports `effect`. `@strait/ts/effect` has the same names returning Effects, and the ports as
services with layers:

| `@strait/ts` | `@strait/ts/effect` |
| -- | -- |
| `createClient(options)`, a `StraitClient` of Promises | `makeClient(options)`, a `Client`; the `StraitClient` service built by `clientLayer(options)` |
| `client.trigger(definition, input)`, a run with `output()`, `result()` and `messages()` | the same, with `output()` as an Effect that fails with the declared errors, and `messages` as a `Stream` |
| `defineJob(definition, async (input, ctx) => ...)` | `defineJob(definition, (input, ctx) => Effect)`, the same kind of job |
| `RunContext` and `Store` of Promises | `RunContext` and `Store` of Effects |
| `testJob` of `@strait/ts/testing` | the `RunApi` service, `httpRunApiLayer`, `makeHttpRunApi`, `makeMemoryRunApi`, `runJob`, `executeAttempt` |
| `StraitError` (an interface and its class) | `StraitError`, the `Schema.TaggedError`, so `Effect.catchTag("StraitError", ...)` works |
| an Effect Schema passed as `input` | the same; `effectSchema(schema, { toJsonSchema })` takes a JSON Schema of your own ([where it is sent](./schema-adapters.md#a-schema-of-your-own)) |
| code may throw any error | code may fail only with its declared `errors` and those of the SDK; another one does not compile |
| `defineWorkflow(options, async (input, step) => ...)`, steps of Promises | `defineWorkflow(options, (input, step) => Effect)`, steps of Effects, the same kind of workflow |
| a declared error thrown, caught with `instanceof` | the same class with `Effect.fail`, caught with `Effect.catchTag(type, ...)` |

How the root stays free of Effect types:

- A module the Promise entries reach exports no Effect-typed declaration. The Effect side of a module lives in a
  module of its own that only `@strait/ts/effect` and `@strait/ts/worker` reach: `client/layer.ts`,
  `client/run-promise.ts`, `job/bridge.ts`, `job/codec.ts`, `job/define-effect.ts`, `job/run-api-layer.ts`,
  `job/serve-call.ts`, and `client/_generated/effect-domains.ts` beside `domains.ts`. Plain types live in
  `client/types.ts`, `client/error-codes.ts`, `job/types.ts` and `standard-schema.ts`, which import nothing from
  Effect, as do `client/caller.ts`, `client/network-error.ts`, `client/path-value.ts` and `client/sse-parser.ts`. The
  last two and `browser-route/wire.ts` are built into `@strait/react` as well. `src/errors.ts` gives the Promise entry its error classes as plain interfaces.
- `tsdown.config.ts` treats a package import as free of side effects, so a declaration that tree-shaking drops
  takes its `import "effect"` with it.
- `test/parity/entries.test.ts` builds the package, walks the declaration files of every Promise entry and fails
  on any import of `effect` (SDK-117); it bundles the Promise entry and fails when an Effect-only helper is in the
  bundle (SDK-118).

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
`effect/crypto`, `effect/FileSystem`, `effect/Path`, `effect/PlatformError`, `effect/process`, `@effect/platform-bun`); any other unstable API
fails the check.

These places may step outside the rules, and all are named in `tsconfig.json`, not in comments. Tests may use Promises.
In `src/` they are:

- the Promise API adapter, which calls `Effect.runPromise` at the edge: `client/promise.ts`, `client/run-promise.ts`,
  `job/promise.ts`, `job/bridge.ts`, `job/define.ts`, `job/serve-call.ts`, `browser-route/index.ts`, and
  `workflow/authoring/promise.ts` with `declared.ts` and `workflow-error.ts` beside it;
- `ai/provider.ts`, which the AI SDK calls with Promises;
- the host adapters in `serve/<host>.ts`;
- `worker/run.ts`, which hears the signals of a worker's process and ends it;
- `node/node-fs.ts`, which provides `FileSystem` and `Path` on `node:fs/promises` (the SDK depends on no Effect platform
  package);
- `check-deploy/node.ts`, which prints, sets the exit code of the process and watches it from a thread.

`tsconfig.json` also has a legacy list of older test files that skip many rules. Never add an entry; new code follows
every rule.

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
import { Context, Effect, Layer, Schema } from "effect"

class RunNotFound extends Schema.TaggedError<RunNotFound, { readonly brand: unique symbol }>()("RunNotFound", {
  runId: Schema.String,
}) {}

const Run = Schema.Struct({ id: Schema.String, status: Schema.Literals(["queued", "completed"]) })

class Runs extends Context.Service<Runs, {
  readonly get: (runId: string) => Effect.Effect<typeof Run.Type, RunNotFound>
}>()("@strait/ts/workflow/ports/Runs") {}

const RunsInMemory = Layer.succeed(Runs, {
  get: (runId) => Effect.fail(RunNotFound.make({ runId })),
})
```

Time, retries and config come from Effect, so tests control them with `TestClock` and a `ConfigProvider`:

```ts
import { Clock, Config, Context, Effect, Schedule } from "effect"

class Runs extends Context.Service<Runs, {
  readonly get: (runId: string) => Effect.Effect<{ readonly id: string }>
}>()("@strait/ts/workflow/ports/Runs") {}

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

## Errors a user reads

An error is made inside a fiber, so its own stack shows Effect and not the user. `client/caller.ts` puts the line of the
user first, for every part of the SDK:

- A function of the Promise API takes `callerOf(itself)` before it awaits anything, and gives it to `runPromise` or
  `iterate` of `client/run-promise.ts`. Code that runs its Effects in another way calls `atCaller(error, caller)` on
  the error it rejects with. Pass `callerOf(...)` as an argument, in the function the user calls: Bun removes a function
  from the stack when it returns the result of another one.
- `printAsError(TheClass)`, in a static block of a `Schema.TaggedError` class, makes `console.error` print the stack and
  the cause. Effect prints only the fields.
- `networkReason(cause)` of `client/network-error.ts` says why the network failed. Do not put the text of a runtime's
  error in a message: it can hold the whole URL. Keep that error as `cause` through `causeWithout(cause, secrets)`.

A value that goes into the path of a request passes `pathProblem` of `client/path-value.ts` first.

## Effect 4 names

Effect 4 renamed much of Effect 3. When the `outdatedApi` diagnostic fires, use the name it gives. The common ones:
`Either` is `Result`, `Context.Tag` is `Context.Service`, `Schema.decodeUnknown` is `Schema.decodeUnknownEffect`,
`Schema.Literal(a, b)` is `Schema.Literals([a, b])`, `Schema.Union(a, b)` is `Schema.Union([a, b])`, and
`Effect.timeoutFail` is `Effect.timeoutOrElse`.
