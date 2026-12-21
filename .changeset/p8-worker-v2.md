---
"@strait/ts": minor
---

The worker speaks worker protocol 1.0. `createWorker({ jobs, queues, slots })` reads `STRAIT_API_KEY` and
`STRAIT_WORKER_ADDR`, waits for `connected`, sends credits, the tool catalog, heartbeats and token refreshes, echoes the
claim generation, sends declared errors and failure reasons, moves output over 1 MiB by reference and cancels by
assignment. A bad key or a protocol version the gateway refuses stops it with a typed `WorkerError`; `closed` reports it.
The stubs are regenerated with protoc-gen-es 2 from `contracts/`. Removed: `@strait/ts/worker/transport`,
`createDispatcher`, `drainTasks`, `computeBackoffMs`, `transportFactory`, `clientFactory` and the `tracing` hooks.
