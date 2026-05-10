# Benchmarks

Micro-benchmarks for the `@strait/ts` SDK. These measure SDK-internal
overhead (decode → schema validate → run → encode → send) using an
in-memory transport — they intentionally exclude the gRPC layer and any
network cost so the numbers reflect *the SDK* and nothing else.

## Run

```bash
bun run bench                     # default: N=10_000 concurrency=8
bun run bench/worker-throughput.ts 50000 16
```

Results are written to `bench/.results/<timestamp>.json` and printed to
stdout.

## What's measured

`worker-throughput.ts` drives N synthetic `TaskAssignment`s through
`createDispatcher` against a sink `WorkerTransport`. Each task runs an
`echo` job that doubles a number — the work itself is trivial, so the
bench reports the dispatcher's per-task overhead.

Output fields:

| Field | Meaning |
| -- | -- |
| `wallMs` | Total wall time across all `N` tasks. |
| `throughputPerSec` | `N / wallMs * 1000`. |
| `latencyMs.p50/p95/p99/max` | Per-task wall time (ms) — payload decode through `transport.send` of the result. |

## Comparison

The point is regression detection, not absolute numbers. Re-run on the
same machine before/after a change. A 10-20% throughput drop usually
points at an accidental allocation in the dispatch hot path or an extra
async boundary — both have shown up during refactors.

For richer scenarios (real gRPC, multi-worker, server back-pressure), use
the integration tests under `test/worker-*.test.ts` as the starting
point. The bench is deliberately narrow.
