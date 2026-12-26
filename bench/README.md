# Benchmarks

Three small benchmarks of the SDK. They use no network and no Strait server. Use them to compare before and after a
change, on the same machine. CI does not check the numbers.

```bash
bun run bench                                   # worker and SSE, with the default sizes
bun run bench/worker-throughput.ts 50000 16     # calls (default 10000), slots (default 8)
bun run bench/sse-throughput.ts 20000 512       # events (default 10000), payload bytes (default 256)
bun run build && bun run bench/import-time.ts 7 # tries (default 7); needs Node on your PATH
```

## `worker-throughput.ts`

Sends N calls of an `echo` job to a worker, through the fake gateway of the tests (`test/worker/fake-gateway.ts`) over
the in-memory transport of Connect. It prints one JSON line with `seconds` and `callsPerSecond`. The worker also logs to
the console, and that time is part of the result.

## `sse-throughput.ts`

Reads an in-memory stream of N SSE events and prints events per second and the time per event. It has its own copy of a
simple parsing loop. It does not run the parser of the SDK (`src/client/sse-parser.ts`), so a change there does not show
here. Each run also writes its result to `bench/.results/sse-throughput-<time>.json`, which git ignores.

## `import-time.ts`

Times `import` of the built entries in `dist/`, and of `effect`, each in a new Node process. It prints the median and
fastest time, and the number of files loaded.
