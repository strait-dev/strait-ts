import { describe, expect, test } from "bun:test";

import { createWorker, WorkerError } from "../../src/worker";

/**
 * Live gRPC worker against a v2 Strait server (the gate, sdk.md section 4). Opt-in:
 *
 *   STRAIT_TEST_INTEGRATION=1 STRAIT_WORKER_ADDR=localhost:50051 STRAIT_API_KEY=<key> \
 *     bun test test/integration/grpc.integration.test.ts
 *
 * With a key that has the workers:connect scope, the worker registers on protocol 1.0. With a bad key
 * it stops with auth_failed instead of reconnecting forever.
 */
const ADDRESS = process.env.STRAIT_WORKER_ADDR ?? "localhost:50051";
const API_KEY = process.env.STRAIT_API_KEY;
const live = process.env.STRAIT_TEST_INTEGRATION === "1";

describe.skipIf(!live)(
  "SDK-066: live gRPC worker against a real server",
  () => {
    test.skipIf(API_KEY === undefined)(
      "SDK-066: registers on protocol 1.0 and drains",
      async () => {
        const worker = createWorker({
          address: ADDRESS,
          apiKey: API_KEY,
          jobs: [{ slug: "sdk-smoke", run: () => ({ ok: true }) }],
        });
        await worker.start();
        await worker.drain();
        await worker.closed;
      },
      20_000
    );

    test("SDK-070: a bad key stops the worker with auth_failed", async () => {
      const worker = createWorker({
        address: ADDRESS,
        apiKey: "sk_test_not_a_key",
        jobs: [],
      });
      const error = await worker.start().then(
        () => undefined,
        (e: unknown) => e
      );
      expect(error).toBeInstanceOf(WorkerError);
      expect((error as WorkerError).code).toBe("auth_failed");
    }, 20_000);
  }
);
