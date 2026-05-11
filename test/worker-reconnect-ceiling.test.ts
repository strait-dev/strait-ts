import { describe, expect, test } from "bun:test";

import type { StraitClientLike } from "../src/authoring/create-run-context-from-client";
import { createWorker } from "../src/worker";

const stubResolved = () => Promise.resolve(undefined);

const buildClient = (): StraitClientLike => ({
  domainsPromise: {
    sdk: {
      checkpointRun: stubResolved,
      heartbeatRun: stubResolved,
      progressRun: stubResolved,
      logRun: stubResolved,
      usageRun: stubResolved,
      toolCallRun: stubResolved,
      outputRun: stubResolved,
      waitForEventRun: stubResolved,
      spawnRun: stubResolved,
      continueRun: stubResolved,
      annotateRun: stubResolved,
      completeRun: stubResolved,
      failRun: stubResolved,
      stateRun: stubResolved,
      getStateByRunId: stubResolved,
      getStateByRunIdAndKey: stubResolved,
      deleteState: stubResolved,
      streamRun: stubResolved,
      memoryRun: stubResolved,
      getMemory: stubResolved,
      getMemoryByRunIdAndKey: stubResolved,
      deleteMemory: stubResolved,
    },
  },
});

describe("worker reconnect — maxAttempts ceiling", () => {
  test("stops after maxAttempts and fires onPermanentFailure", async () => {
    let factoryCalls = 0;
    const transportFactory = () => {
      factoryCalls++;
      throw new Error("connect refused");
    };

    let permanentFailureAttempts: number | undefined;
    let permanentFailureCalls = 0;

    const reconnectAttempts: number[] = [];

    const worker = createWorker({
      workerId: "wkr_ceiling",
      name: "ceiling-worker",
      queues: ["default"],
      slotsTotal: 1,
      jobs: [{ slug: "noop", run: () => undefined }],
      transportFactory,
      clientFactory: () => buildClient(),
      heartbeatIntervalMs: null,
      backoff: {
        initialDelayMs: 1,
        maxDelayMs: 1,
        multiplier: 1,
        jitter: 0,
        maxAttempts: 3,
      },
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      onReconnect: (attempt) => reconnectAttempts.push(attempt),
      onPermanentFailure: (attempts) => {
        permanentFailureCalls++;
        permanentFailureAttempts = attempts;
      },
    });

    await worker.start();
    // Allow the loop to spin through all retries.
    await new Promise((r) => setTimeout(r, 50));

    // Factory attempted on first start + 3 reconnects = 4.
    expect(factoryCalls).toBe(4);
    // Reconnect hook fired 3 times (attempts 0, 1, 2).
    expect(reconnectAttempts).toEqual([0, 1, 2]);
    // Permanent-failure fired exactly once with the attempt count.
    expect(permanentFailureCalls).toBe(1);
    expect(permanentFailureAttempts).toBe(3);

    await worker.stop();
  });

  test("undefined maxAttempts means no ceiling (legacy behavior)", async () => {
    let factoryCalls = 0;
    const transportFactory = () => {
      factoryCalls++;
      throw new Error("connect refused");
    };

    let permanentFailureCalls = 0;

    const worker = createWorker({
      workerId: "wkr_forever",
      name: "forever-worker",
      queues: ["default"],
      slotsTotal: 1,
      jobs: [{ slug: "noop", run: () => undefined }],
      transportFactory,
      clientFactory: () => buildClient(),
      heartbeatIntervalMs: null,
      backoff: {
        initialDelayMs: 1,
        maxDelayMs: 1,
        multiplier: 1,
        jitter: 0,
        // no maxAttempts
      },
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      onPermanentFailure: () => {
        permanentFailureCalls++;
      },
    });

    await worker.start();
    await new Promise((r) => setTimeout(r, 20));
    await worker.stop();

    expect(permanentFailureCalls).toBe(0);
    // Many attempts, never gave up.
    expect(factoryCalls).toBeGreaterThan(5);
  });
});
