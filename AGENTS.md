# AGENTS.md

This file is the operating guide for contributors and AI agents working on this repository.

**Read this document before making any change.**
If instructions conflict, use this priority order:
1. Direct user request
2. Repository conventions in this file
3. Existing code patterns
4. Personal preference

---

## 0) What is Strait

Strait is an open-source orchestration platform for agentic workflows. Engineering and AI teams define, schedule, and observe jobs, workflows, and DAGs from a single Go binary backed by Postgres. The platform ships observability, real-time streaming, cost tracking, and AI agents as core primitives — not bolt-ons.

- **Website**: https://strait.dev/
- **Documentation**: https://docs.strait.dev/introduction
- **API reference**: https://api.strait.dev/reference/openapi.json

### Ecosystem

| Component | Language | Repository |
|-----------|----------|------------|
| **Platform** (server) | Go | [strait-dev/strait](https://github.com/strait-dev/strait) |
| **CLI** (55+ commands) | Go | [strait-dev/cli](https://github.com/strait-dev/cli) |
| **MCP server** | TypeScript / Effect | [strait-dev/mcp](https://github.com/strait-dev/mcp) |
| **TypeScript SDK** (this repo) | TypeScript / Effect | [strait-dev/strait-ts](https://github.com/strait-dev/strait-ts) |
| **Python SDK** | Python 3.11+ | [strait-dev/strait-python](https://github.com/strait-dev/strait-python) |
| **Go SDK** | Go | [strait-dev/strait-go](https://github.com/strait-dev/strait-go) |
| **Ruby SDK** | Ruby 3.1+ | [strait-dev/strait-ruby](https://github.com/strait-dev/strait-ruby) |
| **Rust SDK** | Rust | [strait-dev/strait-rust](https://github.com/strait-dev/strait-rust) |
| **Docs** | MDX | [strait-dev/docs](https://github.com/strait-dev/docs) |
| **Homebrew tap** | - | [strait-dev/homebrew-tap](https://github.com/strait-dev/homebrew-tap) |

### CLI installation

```bash
brew install strait-dev/tap/strait
```

---

## 1) What this project is

- **Project**: Strait TypeScript SDK
- **Package**: `@strait/ts`
- **Language**: TypeScript (strict mode)
- **Runtime**: Bun (test runner, scripts) / Node.js (consumers)
- **Compiler**: tsgo (`@typescript/native-preview`)
- **Linter**: Biome + ultracite
- **Purpose**: Official TypeScript SDK for the Strait job orchestration platform

### What the SDK provides

1. **Generated typed client** — 273 operations across 31 API domains, generated from the live OpenAPI spec. Every endpoint is fully typed: path params, query params, headers, request body, and response body.
2. **Effect-based HTTP internals** — The transport layer uses Effect for error handling, schema validation, and tracing. Errors are `Schema.TaggedError` instances with `_tag` discriminators for precise pattern matching.
3. **Promise consumer API** — Every Effect operation has a Promise-based equivalent so consumers never need to import Effect. `createClient()` exposes both `.operations` (Effect) and `.operationsPromise` (Promise) surfaces.
4. **High-level API** — Generated named functions (`client.createJob(...)`, `client.jobs.create(...)`), with Result variants for non-GET mutations (`client.createJobResult(...)`).
5. **Authoring DSL** — `defineJob`, `defineWorkflow`, `defineDag`, `defineAgent` — schema-backed payload validation, lifecycle hooks, and typed step builders.
6. **Composition helpers** — `withRetry`, `waitForRun`, `subscribeToRun`, `paginate`, `withIdempotency`, `createCircuitBreaker`, deployment orchestrators, cost budgeting, checkpoint/resume.
7. **Serve handler** — `createServeHandler()` receives webhooks from the Strait API, verifies the timestamped HMAC (`${timestamp}.${body}`, 5-minute replay window), matches job slugs, and calls `job.run()`. Platform adapters live under `@strait/ts/serve/{vercel,cloudflare,lambda,netlify,express}`.
7a. **Worker package** — `@strait/ts/worker` exposes `createWorker(...)`, a long-lived bidi-streaming gRPC client against `WorkerService.StreamTasks`. Handles registration, heartbeats, exponential-backoff reconnect, drain on SIGTERM, and per-task `RunContext` scoped by the assignment's `run_token_jwt`. The transport is pluggable so the SDK does not require a codegen dependency.
7b. **Execution mode** — `defineJob({ executionMode: "http" | "worker" })` selects the transport; if omitted it is derived from whether `endpointUrl` is set. The same field exists on `defineWorkflow` and `defineAgent`.
8. **Schema adapters** — A `SchemaAdapter` interface bridges Zod, Effect Schema, Valibot, ArkType, or your own validator. Standard Schema v1 objects are auto-detected.
9. **Branded ID types** — `RunId`, `JobId`, `WorkflowId`, etc. with compile-time safety so you can't swap them by accident.
10. **Status types** — `RunStatus`, `WorkflowRunStatus`, `StepRunStatus`, `isTerminalRunStatus()` from the main entry — no XState dependency. XState machines live in `@strait/ts/fsm`.
11. **AI SDK v6 integration** — `withStrait(model, ctx)` wraps any LanguageModel with Strait middleware. Provider middleware, tool generation, agent helpers.
12. **React hooks** — `@strait/react` pairs TanStack Query v5 for data hooks with SSE for real-time hooks.
13. **Node.js config** — Config file discovery (`strait.json`), env loading, webhook HMAC verification, `createClientFromEnv()`, `createClientFromConfigFile()`.
14. **Testing utilities** — `createRecordingFetch()` / `createReplayFetch()` for deterministic replay, `createMockClient()` for unit tests.

---

## 2) Architecture

### 2.1 Layer diagram

```
Consumer code
    |
    v
+------------------------------------------------------+
|  createClient() / createPromiseClient()              |  src/client.ts
|  Returns: StraitClient (BaseClient + HighLevelAPI)   |
+------------------------------------------------------+
    |                           |
    v                           v
+-------------------+   +---------------------------+
| Low-level API     |   | High-level API            |  src/high-level/generated.ts
| .operations       |   | .createJob()              |
| .operationsPromise|   | .jobs.create()            |
| .domains          |   | .createJobResult()        |
| .domainsPromise   |   | .jobs.createResult()      |
+-------------------+   +---------------------------+
    |                           |
    v                           v
+------------------------------------------------------+
|  Domain bindings (generated)                         |  src/domains/generated.ts
|  invokeOperation() -> resolvePath + request()        |
|  Each call wrapped in Effect.withSpan for tracing    |
+------------------------------------------------------+
    |
    v
+------------------------------------------------------+
|  HTTP Client                                         |  src/internal/http/client.ts
|  request() — Effect.gen with:                       |
|    - Schema encode/decode (request + response)       |
|    - Auth header injection                           |
|    - AbortSignal + timeout                           |
|    - Error mapping (status -> tagged error)          |
|    - Trace span: HttpClient.request                  |
+------------------------------------------------------+
    |
    v
+------------------------------------------------------+
|  Runtime + Config                                    |  src/runtime.ts, src/config.ts
|  StraitRuntimeTag (Context.Tag)                      |
|  Config validation via Effect Schema                 |
|  FetchLike abstraction for testability               |
+------------------------------------------------------+
    |
    v
  fetch()  (global, custom, or mock)
```

### 2.2 Request lifecycle

When a consumer calls `client.createJob({ body: { ... } })`:

1. **High-level dispatch** (`high-level/generated.ts`) — The named function maps to an operation ID (`postV1Jobs`) and calls `promiseOperations[operationId](input)`.
2. **Runtime binding** (`client.ts`) — `provideRuntime()` injects the `StraitRuntimeTag` (config + fetch) into the Effect.
3. **Path resolution** (`domains/generated.ts`) — `resolvePath()` replaces `{jobID}` tokens in the URL template using `pathParams`.
4. **Schema encoding** (`internal/http/client.ts`) — If a request schema exists (generated from OpenAPI), the body is encoded via `Schema.encodeSync`.
5. **HTTP fetch** — Headers are built (Authorization, Content-Type, defaults), body is serialized, and `fetch()` is called with a combined AbortSignal (user signal + timeout).
6. **Error mapping** — Non-success status codes are mapped via `mapHttpError()` to typed errors (`NotFoundError`, `RateLimitedError`, etc.) using `Match.value`.
7. **Schema decoding** — The response body is parsed and validated against the generated response schema.
8. **Either unwrap** — `Effect.runPromise(Effect.either(...))` extracts the result, throwing the typed error on failure (preserving `instanceof` checks for consumers).

### 2.3 Code generation pipeline

The `scripts/generate-contracts.ts` script:

1. Fetches the live OpenAPI spec from `https://api.strait.dev/reference/openapi.json`
2. Parses all paths/operations into a normalized `GeneratedOperation` array
3. Generates three files:
   - **`contracts.ts`** — Operation metadata (id, tag, method, path, functionName, domainName, pathParamNames)
   - **`schema.ts`** — Effect `Schema.Struct` definitions for request/response bodies
   - **`operations.ts`** — TypeScript types for path params, query params, and header params

These generated files drive the entire type system: the domain bindings, high-level API, and all type maps are derived from them at compile time using mapped types and conditional types.

### 2.4 Dual API surface

The SDK exposes two parallel API surfaces from a single codebase:

| Surface | Import | Returns | Error handling |
|---------|--------|---------|----------------|
| **Effect API** | `client.operations.*` / `client.domains.*` | `Effect.Effect<A, StraitSdkError, never>` | `catchTag`, `catchTags` |
| **Promise API** | `client.operationsPromise.*` / `client.domainsPromise.*` | `Promise<A>` | `try/catch`, `instanceof` |
| **High-level** | `client.createJob(...)` / `client.jobs.create(...)` | `Promise<A>` | `try/catch`, `instanceof` |
| **Result** | `client.createJobResult(...)` / `client.jobs.createResult(...)` | `Promise<SdkResult<A>>` | `.ok`, `.error`, `.match()` |

All four surfaces call the same underlying Effect pipeline. The Promise/Result variants use `Effect.either` + `Effect.runPromise` to preserve typed errors through the `instanceof` chain.

### 2.5 Error architecture

All errors extend `Schema.TaggedError` (not `Data.TaggedError`) for serialization support. Each error carries a `_tag` discriminator and structured context fields.

```
StraitSdkError (union)
  |-- TransportError        network/fetch failures
  |-- DecodeError           schema encode/decode failures
  |-- ValidationError       config/input validation
  |-- UnauthorizedError     401 | 403
  |-- NotFoundError         404
  |-- ConflictError         409
  |-- RateLimitedError      429
  |-- ApiError              all other HTTP errors
  |-- TimeoutError          polling timeout (waitForRun)
  |-- DagValidationError    DAG cycle/ref errors
  |-- CostBudgetExceededError  agent cost budget
```

HTTP status codes are mapped via `Match.value()` in `mapHttpError()` for exhaustive pattern matching. Config validation uses `Effect.catchTag("ParseError", ...)` to convert Effect Schema parse errors into SDK `ValidationError` instances.

### 2.6 Schema adapter system

The authoring DSL (`defineJob`, `defineWorkflow`, etc.) accepts any validation library through the `SchemaAdapter<T>` interface:

```
SchemaInput<T>  (what users pass)
    |
    |-- SchemaAdapter<T>      (explicit adapter)
    |     |-- zodSchema(z.object({...}))
    |     |-- effectSchema(Schema.Struct({...}))
    |     |-- standardSchema(schema)
    |     |-- customSchema(parseFn)
    |
    |-- StandardSchemaV1<T>   (auto-detected)
          Zod 3.24+, Valibot 1.0+, ArkType 2.0+
          -> auto-wrapped via standardSchema()
```

`resolveSchema()` in `src/authoring/utils.ts` handles detection: if the input has `kind` + `parse` it's already an adapter; if it has `~standard` with `version: 1` it's auto-wrapped.

### 2.7 Authoring DSL flow

```
defineJob({ schema, run, ... })
    |
    |-- resolveSchema() -> SchemaAdapter
    |-- toRegistrationBody() -> snake_case API payload
    |-- register(client) -> POST /v1/jobs
    |-- trigger(client, input) -> validate + POST /v1/jobs/{id}/trigger
    |-- triggerResult() -> SdkResult wrapper
    |-- triggerAndWait() -> trigger + waitForRun polling
    |-- batchTrigger() -> POST /v1/jobs/{id}/trigger/bulk
    |-- run(payload, ctx) -> local execution handler
```

`defineWorkflow` follows the same pattern but adds step definitions (via the `step` builder) and DAG validation (Kahn's topological sort).

`defineAgent` wraps `defineJob` with agent-specific defaults: cost tracking via `accumulatedCostMicrousd`, iteration counting, automatic checkpointing, and a `strait.kind: agent` tag.

### 2.8 Composition module internals

The composition helpers (`withRetry`, `waitForRun`, etc.) use Effect internally while exposing Promise APIs:

- **`retry.ts`** — Uses `Schedule.exponential`, `Schedule.jittered`, `Schedule.whileInput` for backoff. Surfaces errors via `Effect.either` to preserve `instanceof` for consumers.
- **`wait.ts`** — Recursive `Effect.gen` polling loop with `Effect.sleep` for delays and `Effect.fail` for timeout. Aborted signals are re-thrown as the original reason.
- **`cost-budget.ts`** — Mutable `CostTracker` with warning threshold and `CostBudgetExceededError`.
- **`result.ts`** — Pure discriminated union (`ok`/`err`) with `match`, `unwrap`, and `fromPromise`.
- **`paginate.ts`** — Async generator for cursor-based pagination across list endpoints.

### 2.9 Tracing and observability

The SDK instruments two levels of trace spans:

1. **`HttpClient.request`** — Every HTTP call, with `http.method`, `http.path`, and `http.status` attributes.
2. **`Operation.{operationId}`** — Every domain operation, with `method` and `path` attributes.

These spans are created via `Effect.withSpan` and `Effect.annotateCurrentSpan`, compatible with any OpenTelemetry-based tracing backend when consumers provide a tracer layer.

### 2.10 FSM state machines

Three XState v5 machines mirror the server-side state transitions:

- **`runMachine`** — Job run lifecycle: `delayed -> queued -> dequeued -> executing -> completed/failed/timed_out/crashed/...`
- **`workflowRunMachine`** — Workflow run lifecycle: `pending -> running -> paused -> completed/failed/...`
- **`stepRunMachine`** — Step run lifecycle: `pending -> waiting -> running -> completed/failed/skipped/canceled`

Helper functions `canTransitionRun(from, event)` and `isTerminalRunStatus(status)` allow consumers to validate transitions client-side before making API calls.

### 2.11 AI SDK v6 integration

The `@strait/ts/ai` subpath export provides:

- **`createStraitProvider(ctx, options)`** — Language model middleware that intercepts AI SDK v6 calls to report token usage, log tool calls, and stream chunks to the Strait API.
- **`createStraitTools(ctx, options)`** — Generates AI-callable tools (checkpoint, spawn, saveOutput, waitForEvent, state, complete) that map directly to RunContext methods.
- **`createStraitAgent(ctx, options)`** — Combines provider middleware + tools into a `ToolLoopAgent` ready for use with `ai.generateText`.

### 2.12 Node.js config loading

The `@strait/ts/node` subpath export provides config discovery:

1. **`findStraitConfigFile()`** — Searches for `strait.json`, `strait.config.ts`, `.mts`, `.js`, `.mjs`, `.cjs` in order.
2. **`loadStraitConfig()`** — Loads and validates the config file, applies env var overrides (`STRAIT_BASE_URL`, `STRAIT_API_KEY`, `STRAIT_AUTH_TYPE`, `STRAIT_TIMEOUT_MS`).
3. **`createClientFromConfigFile()`** — Combines discovery + loading + client creation.
4. **`createClientFromEnv()`** — Creates a client from environment variables only (no config file).

`strait.json` is the recommended format. `strait.config.ts` is deprecated.

---

## 3) Repository map (how to navigate)

```
src/
  client.ts                  Main createClient() entry point
  config.ts                  Config schema (Effect Schema), auth modes, Match-based helpers
  runtime.ts                 Effect runtime layer (Context.Tag), config validation
  errors.ts                  Tagged error hierarchy (Schema.TaggedError + Match)
  index.ts                   Root barrel export

  internal/
    http/
      client.ts              HTTP request pipeline (Effect.gen + withSpan tracing)
      types.ts               HttpMethod, HttpRequestOptions
    contracts/_generated/
      contracts.ts           Generated operation metadata from OpenAPI (273 operations)
    schema/_generated/
      schema.ts              Generated Effect schemas for request/response bodies
    types/_generated/
      operations.ts          Generated TypeScript types for path/query/header params

  domains/
    generated.ts             invokeOperation() + operations/domains maps + withSpan tracing
    index.ts                 Named domain re-exports (jobs, runs, workflows, etc.)

  high-level/
    generated.ts             Generated high-level Promise API + Result variants

  composition/
    retry.ts                 withRetry (Effect Schedule internals, Promise surface)
    wait.ts                  waitForRun (Effect polling loop, Promise surface)
    paginate.ts              Cursor-based async generator
    result.ts                SdkResult discriminated union (ok/err/fromPromise)
    idempotency.ts           withIdempotency header helper
    deployments.ts           Deployment orchestration (create/finalize/promote/rollback)
    cost-budget.ts           CostTracker for agent budget enforcement
    checkpoint-resume.ts     Checkpoint/resume wrapper for long-running jobs
    trigger-and-wait.ts      Compose trigger + waitForRun
    index.ts                 Barrel export

  authoring/
    job.ts                   defineJob + RunContext type + lifecycle hooks
    workflow.ts              defineWorkflow + step conversion + DAG validation
    dag.ts                   defineDag (workflow wrapper branded as DAG)
    agent.ts                 defineAgent (job wrapper with cost/iteration tracking)
    steps.ts                 Step builder (job, approval, subWorkflow, waitForEvent, sleep, ai)
    event.ts                 defineEvent for typed external events
    dag-validation.ts        Kahn's algorithm topological sort + cycle detection
    types.ts                 SchemaAdapter, SchemaInput, TriggerResult, FutureLocalExecutorHooks
    utils.ts                 resolveSchema, requireProjectId, extractEntityId
    run-context.ts           createRunContext from low-level SDK client
    test-client.ts           createTestContext with in-memory recording
    create-run-context-from-client.ts  createRunContextFromClient convenience wrapper
    index.ts                 Barrel export

  schema-adapters/
    zod.ts                   zodSchema() adapter
    effect.ts                effectSchema() adapter
    standard.ts              standardSchema() + isStandardSchema() + auto-detection
    custom.ts                customSchema() adapter
    index.ts                 Barrel export

  fsm/
    run-machine.ts           XState v5 job run state machine
    workflow-run-machine.ts  XState v5 workflow run state machine
    step-run-machine.ts      XState v5 step run state machine
    index.ts                 Re-exports + canTransitionRun + isTerminalRunStatus

  ai/
    provider.ts              AI SDK v6 language model middleware
    tools.ts                 AI-callable tool generation from RunContext
    agent.ts                 ToolLoopAgent factory
    types.ts                 StraitProviderOptions
    index.ts                 Barrel export

  node/
    config.ts                Config file discovery, env loading, createClientFromEnv
    index.ts                 Re-export

scripts/
  generate-contracts.ts      OpenAPI spec fetcher and code generator

test/                        390+ tests using Bun test runner
```

---

## 4) Documentation reading protocol (mandatory)

Before implementation, read code intentionally instead of guessing.

### 4.1 Read by change type

- **Client / HTTP behavior**: `src/client.ts`, `src/runtime.ts`, `src/internal/http/client.ts`
- **Generated contracts**: `src/internal/contracts/_generated/contracts.ts`, `scripts/generate-contracts.ts`
- **Domain operations**: `src/domains/index.ts`, `src/domains/generated.ts`
- **Authoring DSL**: `src/authoring/` (start with `job.ts`, `workflow.ts`, `types.ts`)
- **Composition helpers**: `src/composition/` (start with `index.ts`)
- **Schema validation**: `src/schema-adapters/`, `src/authoring/utils.ts`
- **AI integration**: `src/ai/` (start with `index.ts`, `provider.ts`)
- **FSM machines**: `src/fsm/` (start with `index.ts`)
- **Node.js config**: `src/node/config.ts`
- **Error handling**: `src/errors.ts`

### 4.2 Clarification rule (mandatory)

**If you have any unresolved questions before implementing a plan, always ask the user and wait for feedback before proceeding.**

Do not continue with assumptions that can change API surface, types, or user-facing semantics.

---

## 5) Engineering rules (non-negotiable)

1. **Effect for internal plumbing**
   - Use Effect for runtime validation, error handling, HTTP client internals, and tracing.
   - All errors must use `Schema.TaggedError` (not `Data.TaggedError`).
   - Use `Effect.catchTag`/`Effect.catchTags` for error handling (never `catchAll` or `mapError`).
   - Use `Match.value` with `Match.exhaustive` or `Match.orElse` instead of `switch` statements.
   - Wrap key code paths with `Effect.withSpan` or `Effect.fn` for observability.
   - Expose Promise-based APIs to consumers via `Effect.either` + `Effect.runPromise`.

2. **Generated files are read-only**
   - Never edit files in `_generated/` directories by hand.
   - Use `bun run generate:contracts` to regenerate from the live OpenAPI spec.

3. **Readonly types**
   - Use `readonly` on all type fields and function parameters.

4. **Schema adapter pattern**
   - All schema libraries go through the `SchemaAdapter` interface.
   - Never couple authoring DSL to a specific validation library.

5. **Domain exports must match contracts**
   - When new domains are added via code generation, update `src/domains/index.ts`.

6. **Testing style**
   - Use Bun's test runner (`bun test`).
   - Use mock `FetchLike` implementations for HTTP tests.
   - Use `createTestContext()` for testing job/workflow handlers.

7. **No emojis**
   - In code, comments, logs, docs, commits, PR text.

8. **TSDoc on all exports**
   - Every exported function, type, and class must have a TSDoc comment.
   - Include `@param`, `@returns`, and `@example` where useful.

---

## 6) Local setup and commands

### 6.1 Install dependencies

```bash
bun install
```

### 6.2 Run all checks

```bash
bun run run-all    # format + lint + typecheck
bun test           # 390+ tests
```

### 6.3 Individual commands

```bash
bun run typecheck          # tsgo --noEmit
bun run lint               # biome lint
bun run build              # tsgo -p tsconfig.build.json (emits to dist/)
bun test                   # run all tests
bun run generate:contracts # regenerate from live OpenAPI spec
```

---

## 7) Validation commands (before proposing merge)

```bash
bun run typecheck
bun run lint
bun test
bun run build
```

All four must pass before any merge.

---

## 8) Code generation protocol

The `scripts/generate-contracts.ts` script:

1. Fetches the OpenAPI spec from `https://api.strait.dev/reference/openapi.json`
2. Parses all paths/operations
3. Generates three files:
   - `src/internal/contracts/_generated/contracts.ts` — operation metadata
   - `src/internal/schema/_generated/schema.ts` — Effect schemas
   - `src/internal/types/_generated/operations.ts` — TypeScript types

After regenerating:
1. Check if new domains were added and update `src/domains/index.ts`
2. Run `bun run typecheck` to catch type errors from schema changes
3. Run `bun test` to catch test failures from response schema changes
4. Update tests if mock responses no longer match new schemas

---

## 9) Workflow for implementing changes

1. Understand request and constraints.
2. Read relevant source files and nearest code paths.
3. If ambiguous, ask user and wait.
4. Share a concise implementation plan for non-trivial work.
5. Implement minimal targeted change.
6. Add/update tests (mandatory for new functionality and bug fixes).
7. Run validations and report results.

Keep scope narrow: one logical change per PR.

---

## 10) DOs and DON'Ts

### DO
- Do confirm assumptions when requirements are ambiguous.
- Do follow existing module boundaries and naming patterns.
- Do keep changes small, focused, and reversible.
- Do add tests for every new functionality.
- Do include regression tests for bug fixes.
- Do maintain backward compatibility unless user requests breakage.
- Do update `src/domains/index.ts` when new domains are generated.
- Do update `llms.txt` when SDK surface changes significantly.

### DON'T
- Don't guess API contracts, schema shapes, or type intent.
- Don't make unrelated refactors in the same PR.
- Don't ship new behavior without tests.
- Don't bypass failing tests/lint without explicit user approval.
- Don't edit files in `_generated/` directories by hand.
- Don't mark work as complete without validation evidence.

---

## 11) Commit and PR conventions

### 11.1 Conventional Commits (mandatory)

Every commit must follow Conventional Commits. No exceptions.

```text
type(scope): short summary
```

Examples:
- `feat(authoring): add defineAgent with cost tracking`
- `fix(client): prevent double schema validation on retry`
- `docs: update llms.txt with new domains`
- `test(composition): add regression for retry jitter`

Allowed types:
- `feat`, `fix`, `docs`, `test`, `refactor`, `perf`, `build`, `ci`, `chore`, `revert`

Rules:
1. lowercase type/scope
2. imperative summary
3. include scope when useful
4. use `!` for breaking changes and explain in body
5. avoid vague messages (`update`, `misc`, `fix stuff`)
6. **never** add "Co-Authored-By" lines to commit messages
7. **never** add AI attribution of any kind to commit messages or PR descriptions

### 11.2 PR expectations (quality bar)

Every PR description should include:
- **Summary**: what this PR does in plain language
- **Why**: context/problem and motivation
- **What changed**: key implementation points
- **Validation**: exact commands run + outcomes
- **Testing impact**: what tests were added/updated

### 11.3 PR description DON'Ts

- Don't omit **why** the change is needed.
- Don't paste generic text that could apply to any PR.
- Don't claim validation without listing commands/results.
- **Never** add "Generated with Claude Code" or any AI attribution to PR descriptions.

---

## 12) Consistency checklists

### 12.1 SDK surface consistency

- [ ] Generated contracts match live OpenAPI spec
- [ ] `src/domains/index.ts` exports all generated domains
- [ ] High-level functions exist for all operations
- [ ] Result variants exist for all mutating operations
- [ ] `llms.txt` reflects current SDK surface

### 12.2 Testing expectations by change type

- Client/HTTP logic -> mock fetch tests
- Authoring DSL -> unit tests with schema validation
- Composition helpers -> unit tests with edge cases
- Code generation -> `generated-naming.test.ts` alignment checks
- Bug fix -> regression test

---

## 13) Security guardrails

- Never commit credentials/secrets/tokens.
- Auth tokens come from environment variables only, never from config files.
- Preserve the `FetchLike` abstraction for testability.
- Keep AbortSignal support in HTTP client and composition helpers.

---

## 14) Definition of done

A change is done only when all apply:

1. Code compiles (`bun run typecheck`)
2. Lint passes (`bun run lint`)
3. All tests pass (`bun test`)
4. Build succeeds (`bun run build`)
5. Docs/contracts updated for surface changes
6. Summary provided: what changed, why, and how validated

---

When in doubt, prefer established project patterns over novelty, ask clarifying questions early, and keep changes explicit and verifiable.
