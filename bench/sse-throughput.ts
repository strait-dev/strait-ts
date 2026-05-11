/**
 * SSE engine throughput microbenchmark.
 *
 * Drives the parsing loop from `packages/react/src/sse/use-fetch-sse.ts`
 * directly against an in-memory stream of N events. We measure the
 * per-event cost of `TextDecoder.decode` → split → JSON.parse, which
 * is the dominant overhead on the React side after the O(n²) chunk
 * accumulation was eliminated in Phase 1C.
 *
 * Run: `bun run bench/sse-throughput.ts [N=10000] [BYTES=256]`.
 * Results land in `bench/.results/sse-throughput-<ts>.json`.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const N = Number(process.argv[2] ?? 10_000);
const PAYLOAD_BYTES = Number(process.argv[3] ?? 256);

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();

const buildFrame = (i: number, size: number): Uint8Array => {
  const padding = "x".repeat(Math.max(0, size - 64));
  const json = JSON.stringify({ seq: i, chunk: padding });
  return TEXT_ENCODER.encode(`data: ${json}\n\n`);
};

const buildStream = (count: number, size: number): ReadableStream<Uint8Array> => {
  let cursor = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (cursor >= count) {
        controller.close();
        return;
      }
      // Push frames in chunks of 64 to simulate network coalescing.
      const end = Math.min(count, cursor + 64);
      const parts: Uint8Array[] = [];
      for (let i = cursor; i < end; i++) {
        parts.push(buildFrame(i, size));
      }
      cursor = end;
      const total = parts.reduce((acc, p) => acc + p.byteLength, 0);
      const merged = new Uint8Array(total);
      let offset = 0;
      for (const p of parts) {
        merged.set(p, offset);
        offset += p.byteLength;
      }
      controller.enqueue(merged);
    },
  });
};

/**
 * Replica of the per-event parsing loop in use-fetch-sse.ts. Kept as a
 * stand-alone copy so the bench doesn't depend on a React runtime.
 */
const consumeStream = async (
  stream: ReadableStream<Uint8Array>,
  onEvent: (data: unknown) => void
): Promise<void> => {
  const reader = stream.getReader();
  let buffer = "";

  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    buffer += TEXT_DECODER.decode(value, { stream: true });
    const events = buffer.split("\n\n");
    buffer = events.pop() ?? "";

    for (const event of events) {
      if (!event.trim()) {
        continue;
      }
      let data = "";
      for (const line of event.split("\n")) {
        if (line.startsWith("data: ")) {
          data += line.slice(6);
        }
      }
      if (data) {
        try {
          onEvent(JSON.parse(data));
        } catch {
          onEvent(data);
        }
      }
    }
  }
};

const percentile = (sorted: readonly number[], p: number): number => {
  if (sorted.length === 0) {
    return 0;
  }
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
};

const main = async (): Promise<void> => {
  console.log(`sse-throughput: N=${N} payload=${PAYLOAD_BYTES}B`);

  const stream = buildStream(N, PAYLOAD_BYTES);
  const latencies: number[] = [];
  let last = performance.now();
  let received = 0;

  const wallStart = performance.now();
  await consumeStream(stream, () => {
    const now = performance.now();
    latencies.push(now - last);
    last = now;
    received++;
  });
  const wallMs = performance.now() - wallStart;

  if (received !== N) {
    console.warn(`expected ${N} events, got ${received}`);
  }

  const sorted = [...latencies].sort((a, b) => a - b);
  const result = {
    timestamp: new Date().toISOString(),
    tasks: received,
    payloadBytes: PAYLOAD_BYTES,
    wallMs,
    throughputPerSec: (received / wallMs) * 1000,
    latencyMs: {
      p50: percentile(sorted, 50),
      p95: percentile(sorted, 95),
      p99: percentile(sorted, 99),
      max: sorted[sorted.length - 1] ?? 0,
    },
  };

  const outDir = join(import.meta.dir, ".results");
  mkdirSync(outDir, { recursive: true });
  const ts = result.timestamp.replace(/[:.]/g, "-");
  const outFile = join(outDir, `sse-throughput-${ts}.json`);
  writeFileSync(outFile, JSON.stringify(result, null, 2));

  console.log(`  wall:        ${result.wallMs.toFixed(1)} ms`);
  console.log(`  throughput:  ${result.throughputPerSec.toFixed(0)} events/s`);
  console.log(`  latency p50: ${result.latencyMs.p50.toFixed(4)} ms`);
  console.log(`  latency p95: ${result.latencyMs.p95.toFixed(4)} ms`);
  console.log(`  latency p99: ${result.latencyMs.p99.toFixed(4)} ms`);
  console.log(`\nresults → ${outFile}`);
};

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
