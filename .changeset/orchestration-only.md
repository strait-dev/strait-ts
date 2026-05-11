---
"@strait/ts": major
---

Orchestration-only release. Strait no longer runs customer code on managed compute — your handlers run on your own infrastructure via either an HTTPS push (`@strait/ts/serve`) or a long-lived bidirectional gRPC stream (`@strait/ts/worker`).

### Breaking

- **`endpointUrl` is now optional** on `defineJob`, `defineWorkflow`, and `defineAgent`. A new `executionMode: "http" | "worker"` field selects the transport; if omitted, it is derived from whether `endpointUrl` is set.
- **HMAC scheme changed.** `createServeHandler` now expects an `X-Strait-Timestamp` header and signs `${timestamp}.${body}`. Requests outside a 5-minute replay window are rejected with `ReplayWindowError`. Use `verifyWebhookSignatureWithTimestamp` from `@strait/ts/node` if you sign manually.
- **Managed-mode fields removed.** `machine_preset`, `region`, `preferred_regions` (jobs), and `resource_class` (workflow steps) are gone from authoring options and registration bodies.
- **Domains removed.** `client.regions` and `client.cliAuth` are deleted along with the corresponding generated operations and schemas. The codegen script (`scripts/generate-contracts.ts`) prunes them from upstream OpenAPI until the server publishes the new spec.
- **`src/serve.ts` moved** to `src/serve/index.ts`. The package export `@strait/ts/serve` is unchanged.

### New

- **`@strait/ts/worker`** — `createWorker({ workerId, queues, slotsTotal, jobs, transportFactory, clientFactory })` returns a long-lived bidi-stream client against `WorkerService.StreamTasks`. Includes registration, heartbeats, exponential-backoff reconnect, and `drain()` for SIGTERM-aware shutdown. Each task assignment carries a `run_token_jwt` that the dispatcher uses to build a per-run scoped client for `RunContext` (`ctx.checkpoint`, `ctx.heartbeat`, `ctx.memory`, etc).
- **`@strait/ts/serve/{vercel,cloudflare,lambda,netlify,express}`** — five thin platform adapters that wrap `createServeHandler`. Each converts the host's native request/response into the SDK's `ServeRequest`/`ServeResponse` shape.
- **`createServeHandler({ clientFactory })`** — when the webhook body carries `run_token_jwt`, the handler builds a per-run `StraitClient` via your factory and threads it into `RunContext`. Symmetric to worker mode.
- **`client.workers`** — a new `WorkersService` with `list`, `get`, `disconnect`, and `listTasks`. Both Effect and Promise surfaces, mirroring the rest of the SDK.
- **`SignatureError` and `ReplayWindowError`** are now part of the `StraitSdkError` union, so `Effect.catchTag` works as expected.

### Internal

- `proto/worker/v1/worker.proto` is vendored from the server repo for users who want native protobuf-es message classes via `bun run generate:proto`. The SDK itself ships hand-typed wire types so consumers do not pay for a codegen dependency unless they opt in.
