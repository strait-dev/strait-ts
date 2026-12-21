/**
 * Worker throughput micro-benchmark.
 *
 * Drives N job calls through a worker connected to the scripted fake gateway of the tests, over
 * Connect's in-memory transport with the binary codec, and measures calls per second. The point is
 * the SDK's overhead (decode, run, encode, send), not the network.
 *
 * Run: `bun run bench/worker-throughput.ts [N=10000] [SLOTS=8]`.
 */
import { create } from "@bufbuild/protobuf";
import { createWorker } from "../src/worker";
import { TaskAssignmentSchema } from "../src/worker/_generated/worker/v1/worker_pb";
import { makeFakeGateway, server } from "../test/worker/fake-gateway";

const N = Number(process.argv[2] ?? 10_000);
const SLOTS = Number(process.argv[3] ?? 8);

const gateway = makeFakeGateway();
const worker = createWorker({
  apiKey: "sk_bench",
  transport: gateway.transport,
  slots: SLOTS,
  heartbeatIntervalMs: 60_000,
  jobs: [{ slug: "echo", run: (input: unknown) => input }],
});
const starting = worker.start();
const stream = await gateway.nextStream();
await stream.next("registration");
stream.connect();
await starting;

const payload = new TextEncoder().encode(
  JSON.stringify({ i: 1, text: "x".repeat(256) })
);
const started = performance.now();
for (let i = 0; i < N; i++) {
  stream.send(
    server({
      payload: {
        case: "taskAssignment",
        value: create(TaskAssignmentSchema, {
          runId: `run_${i}`,
          assignmentId: `a_${i}`,
          jobSlug: "echo",
          attempt: 1,
          payloadJson: payload,
        }),
      },
    })
  );
}
for (let i = 0; i < N; i++) {
  await stream.next("taskResult", 60_000);
}
const seconds = (performance.now() - started) / 1000;
console.log(
  JSON.stringify({
    calls: N,
    slots: SLOTS,
    seconds,
    callsPerSecond: Math.round(N / seconds),
  })
);
await worker.stop();
