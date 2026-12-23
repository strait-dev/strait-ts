# Architecture

The `@strait/ts` SDK is layered. From consumer code down to the wire:

```
Consumer code
    |
    v
createClient() / createPromiseClient()             src/client.ts
    |
    v
Low-level API (.operations, .domains)              src/domains/generated.ts
High-level API (.createJob, .jobs.create, …)       src/high-level/generated.ts
    |
    v
HTTP request pipeline (Effect.gen + withSpan)      src/internal/http/client.ts
    |   Schema encode → auth header → fetch →
    |   error map → schema decode
    v
Runtime + Config (StraitRuntimeTag, FetchLike)     src/runtime.ts, src/config.ts
    |
    v
fetch() — global, custom, or mock
```

## Request lifecycle

`client.createJob({ body })` →
1. High-level dispatch maps to operation id `postV1Jobs`.
2. `provideRuntime()` injects `StraitRuntimeTag` (config + fetch).
3. `resolvePath()` substitutes `{jobID}`-style tokens.
4. Generated `Schema.Struct` encodes the body.
5. `fetch()` runs with combined `AbortSignal` (user + timeout).
6. Non-success status codes map via `Match.value` to typed errors.
7. Response body is decoded against the generated response schema.
8. `Effect.runPromise(Effect.either(...))` unwraps; typed errors flow
   through `instanceof` for consumers.

## Code generation pipeline

`scripts/generate-contracts.ts` fetches
`https://api.strait.dev/reference/openapi.json` and emits three files:

| File | Purpose |
| -- | -- |
| `src/internal/contracts/_generated/contracts.ts` | Operation metadata (id, tag, method, path, functionName, domainName, pathParamNames). |
| `src/internal/schema/_generated/schema.ts` | Effect `Schema.Struct` per operation request/response. |
| `src/internal/types/_generated/operations.ts` | TypeScript types for path/query/header params. |

These three drive the entire type system via mapped/conditional types.
See [`docs/contracts.md`](./contracts.md) for the regen workflow.

## Dual API surface

| Surface | Returns | Errors |
| -- | -- | -- |
| `client.operations.*` | `Effect.Effect<A, StraitSdkError>` | `catchTag`, `catchTags` |
| `client.operationsPromise.*` | `Promise<A>` | `try/catch`, `instanceof` |
| `client.createJob(...)` | `Promise<A>` | `try/catch`, `instanceof` |
| `client.createJobResult(...)` | `Promise<SdkResult<A>>` | `.ok`, `.error`, `.match()` |

All four surfaces share the same Effect pipeline; the Promise/Result
variants use `Effect.result` + `Effect.runPromise` to preserve typed
errors through `instanceof`.

## Errors

`StraitSdkError` is a tagged union (`Schema.TaggedError`):

```
TransportError      DecodeError            ValidationError
UnauthorizedError   NotFoundError          ConflictError
RateLimitedError    ApiError               TimeoutError
CostBudgetExceededError
```

`mapHttpError(status)` uses `Match.value` for exhaustive coverage.

## Tracing

Two span levels are emitted via `Effect.withSpan`:

- `HttpClient.request` — every HTTP call (`http.method`, `http.path`, `http.status`).
- `Operation.{operationId}` — every domain operation (`method`, `path`).

Worker-side spans are opt-in; see [`docs/worker.md`](./worker.md).

## Subpath layout

```
@strait/ts                 Root: createClient, defineJob, defineWorkflow, defineTool, serve, register, errors, ids
@strait/ts/api             The types of the REST API
@strait/ts/node            writeBundle, resolveCodeVersion, readStraitEnv, registerFromEnv, createRecordingFetch / createReplayFetch
@strait/ts/ai              AI SDK middleware (withStrait, createStraitProvider)
@strait/ts/otel            OpenTelemetry helpers
@strait/ts/serve           serve(): Web handler for job calls; verifyRequest
@strait/ts/serve/{cloudflare,lambda,express,next-pages,
                  fastify,sveltekit}
                           Adapters for hosts without Web Request
@strait/ts/browser-route   createBrowserRoute(): the route that the hooks of @strait/react call
@strait/ts/worker          createWorker on worker protocol 1.0
```
