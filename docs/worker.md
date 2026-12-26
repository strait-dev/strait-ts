# Worker

`@strait/ts/worker` runs jobs from a long-lived process. The worker opens one
gRPC stream to the Strait worker gateway (`WorkerService.StreamTasks`), says
which jobs and queues it serves, and gets calls pushed to it. It is the
counterpart of the serve handler: no public URL, no inbound HTTP.

The worker speaks worker protocol 1.0, pinned in
`contracts/proto/worker/v1/worker.proto`. Its behavior is checked against the
server's golden files in `contracts/testdata/protocol/1.0`.

## Start a worker

```ts
import { createWorker } from "@strait/ts/worker";

import { chargeOrder } from "./jobs";

const worker = createWorker({
  jobs: [chargeOrder],
  queues: ["billing"],
  slots: 4,
});

await worker.run();
```

`run()` makes the worker the whole process:

- It starts the worker, and drains it on `SIGTERM` and `SIGINT`: no new calls,
  and the running ones have up to `drainTimeout` to end.
- A second signal ends the process at once, with exit code 143 (`SIGTERM`) or
  130 (`SIGINT`). `npm run` and `bun run` pass a signal on that the process
  already got: two within half a second count as one.
- It resolves when the worker stopped, and never rejects. The exit code is 0
  after a drain and 1 after an error, which is in the log and in `closed`.
- Code after `run()`, such as closing a database, has 5 seconds. Then the
  process ends, also when a call ignored `ctx.signal`.
- When your own code calls `stop()` or `drain()`, the process goes on.

Give the host more time than `drainTimeout` before it kills the process, and add
those 5 seconds: `terminationGracePeriodSeconds: 60` for the default of 30 s on
Kubernetes, whose own default is 30.

To put a worker in a process that does other work, use its parts: `start()`,
`drain()`, `stop()` and `closed`. `start()` resolves once the gateway sends `connected`. `closed` resolves when the
worker stops cleanly and rejects with a `WorkerError` when it stops on an error.
When `stop()` or `drain()` ends the worker before it was ever connected,
`start()` rejects with the code `worker_stopped`: handle it when the process can
end early.

| Option | Default | What it is |
| --- | --- | --- |
| `apiKey` | `STRAIT_API_KEY` | The worker key. |
| `address` | `STRAIT_WORKER_ADDR` | The worker gateway, `host:port` or a URL. A bare host gets `https`; plain `http` is allowed only for local hosts, or with `allowHttp`. |
| `apiUrl` | `STRAIT_API_URL`, then `STRAIT_BASE_URL`, then `https://api.strait.dev` | The REST API, for large values and the run context. |
| `allowHttp` | `STRAIT_ALLOW_HTTP`, else `false` | Allows plain `http://` for a gateway and a REST API that are not local, such as `http://strait:50051`. See [Strait in your own network](./client.md#strait-in-your-own-network). |
| `signingSecret` | `STRAIT_SIGNING_SECRET` | The endpoint signing secret, or a list while one rotates. Unset accepts unsigned calls, and the log warns of it once. |
| `workerId` | `<hostname>-<random>` | Stable id of this process, at most 128 bytes. |
| `queues` | `["default"]` | The queues this worker takes calls from. |
| `slots` | `8` | Calls run at once, 1 to 1024. A call that was canceled or ran out of time counts until its code returns. |
| `heartbeatInterval` | `"10s"` | How often the worker reports its free slots. It also reports them at once when a [held slot](#results) changes them. |
| `drainTimeout` | `"30s"` | How long a drain waits for running calls. |
| `reconnect` | `{ initialDelay: "250ms", maxDelay: "30s", jitter: 0.25 }`, no limit | Reconnect backoff. |
| `logger` | the console, from `"info"` | Where the worker logs: a level, a function that gets each entry, or `false`. See [the log](#the-log). |
| `onNotice` | none | Told when the gateway asks for an upgrade or refuses a message. |
| `tools` | none | Typed tools from `defineTool`; see below. |
| `codeVersion` | `STRAIT_CODE_VERSION`, else the host's git commit, else `sha256:` of the definitions ([rule](./compatibility.md#code-versions)) | The build of the code, registered with the jobs, workflows and tools. A workflow call for another code version is answered `version_gone`. |
| `workflows` | none | The [workflows](./workflows.md) the worker runs, of either API flavor. |

A setting the worker cannot use fails `start()` with `worker_config_invalid` and
the name of the option and of its environment variable: a missing key or
address, a plain `http` URL for a host that is not local without `allowHttp`, an empty
`signingSecret`, `slots` or a time out of range, two jobs with one slug, a long
worker id.

## The log

The worker logs to the console: readable text on a terminal, one JSON object per
line elsewhere. Warnings and errors go to stderr, the rest to stdout.

- One line when it is connected, with the address, queues, slots and the number
  of jobs and workflows.
- A warning when it cannot connect or loses its connection, with the reason (the
  connection was refused, the host was not found, the certificate was refused, a
  timeout) and the next try. The same reason is logged again only after 10 s,
  20 s, 40 s and so on, up to 10 minutes. A line says when it is connected again.
- One entry for each failed attempt of a job, a workflow call, a step or a tool:
  run id, slug, attempt, step, code, the message and the stack of the error. A
  thrown value that is no `Error` is written out. A canceled call is no failure.

What a line never holds: the API key, signing secrets, run and connection
tokens, also when they are encoded or cut in lines, and the values of the input
and of the metadata of the call (each string or number of 8 or more
characters). A value that a schema refused is not printed, only its field. An
output is not printed. The rest of an error message is yours: do not put other
personal data in it. A secret of fewer than 4 characters cannot be told from a
word and stays.

```ts
import { createWorker, type LogEntry } from "@strait/ts/worker";

createWorker({ jobs: [], logger: "warn" }); // the console, from this level up
createWorker({ jobs: [], logger: false }); // silence
createWorker({
  jobs: [],
  logger: (entry: LogEntry) => {
    if (entry.event === "attempt_failed") console.error(entry.runId, entry.slug, entry.message, entry.stack);
  },
});
```

`onNotice` works with every `logger`.

Set `STRAIT_CODE_VERSION` to the build a worker runs, such as the git commit
(`STRAIT_CODE_VERSION=$(git rev-parse HEAD)`), unless the host gives its commit
(`GITHUB_SHA`, `RENDER_GIT_COMMIT`, `RAILWAY_GIT_COMMIT_SHA`, ...). Without
either, the version is the hash of the job definitions. The worker only knows
a job's slug and, for a `defineJob` job, its schemas: the hash does not change
when only the code inside a job does, so two builds can report one version.

## The stream

1. The worker sends its registration: protocol version `1.0`, SDK language and
   version, worker id, queues, slots, job slugs, or that it runs no jobs, and the
   calls it still holds from an earlier stream.
2. The gateway answers `connected` with the run token lifetime and the server's
   protocol range. Nothing else is sent before `connected`.
3. The worker sends its credits (`slots`), its tool catalog, and then a
   heartbeat every `heartbeatInterval`.
4. Each `task_assignment` is acknowledged at once, its signature is checked,
   and the job runs in a free slot. The result carries the run id, the
   assignment id, the attempt and the claim generation.
5. Before the connection token expires (`refresh_after_ms`) the worker asks for
   a new one, and retries every 10 s until it gets one.

The gateway ignores the tool catalog today; the worker sends it so it is ready
when the gateway reads it.

## Errors from the gateway

A gateway error carries a code. The worker acts on it:

| Code | What the worker does |
| --- | --- |
| `AUTH_FAILED`, `CREDENTIAL_ENDED` | Stops with a `WorkerError`; check the key. |
| `VERSION_INVALID`, `UPGRADE_REQUIRED`, `SERVER_OLDER` | Stops with a `WorkerError` that names the versions the server accepts. |
| `WORKER_ID_IN_USE` | Stops; give each process its own `workerId`. |
| `QUOTA_EXCEEDED` | Stops, unless the gateway sends `retry_after_ms`: then it waits and reconnects. |
| `INVALID_MESSAGE`, `OUTPUT_TOO_LARGE` | Does not send the message again; the stream stays open. |
| `STALE_ASSIGNMENT` | Drops the call; another worker owns it now. |
| `STREAM_STALLED`, `UNAVAILABLE`, `DRAINING`, `DISCONNECTED`, any other | Reconnects with backoff. |

Each `WorkerError` has a stable `code` and a message that says the fix.

## Results

- A return value is the output, as the JSON that `serve()` makes of it: a `Date`
  is its ISO string, `toJSON` is called and an `undefined` field is left out. A
  BigInt, NaN, Infinity, a cycle, a Map, a Set, a Promise or bytes fail the call
  with `strait.not_json` and the place of the value (`output.items[0].total`).
  Up to 1 MiB goes inline. Larger output is
  uploaded with `POST /v2/sdk/runs/{run_id}/values` and sent as a reference;
  above 10 MiB the call fails with `strait.value_too_large`.
- From the second attempt on, `ctx.lastCheckpoint` is what the run saved last with
  `ctx.checkpoint`, `ctx.lastCheckpointAt` when, and `ctx.previousError` the error of
  the attempt before, as behind `serve()`. A checkpoint of more than 64 KiB is left out.
- A payload sent by reference is read with `GET /v2/sdk/runs/{run_id}/values/{id}`
  and checked against its size and SHA-256.
- A thrown error fails the call with `failure_reason: JOB_ERROR` and is retried
  by the job's policy. An input the job's schema refuses fails with
  `NON_RETRYABLE`. Error text is cut at 8192 bytes.
- An error of a class of `defineError` is sent as a declared error with its type,
  retry choice and data.
- The call gets an `AbortSignal` that fires at the deadline, at the job timeout
  and when the gateway cancels the call. A canceled call sends no result.
- **Follow the signal.** It only asks your code to stop. A call that was canceled or ran out of
  time keeps its slot until its code returns, so that no more than `slots` calls run at once. Code
  that never returns holds the slot until the process ends. The worker tells Strait of a held slot
  at once, and Strait sends it that many calls less until the slot is free. A call that was on its way
  already waits in the worker, and its timeout runs while it waits. Pass the signal on (`fetch(url, { signal: ctx.signal })`)
  and check `ctx.signal.aborted` in long loops. In a workflow, `step.run` gives
  its function the same signal: `step.run("export", ({ signal }) => ...)`. A drain
  does not wait for such a call. A handler of `@strait/ts/effect` returns when its effect is
  interrupted: a promise inside it that ignores its signal goes on and holds no slot.

## Typed tools

A typed tool is a function the worker serves with a typed input and output.
`defineTool` takes any Standard Schema library (Zod, Valibot, ArkType) or an
Effect `Schema`. Import it from `@strait/ts`: a package that only defines tools
then needs none of the gRPC packages of the worker. A literal in what the
function returns is checked against the output schema, so a wrong one does not
compile:

```ts
import { Schema } from "effect";
import { defineTool } from "@strait/ts";
import { createWorker } from "@strait/ts/worker";

const refundOrder = defineTool(
  {
    name: "refund_order",
    description: "Refund an order.",
    input: Schema.Struct({
      order_id: Schema.String,
      card: Schema.optionalKey(Schema.Struct({ number: Schema.String })),
    }),
    output: Schema.Struct({ refund_id: Schema.String }),
    hiddenFields: ["/card/number"],
    timeout: "30s",
  },
  // Your refund call; pass the idempotency key so a retried call refunds once.
  async ({ order_id }, ctx) => ({ refund_id: `re_${order_id}_${ctx.idempotencyKey}` })
);

createWorker({ tools: [refundOrder] });
```

- At start the worker checks its tools with the gateway's rules: a name of 1 to
  64 letters, digits, `_` or `-`, unique and not a job's slug; an input that is
  a JSON Schema object; hidden fields the input has; and the size limits. A
  failure stops `start()` with `tool_catalog_invalid` and the fix.
- After `connected` it sends the catalog: each tool's name, description, hidden
  fields, timeout and the JSON Schema of its input, which comes through
  Standard JSON Schema. Wrap a Valibot schema with `toStandardJsonSchema` from
  `@valibot/to-json-schema`.
- The catalog goes with the worker's code version (`codeVersion`, default
  `STRAIT_CODE_VERSION`, else the host's git commit, else `sha256:` of the definitions). A new build registers its own version and catalog;
  calls already running on the old build finish there.
- A call whose job slug is a tool's name runs the tool. The input is checked
  before the function runs: a mismatch fails the call `NON_RETRYABLE` with the
  paths of the fields. The output is checked after: a mismatch fails the call
  with `strait.tool_output_invalid` and sends no output. A throw is a
  `JOB_ERROR`, retried by the policy. `ctx.signal` aborts at the deadline, at
  the tool's timeout and on cancel, and a late result is dropped.
  `ctx.idempotencyKey` is the same on every attempt.

The gateway ignores the catalog today, and the protocol does not yet say how a
tool call reaches a worker. Until it does, a tool call is an assignment whose
job slug is the tool's name.

## Drops and reconnects

When the stream drops, running calls keep running. The next registration
reports them as running with their claim generation, and results not yet
delivered go again. The failure count resets once a stream registers.

## Drain

`drain()` tells the gateway to stop sending calls, waits for running calls up to
`drainTimeout`, waits for `drain_confirmed` and closes the stream. When the
gateway drains the worker, the worker finishes its calls and reconnects.

Without a connection, `drain()` ends when no call runs and no result waits. A
result that waits is sent on the next stream, and `drain()` ends after
`drainTimeout` at the latest.

## Effect API

`src/worker/effect.ts` holds the same worker as Effect values, for the
`@strait/ts/effect` entry to export: `makeWorker`,
the `GatewayLink` service (the stream, one Connect call wrapped as an Effect
`Stream`), the `WorkerValues` service (large values) and the `WorkflowCalls`
service, which serves workflow calls: `createWorker({ workflows })` fills it
with the stream intake of `src/workflow/intake/stream.ts`, which reads the
`workflow_call` of an assignment as a call of workflow protocol 1.0, sends each
save as a `step_save` and reads pages of the journal and large values over the
REST API with the run token of the assignment. A worker without workflows
refuses a workflow call with a typed error, and `onNotice` hears of it.

## Tests

`test/worker/fake-gateway.ts` is a scripted gateway on Connect's in-memory
transport. It replays the golden messages from
`contracts/testdata/protocol/1.0`, and `test/worker/transport.test.ts` drives
the worker through it. `bench/worker-throughput.ts` measures calls per second
through the same fake.

## Keeping the proto in sync

The stubs in `src/worker/_generated` come from `contracts/proto` through
`bun run generate:proto` (buf with protoc-gen-es 2). See
[`docs/contracts.md`](./contracts.md#pinned-server-contracts).

`bun run test:matrix` runs the worker of the packed SDK as a process on Node 22,
24 and 26, Bun and Deno, against the same gateway behind a real HTTP/2 server,
plain and with TLS. `test/integration/gateway.sh` runs it against the Strait
server.
