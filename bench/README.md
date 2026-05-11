# Benchmarks

Micro-benchmarks for the `@strait/ts` SDK. These measure SDK-internal
overhead (decode → schema validate → run → encode → send, SSE event
parsing, raw JSON codec) using in-memory streams — they intentionally
exclude any network or React rendering cost so the numbers reflect
*the SDK* and nothing else.

## Run

```bash
bun run bench                              # all three benches, default sizes
bun run bench/worker-throughput.ts 50000 16
bun run bench/sse-throughput.ts 20000 512
bun run bench/dispatch-microbench.ts 200000 4096
```

Each script writes its raw output to `bench/.results/<name>-<ts>.json`
and prints a summary to stdout. The checked-in
`bench/.results/baseline-0.5.json` aggregates a single run of all three
on the author's machine — diff future runs against it.

## What's measured

### `worker-throughput.ts`

Drives N synthetic `TaskAssignment`s through `createDispatcher` against
a sink `WorkerTransport`. Each task runs an `echo` job that doubles a
number — the work itself is trivial, so the bench reports the
dispatcher's per-task overhead (decode → schema validate → run →
encode → send).

### `sse-throughput.ts`

Builds an in-memory `ReadableStream<Uint8Array>` of N SSE frames and
drives the **exact parsing loop** from
`packages/react/src/sse/use-fetch-sse.ts` against it. The metric is the
per-event cost of `TextDecoder.decode(stream: true)` → split on
`"\n\n"` → strip `"data: "` → `JSON.parse`, which is the dominant
overhead on the React side now that the O(n²) chunk accumulation in
`use-llm-stream.ts` has been replaced with a ref + version counter
(Phase 1C).

### `dispatch-microbench.ts`

Times the two synchronous hot paths in `createDispatcher`:

- `decodePayload`: `TextDecoder.decode → JSON.parse`
- `encodeOutput`: `JSON.stringify → TextEncoder.encode`

Reports ns/op + ops/s for both. Establishes a baseline that future
allocation- or codec-related changes can be compared against.

## Output fields

| Field | Meaning |
| -- | -- |
| `wallMs` | Total wall time across all N items. |
| `throughputPerSec` | `N / wallMs * 1000`. |
| `latencyMs.p50/p95/p99/max` | Per-item wall time in ms. |
| `nsPerOp` (microbench) | Total ms / iterations, converted to ns. |

## Comparison

The point is **regression detection**, not absolute numbers. Re-run on
the same machine before/after a change. A 10-20% throughput drop
usually points at an accidental allocation in the dispatch hot path or
an extra async boundary — both have shown up during refactors. Use
`baseline-0.5.json` as the anchor and look for >15% movement on any
of the four headline numbers (worker throughput, SSE throughput,
decode ns/op, encode ns/op).

There is **no CI gate** on these numbers — they're an author's-machine
sanity check. Hardware matters: numbers from a Linux x64 server will
not match an M-series Mac, and a thermally throttled run is noisy.
Re-baseline if you change machines.

For richer scenarios (real gRPC, multi-worker, server back-pressure),
use the integration tests under `test/worker-*.test.ts` as the
starting point. The benches are deliberately narrow.
