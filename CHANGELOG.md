# @strait/ts

## 0.7.2

### Patch changes

- A canceled call on a worker keeps its slot until its code returns, so a handler or a step that does not follow its
  signal no longer runs next to more calls than `slots`. Code that never returns holds the slot until the process ends:
  follow `ctx.signal`. A step whose function had not started when the cancel came does not start.

## 0.7.1

### Patch changes

- A save that Strait refuses now says what Strait said: the run ends with its message, the field it names, its
  details and the request id after the code, for example
  `Strait refused the save: bad_request (has exactly one of ms, until, event and invoke; field steps[0].wait; request req_7)`.
  Before, it said only the code.

- After the gateway asks a worker to wait (`retry_after_ms`, as with `quota_exceeded`), the worker waits that long plus
  up to the reconnect jitter (25% by default), never less, so workers refused at once do not all connect again at once.

- Error texts match the server: `enqueue_throttled` is the project's enqueue rate, `run_cost_cap_exceeded` has a fix
  (the project's `max_reported_cost_per_run_microusd` setting), and `strait.value_limit` says the limit, 200 values or
  500 MB per run.

## 0.7.0

### Minor changes

- 0.7.0 needs a Strait v2 server. Earlier versions speak v1 and are deprecated: move the server and the SDK together.

  - Jobs: `defineJob({ slug, input }, handler)`, with an Effect Schema or any Standard Schema passed directly.
  - Durable workflows in code: `defineWorkflow` with `step.run`, `sleep`, `waitForEvent`, `invoke`, `all`, `race`,
    `select`, `patched` and `defer`, and declared errors from `defineError`. The old step list is `definePipeline`.
  - `serve({ jobs, workflows })`: one fetch handler for every host, reading `STRAIT_SIGNING_SECRET`.
  - `createWorker({ queues, slots, jobs, workflows })` on worker protocol 1.0.
  - A REST client made from the v2 OpenAPI file, `@strait/ts/testing` for offline tests, and `@strait/ts/effect` for
    Effect code.
  - The package ships `AGENTS.md`, the guides in `docs/`, `llms.txt` and `llms-full.txt` for coding agents.

  Every change and how to move: `docs/migrate-0.7.md`.

- The code version is what the running code reports, and `serve()` answers the describe call.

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

- `@strait/ts` is Promise-only and `@strait/ts/effect` is the Effect API.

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

- Registration and code versions.

  - `syncJobs`, `registerWorkflows` and `register` (Promise in `@strait/ts`, Effect in `@strait/ts/effect`)
    register a `serve()` handler: each job on `/v2/jobs` at the handler URL with `?strait_job=<slug>` and the
    JSON Schema of its input and output, created, updated or left alone, and the workflows and code version on
    `POST /v2/workflows/register`. The same code a second time writes nothing.
  - `writeBundle()` from `@strait/ts/node` writes `.strait/bundle.json`, the file the CLI imports, and gives the
    code version of the build.
  - `serve({ codeVersion })` and the worker answer a workflow call for another code version with `version_gone`
    and the version they run.
  - The JSON Schema of a job's input and output comes from an Effect Schema or any Standard Schema that
    implements Standard JSON Schema (`toSchemaAdapter(...).toJsonSchema()`).
  - `@strait/ts/node` reads the v2 environment (`readStraitEnv`, `createClientFromEnv`, `registerFromEnv`).
    Breaking: `strait.json` support is gone with `findStraitConfigFile`, `loadStraitConfig` and
    `createClientFromConfigFile`.
  - `compatibility.json` and `docs/compatibility.md` list the protocol versions of each release;
    `bun run check:compat` checks them.

- The REST client, the job runtime and pipelines on strait v2.

  - `createClient({ baseUrl, apiKey, timeoutMs?, retry?, headers?, fetch? })`
    is generated from the pinned `contracts/openapi.json`: 331 operations in
    35 domains, request and response types in the `Api` namespace. Methods
    reject with one `StraitError` whose `code` is stable and whose message
    says the fix. The API key is never printed.
  - Retries: 429 always, after `Retry-After`; 503 and network errors only for
    reads and calls with an `Idempotency-Key`. An operation that takes a key
    gets one when none is given, the same on every retry.
  - `client.paginate`, `client.waitForRun`, `client.triggerAndWait` and
    `client.subscribe` replace the composition helpers.
  - `defineJob({ slug, input, output? }, handler)` returns a job that is both
    a `ServeJob` for `serve()` and a `WorkerJob` for `createWorker()`. The handler's `ctx` calls `/v2/sdk/runs/{run_id}/...` with the
    run token: logs and annotations as batched events, progress, heartbeats
    every 30 seconds, checkpoints, outputs, run data (`ctx.data`), job memory,
    spawn, continue, waitForEvent, cost and chunks. `claim_lost` and
    `run_ended` end the attempt: the call rejects, `ctx.signal` aborts, and
    nothing more is sent.
  - `definePipeline` and `registerPipeline` create pipelines on
    `/v2/pipelines`.
  - Removed: `@strait/ts/admin`, the v1 domains and high-level API, middleware,
    request dedup, the circuit breaker, Result variants, `createMockClient`,
    `withRetry`, `withIdempotency`, the cost tracker, checkpoint resume, the
    deployment helpers, trace propagation on REST calls, and the v1
    `TaskRunError`, `SignatureError` and `ReplayWindowError` classes.
  - `STRAIT_API_URL` is read before `STRAIT_BASE_URL`.

- `serve()` and the verifier for strait v2 job calls.

  - `serve({ jobs, secret?, apiUrl? })` from `@strait/ts/serve` is a Web
    `(Request) => Promise<Response>` handler. It replaces
    `createServeHandler`. Next.js, Vercel Edge, Netlify, Bun, Deno and Hono
    mount it directly, so `@strait/ts/serve/{vercel,netlify,hono,bun}` are
    removed.
  - Signatures follow v2: `X-Strait-Signature: v1=<hex>` over
    `timestamp.run_id.body`, 300 seconds either way, one secret or a list,
    WebCrypto only. `verifyRequest(request, secret)` checks a request
    outside `serve()`.
  - Jobs route by `?strait_job=<slug>` in the endpoint URL, then `X-Job-Id`.
  - Large output is uploaded as a value ref; declared errors answer as
    `application/vnd.strait.error+json`.
  - New `@strait/ts/serve/next-pages`; the Fastify adapter is now
    `toFastifyPlugin`.

- `@strait/ts/testing`: a test engine for workflows and jobs, offline and in milliseconds.

  - `testWorkflow(workflow, { input, journal, now, codeVersion, retry })` runs a workflow on the production core against
    Strait in memory, with a clock that moves only when the test says so. The handle has `drive()`, `advance(by?)`,
    `sendEvent(event, payload?)`, `resolveInvoke(step, result)`, `crash(at?)`, `replaceCode(workflow)`, `journal()` and
    `outcome()`. Retries, failed calls, code that no longer fits the journal and cleanup runs follow the rules of the
    server.
  - `testJob(job, input, options?)` runs one attempt of a job on an in-memory run API and lists every call it made.
  - `TestEngineError` has stable codes: `strait.test_no_wait`, `strait.test_not_json`, `strait.test_invalid_journal`,
    `strait.test_invalid_option`, `strait.test_not_a_workflow` and `strait.test_runaway`.
  - Fix: an event filter of `step.waitForEvent` sends its values as text, as Strait's filter takes them: a number or a
    boolean as its text, and `null` as a field that is null or absent. Before, such a filter ended the run with
    `strait.protocol_error`.
  - The HTTP recorder of `@strait/ts/node` records `metadata.sdkVersion` from the package, and a replay that runs out
    or does not match rejects with a `StraitError` of code `strait.replay_exhausted` or `strait.replay_mismatch`
    (new in `SDK_ERROR_CODES`). A `saveToFile` that cannot write rejects with `strait.invalid_input`.

- Move to Effect 4.2.1 (pinned exactly), TypeScript 7.1 through `@effect/tsgo`, and tsdown. The package is ESM only and
  needs Node 22 or later.

  Removed: `defineWorkflow`, `defineDag`, the DAG `step` builders and `validateDag` (`definePipeline` replaces them),
  `defineAgent`, `createStraitTools` and `createStraitAgent` from `@strait/ts/ai`, the admin outbox calls,
  `DagValidationError`, and the `@strait/ts/fsm` and `@strait/ts/testing` entries. `createRecordingFetch` and
  `createReplayFetch` move to `@strait/ts/node`. `xstate` and `@standard-schema/spec` are no longer dependencies.

- Typed tools: `defineTool({ name, input, output, describe?, hiddenFields?, timeoutMs? }, fn)` from `@strait/ts/worker`
  takes any Standard Schema library or an Effect `Schema`. `createWorker({ tools, codeVersion })` checks the catalog at
  start with the gateway's rules (`tool_catalog_invalid`), sends it after `connected` with the input's JSON Schema from
  Standard JSON Schema, checks each call's input before the function and its output after, and aborts at the tool's
  timeout. The schema adapters now build on Standard Schema: `toJsonSchema()` comes through Standard JSON Schema,
  `effectSchema` gives a JSON Schema by default, and `StandardSchemaValidationError` is a tagged error that keeps `issues`.

- The worker speaks worker protocol 1.0. `createWorker({ jobs, queues, slots })` reads `STRAIT_API_KEY` and
  `STRAIT_WORKER_ADDR`, waits for `connected`, sends credits, the tool catalog, heartbeats and token refreshes, echoes the
  claim generation, sends declared errors and failure reasons, moves output over 1 MiB by reference and cancels by
  assignment. A bad key or a protocol version the gateway refuses stops it with a typed `WorkerError`; `closed` reports it.
  The stubs are regenerated with protoc-gen-es 2 from `contracts/`. Removed: `@strait/ts/worker/transport`,
  `createDispatcher`, `drainTasks`, `computeBackoffMs`, `transportFactory`, `clientFactory` and the `tracing` hooks.

- Workflow schemas: `defineWorkflow({ name, input, output, errors })`, and an Effect Schema in every schema slot.

  - `input` and `output` of `defineWorkflow` are optional schemas, in both flavors and in the test engine. The input is
    checked at the start of each call, before any step; an input that does not fit ends the run with
    `strait.invalid_input`, never tried again, naming the field in `data.field`. The output is checked before the run
    completes; one that does not fit ends it with `strait.invalid_output`. The types of the code come from the schemas,
    and `InputOf` and `OutputOf` of such a workflow are what a caller sends and gets (the encoded side).
  - The JSON Schema of `input` is the workflow's `input_schema` in registration and in the describe answer; the JSON
    Schema of `output` is its `result_schema` in the describe answer. Both count in the code version hash.
    `register`, `registerWorkflows` and `resolveCodeVersion` take workflows of `defineWorkflow` as `serve()` does, so
    they send and hash what `serve()` reports.
  - Every schema slot of the workflow API takes an Effect Schema as it is, or any Standard Schema, as `defineJob` does:
    `input`, `output`, the `data` of `defineError`, and the `schema` of `step.run`, `step.waitForEvent` and an event
    wait of `step.select`. An Effect Schema encodes what the code gives before it is saved or sent and decodes what
    comes back. A value in a schema slot that is not a schema is refused with `strait.invalid_step`.
  - `@strait/ts/effect`: the error channel of a step names `UndeclaredError` (a `WorkflowError` whose `_tag` is
    `"WorkflowError"`), so a declared error stays in the error union next to the errors of other steps and of other
    branches of `step.all`, and `Effect.catchTag` takes it. A `WorkflowError` has the `_tag` `"WorkflowError"` at run
    time.
  - `step.patched(id)` with the id of a step of the same branch, or a step named as a patch id, is refused with
    `strait.invalid_step` before anything is saved, instead of giving both one step key and ending the run
    `code_changed`. Journals saved before stay valid.

- Code-first workflows on workflow protocol 1.0.

  - `defineWorkflow({ name, errors }, async (input, step) => ...)` from `@strait/ts`, and the same with code that is an
    `Effect` from `@strait/ts/effect`. Steps: `run`, `sleep`, `sleepUntil`, `waitForEvent`, `invoke`, `all`, `race`,
    `select`, `patched` and `defer`. A step in the journal gives its saved result and does not run again; results are
    what JSON makes of them, and results over the inline limit go by reference, checked by SHA-256.
  - `defineError(type, { data, retry })` declares an error: one class with `_tag` equal to its type, thrown and caught
    with `instanceof` in Promise code and failed and caught with `Effect.catchTag` in Effect code. Any other error of a
    step is a `WorkflowError`.
  - `serve({ workflows, codeVersion })` runs workflow calls: it checks the signature, the headers against the body, the
    protocol version, the call, a claim that came before, the workflow and the code version, and answers with the
    outcome. `createWorker({ workflows })` runs them on the worker stream, with saves as `step_save`.
  - A call of another protocol version is refused with `protocol_unsupported`; a save that Strait answers with
    `upgrade_required` ends the call failed and says to update `@strait/ts`.
  - `ServeConfigError` has the codes `strait.duplicate_workflow` and `strait.unreadable_environment`.

### Patch changes

- The server contracts (v2 OpenAPI, worker proto, workflow and worker protocol files, protocol test data, signing vectors and
  the `strait.json` schema) are pinned in `contracts/` to one strait commit, with `bun run check:contracts` as the drift
  check. `proto/.proto-sync.json` and `check:proto` are gone.
