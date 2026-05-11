/**
 * Dispatch hot-path microbenchmark.
 *
 * Measures the cost of `decodePayload` (TextDecoder.decode → JSON.parse)
 * and `encodeOutput` (JSON.stringify → TextEncoder.encode) — the two
 * synchronous hot-paths inside `createDispatcher`. Establishes a per-op
 * baseline so future changes (e.g. swapping out singleton decoders) can
 * be compared.
 *
 * Run: `bun run bench/dispatch-microbench.ts [ITERATIONS=100000] [BYTES=4096]`.
 * Results land in `bench/.results/dispatch-microbench-<ts>.json`.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const ITERATIONS = Number(process.argv[2] ?? 100_000);
const PAYLOAD_BYTES = Number(process.argv[3] ?? 4_096);

const TEXT_DECODER = new TextDecoder();
const TEXT_ENCODER = new TextEncoder();

const buildPayload = (size: number): Uint8Array => {
  const filler = "a".repeat(Math.max(0, size - 32));
  return TEXT_ENCODER.encode(
    JSON.stringify({ kind: "echo", payload: filler })
  );
};

const decodePayload = (bytes: Uint8Array): unknown =>
  bytes.length === 0 ? null : JSON.parse(TEXT_DECODER.decode(bytes));

const encodeOutput = (value: unknown): Uint8Array =>
  TEXT_ENCODER.encode(JSON.stringify(value ?? null));

type OpResult = {
  readonly op: string;
  readonly iterations: number;
  readonly payloadBytes: number;
  readonly totalMs: number;
  readonly nsPerOp: number;
  readonly opsPerSec: number;
};

const time = (op: string, fn: () => void, iterations: number): OpResult => {
  // Warm-up
  for (let i = 0; i < Math.min(1000, iterations); i++) {
    fn();
  }

  const start = performance.now();
  for (let i = 0; i < iterations; i++) {
    fn();
  }
  const totalMs = performance.now() - start;

  return {
    op,
    iterations,
    payloadBytes: PAYLOAD_BYTES,
    totalMs,
    nsPerOp: (totalMs * 1_000_000) / iterations,
    opsPerSec: iterations / (totalMs / 1000),
  };
};

const main = (): void => {
  console.log(
    `dispatch-microbench: iterations=${ITERATIONS} payload=${PAYLOAD_BYTES}B`
  );

  const payload = buildPayload(PAYLOAD_BYTES);
  const output = { ok: true, doubled: 42, message: "lorem ipsum dolor sit amet" };

  const decodeResult = time("decodePayload", () => decodePayload(payload), ITERATIONS);
  const encodeResult = time("encodeOutput", () => encodeOutput(output), ITERATIONS);

  const summary = {
    timestamp: new Date().toISOString(),
    ops: [decodeResult, encodeResult],
  };

  const outDir = join(import.meta.dir, ".results");
  mkdirSync(outDir, { recursive: true });
  const ts = summary.timestamp.replace(/[:.]/g, "-");
  const outFile = join(outDir, `dispatch-microbench-${ts}.json`);
  writeFileSync(outFile, JSON.stringify(summary, null, 2));

  for (const r of summary.ops) {
    console.log(
      `  ${r.op.padEnd(16)} ${r.nsPerOp.toFixed(0).padStart(6)} ns/op   ${r.opsPerSec.toFixed(0).padStart(10)} ops/s`
    );
  }
  console.log(`\nresults → ${outFile}`);
};

main();
