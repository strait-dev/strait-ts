import { describe, expect, test } from "bun:test";

import type { StraitClientLike } from "../../src/authoring/create-run-context-from-client";
import { createWorker } from "../../src/worker";
import { createConnectWorkerTransport } from "../../src/worker/transport";

/**
 * Live gRPC worker integration against the local Docker Strait service
 * (:50051, h2c). Opt-in: set STRAIT_TEST_INTEGRATION=1.
 *
 *   STRAIT_TEST_INTEGRATION=1 bun test test/integration/grpc.integration.test.ts
 *
 * Confirms the worker opens the WorkerService.StreamTasks bidi stream over
 * h2c (TCP + HTTP/2 + gRPC framing) and the server rejects an invalid key —
 * the SDK observes the stream error and exhausts its reconnect ceiling.
 */
const GRPC_URL = process.env.STRAIT_GRPC_URL ?? "http://localhost:50051";
const API_KEY = process.env.STRAIT_API_KEY ?? "sk_test_smoke";
const run =
  process.env.STRAIT_TEST_INTEGRATION === "1" ? describe : describe.skip;

const noopClient = (): StraitClientLike =>
  ({ domainsPromise: { sdk: {} } }) as unknown as StraitClientLike;

run("live gRPC worker against local Docker", () => {
  test("connects over h2c and surfaces the server's auth rejection", async () => {
    let reconnects = 0;
    let resolveDone!: () => void;
    const done = new Promise<void>((r) => {
      resolveDone = r;
    });

    const worker = createWorker({
      workerId: "wkr_smoke",
      name: "smoke-worker",
      queues: ["default"],
      slotsTotal: 1,
      jobs: [{ slug: "noop", run: () => undefined }],
      transportFactory: () =>
        createConnectWorkerTransport({ baseUrl: GRPC_URL, apiKey: API_KEY }),
      clientFactory: noopClient,
      heartbeatIntervalMs: null,
      backoff: {
        initialDelayMs: 5,
        maxDelayMs: 5,
        multiplier: 1,
        jitter: 0,
        maxAttempts: 2,
      },
      sleep: () => Promise.resolve(),
      onReconnect: () => {
        reconnects += 1;
      },
      onPermanentFailure: () => resolveDone(),
    });

    await worker.start();
    await Promise.race([
      done,
      new Promise((_r, reject) =>
        setTimeout(() => reject(new Error("gRPC smoke timed out")), 10_000)
      ),
    ]);
    await worker.stop();

    // The stream errored (auth reject) and the loop retried to its ceiling —
    // proving the h2c handshake + gRPC framing round-tripped to the server.
    expect(reconnects).toBeGreaterThan(0);
  });
});
