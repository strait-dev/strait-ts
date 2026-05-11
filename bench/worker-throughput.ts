/**
 * Worker dispatch throughput micro-benchmark.
 *
 * Drives N synthetic task assignments through `createDispatcher` against
 * an in-memory transport, measuring per-task wall-clock latency. The
 * point is to sanity-check the SDK overhead (decode → schema → run →
 * encode → send) — not the gRPC transport itself.
 *
 * Run: `bun run bench/worker-throughput.ts [N=10000] [CONCURRENCY=8]`.
 * Results are written to `bench/.results/<timestamp>.json`.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { StraitClientLike } from "../src/authoring/create-run-context-from-client";
import { defineJob } from "../src/authoring/job";
import { zodSchema } from "../src/index";
import {
  type AnyWorkerJob,
  createDispatcher,
} from "../src/worker/dispatch";
import type {
  ServerMessage,
  TaskAssignment,
  WorkerTransport,
} from "../src/worker/types";

const N = Number(process.argv[2] ?? 10_000);
const CONCURRENCY = Number(process.argv[3] ?? 8);

const noop = async (): Promise<unknown> => undefined;
const stubSdk = new Proxy(
  {},
  { get: () => noop }
) as Record<string, (input?: unknown) => Promise<unknown>>;
const stubClient: StraitClientLike = { domainsPromise: { sdk: stubSdk } };

const echoSchema = zodSchema({
  parse: (input: unknown) => input as { i: number },
  toJSON: () => ({ type: "object" }),
});

const echoJob: AnyWorkerJob = defineJob({
  name: "Echo",
  slug: "echo",
  projectId: "proj_bench",
  executionMode: "worker",
  schema: echoSchema,
  run: (payload: { i: number }) => ({ doubled: payload.i * 2 }),
});

const sinkTransport = (): WorkerTransport => ({
  send: async () => undefined,
  receive: () =>
    (async function* () {
      await Promise.resolve();
    })() as AsyncIterable<ServerMessage>,
  close: async () => undefined,
});

const buildAssignment = (i: number): TaskAssignment => ({
  runId: `run_${i}`,
  jobSlug: "echo",
  queue: "default",
  payloadJson: new TextEncoder().encode(JSON.stringify({ i })),
  timeoutSecs: 60,
  runTokenJwt: "tok",
  hmacSignature: "",
  hmacTimestamp: "0",
  metadata: {},
});

const percentile = (sorted: readonly number[], p: number): number => {
  if (sorted.length === 0) {
    return 0;
  }
  const idx = Math.min(
    sorted.length - 1,
    Math.floor((p / 100) * sorted.length)
  );
  return sorted[idx];
};

type Result = {
  readonly tasks: number;
  readonly concurrency: number;
  readonly wallMs: number;
  readonly throughputPerSec: number;
  readonly latencyMs: { p50: number; p95: number; p99: number; max: number };
};

const runBench = async (): Promise<Result> => {
  const dispatch = createDispatcher(
    new Map([[echoJob.slug, echoJob]]),
    () => stubClient,
    sinkTransport()
  );

  const latencies: number[] = new Array(N);
  let next = 0;

  const wallStart = performance.now();

  const worker = async (): Promise<void> => {
    while (true) {
      const i = next++;
      if (i >= N) {
        return;
      }
      const t0 = performance.now();
      const handle = dispatch(buildAssignment(i));
      await handle.promise;
      latencies[i] = performance.now() - t0;
    }
  };

  await Promise.all(
    Array.from({ length: CONCURRENCY }, () => worker())
  );

  const wallMs = performance.now() - wallStart;
  const sorted = [...latencies].sort((a, b) => a - b);

  return {
    tasks: N,
    concurrency: CONCURRENCY,
    wallMs,
    throughputPerSec: (N / wallMs) * 1000,
    latencyMs: {
      p50: percentile(sorted, 50),
      p95: percentile(sorted, 95),
      p99: percentile(sorted, 99),
      max: sorted[sorted.length - 1] ?? 0,
    },
  };
};

const main = async (): Promise<void> => {
  console.log(`worker-throughput: N=${N} concurrency=${CONCURRENCY}`);

  // warm-up
  const dispatch = createDispatcher(
    new Map([[echoJob.slug, echoJob]]),
    () => stubClient,
    sinkTransport()
  );
  for (let i = 0; i < 200; i++) {
    await dispatch(buildAssignment(i)).promise;
  }

  const result = await runBench();

  const outDir = join(import.meta.dir, ".results");
  mkdirSync(outDir, { recursive: true });
  const outFile = join(outDir, `${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  writeFileSync(outFile, JSON.stringify(result, null, 2));

  console.log(`\nresults → ${outFile}`);
  console.log(`  wall:        ${result.wallMs.toFixed(1)} ms`);
  console.log(`  throughput:  ${result.throughputPerSec.toFixed(0)} tasks/s`);
  console.log(`  latency p50: ${result.latencyMs.p50.toFixed(3)} ms`);
  console.log(`  latency p95: ${result.latencyMs.p95.toFixed(3)} ms`);
  console.log(`  latency p99: ${result.latencyMs.p99.toFixed(3)} ms`);
  console.log(`  latency max: ${result.latencyMs.max.toFixed(3)} ms`);
};

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
