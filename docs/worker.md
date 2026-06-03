# Worker package

`@strait/ts/worker` provides a long-lived bidi-streaming gRPC client
against `WorkerService.StreamTasks`. It is the counterpart to the serve
handler: instead of receiving HTTPS push deliveries, the worker keeps
an outbound stream open and pulls task assignments off it.

## Lifecycle

```
createWorker(options)
   │
   ├── start()
   │     │
   │     ▼
   │   transportFactory() ──► WorkerTransport
   │     │
   │     ▼
   │   send(registration)  ──► server registers worker
   │     │
   │     ▼
   │   for await (msg of receive()):
   │     │   ├── task_assignment → dispatch() → run handler → send(task_result)
   │     │   ├── cancel_task     → controller.abort()
   │     │   └── ack             → no-op
   │     │
   │   on stream end → backoff → reconnect (loops)
   │
   ├── drain(timeoutMs) ──► await in-flight tasks, then close transport
   └── stop()           ──► immediate close
```

## Wiring

```ts
import { createWorker } from "@strait/ts/worker";
import { createConnectWorkerTransport } from "@strait/ts/worker/transport";
import { createClient } from "@strait/ts";

const worker = createWorker({
  workerId: "wkr_1",
  name: "billing-worker",
  queues: ["billing"],
  slotsTotal: 4,
  jobs: [chargeJob, refundJob],

  transportFactory: () =>
    createConnectWorkerTransport({
      baseUrl: "https://api.strait.dev",
      apiKey: process.env.STRAIT_API_KEY!,
    }),

  // Per-run JWT-scoped client used by RunContext (heartbeat, checkpoint, …).
  clientFactory: (jwt) => createClient({ apiKey: jwt }),
});

await worker.start();
process.on("SIGTERM", async () => {
  await worker.drain();
  await worker.stop();
});
```

## Reconnect

`computeBackoffMs(attempt, config)` produces exponential backoff with
jitter. Defaults: 250ms → 30s. Override via `backoff: { ... }` on
`createWorker`. Tests inject `sleep` and `onReconnect` to observe each
attempt deterministically.

## Drain

`drain(timeoutMs)` flips the loop's `stopped` flag, waits for in-flight
tasks (capped at `drainTimeoutMs`, default 30s), then closes the
transport. Pending assignments still sitting in the inbound queue are
dropped — the server re-dispatches them after the next heartbeat.

## Heartbeats

While the stream is open, the worker sends a heartbeat every
`heartbeatIntervalMs` (default 10s) carrying `slotsAvailable` and the
current Unix time. Set `heartbeatIntervalMs: null` to disable (mostly
useful in tests).

## OpenTelemetry hooks (opt-in)

Pass `tracing: { tracer, attributes }` on `createWorker` to emit spans
for the stream lifecycle, every dispatched task, and every reconnect
attempt:

```ts
import { trace } from "@opentelemetry/api";

createWorker({
  /* … */
  tracing: {
    tracer: trace.getTracer("my-service"),
    attributes: { "service.name": "billing-worker" },
  },
});
```

Span names:

- `strait.worker.stream` — one per `runOnce` iteration; attributes
  `worker.id`, `worker.name`.
- `strait.worker.task` — one per task; attributes `worker.run_id`,
  `worker.job_slug`, `worker.queue`. Sets status `error` and records
  the exception on throw.
- `strait.worker.reconnect` — one per reconnect attempt; attributes
  `worker.reconnect.attempt`, `worker.reconnect.delay_ms`.

`@opentelemetry/api` is an optional peer dep. The SDK only imports its
types; with no tracer the helper returns `fn()` directly — zero overhead.

## Lifecycle hooks

`createWorker` accepts observability hooks that never affect dispatch:

- `onError(error, ctx)` — raw cause of a preflight/execution failure (the wire
  `TaskResult` only carries a sanitized message).
- `onTaskResult(result)` — fires after each `TaskResult` is sent (success or
  failure). Useful for metrics, and lets tests await completion deterministically
  instead of sleeping.
- `onReconnect(attempt, delayMs)` / `onPermanentFailure(attempts)` — reconnect
  observability; with an injectable `sleep`, these make reconnect tests
  deterministic.

## Tracing

Beyond the opt-in span hooks below, the worker transport injects W3C trace
context (`traceparent`/`tracestate`/`baggage`) into the outbound gRPC stream at
connect time when `@opentelemetry/api` is installed and a span is active, so the
server can link its spans to the worker's trace. Disable with
`createConnectWorkerTransport({ ..., tracePropagation: false })`.

## Delivery correlation

Each `TaskAssignment` carries the server-assigned `assignmentId` and
`attempt`. The worker echoes both back on the `TaskResult` and on the
in-flight snapshot sent in the registration message on reconnect, so the
server can correlate at-least-once deliveries and reconcile in-flight work
after a stream drop. `ctx.attempt` inside a `run` handler reflects the
assignment's `attempt` (falling back to `1` for older servers that omit it).

## Keeping the proto in sync

The proto under `proto/worker/v1/worker.proto` is vendored from the server
repo and pinned in `proto/.proto-sync.json`. `bun run check:proto` verifies
the local copy matches the pinned hash. To detect when the upstream proto
has moved ahead of the vendored copy:

```bash
bun run check:proto --upstream-remote          # fetch + diff the default branch
bun run check:proto --upstream-remote --ref X  # diff a specific branch/sha
```

The remote check authenticates via `GITHUB_TOKEN`/`GH_TOKEN` or the `gh`
CLI (the server repo is private). Re-vendor on drift, regenerate stubs with
`bun run generate:proto`, and update `proto/.proto-sync.json`.

## Transport

`createConnectWorkerTransport` (in `@strait/ts/worker/transport`) wraps
`@bufbuild/protobuf` + `@connectrpc/connect-node` against the generated
`WorkerService` schema. Tests inject the in-memory
`createRouterTransport` from `@connectrpc/connect` to drive end-to-end
flows without sockets — see `test/worker-connect-transport.test.ts`.

## Bench

`bench/worker-throughput.ts` measures dispatcher overhead with a sink
transport. Useful for regression detection — see `bench/README.md`.
