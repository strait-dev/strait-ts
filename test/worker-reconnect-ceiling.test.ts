import { describe, expect, test } from "bun:test";

import type { StraitClientLike } from "../src/authoring/create-run-context-from-client";
import { createWorker } from "../src/worker";

/** A promise plus its resolver, for awaiting an event instead of sleeping. */
const deferred = <T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
} => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
};

// Immediate sleep: the reconnect loop's backoff delay is irrelevant to these
// tests, so collapse it to keep them deterministic regardless of machine load.
const immediateSleep = (): Promise<void> => Promise.resolve();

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
      factoryCalls += 1;
      throw new Error("connect refused");
    };

    let permanentFailureCalls = 0;
    const failed = deferred<number>();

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
      sleep: immediateSleep,
      onReconnect: (attempt) => reconnectAttempts.push(attempt),
      onPermanentFailure: (attempts) => {
        permanentFailureCalls += 1;
        failed.resolve(attempts);
      },
    });

    await worker.start();
    // Deterministic: resolves exactly when the loop gives up.
    const permanentFailureAttempts = await failed.promise;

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
      factoryCalls += 1;
      throw new Error("connect refused");
    };

    let permanentFailureCalls = 0;
    const TARGET_ATTEMPTS = 12;
    const reachedTarget = deferred<void>();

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
      sleep: immediateSleep,
      onReconnect: (attempt) => {
        // attempt is 0-indexed; stop once we've clearly kept retrying.
        if (attempt + 1 >= TARGET_ATTEMPTS) {
          reachedTarget.resolve();
        }
      },
      onPermanentFailure: () => {
        permanentFailureCalls += 1;
      },
    });

    await worker.start();
    // Deterministic: resolves once the loop has retried TARGET_ATTEMPTS times,
    // proving it never gives up (no maxAttempts ceiling).
    await reachedTarget.promise;
    await worker.stop();

    expect(permanentFailureCalls).toBe(0);
    expect(factoryCalls).toBeGreaterThan(5);
  });
});
