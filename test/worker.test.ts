import { describe, expect, test } from "bun:test";

import {
  createWorker,
  type WorkerJob,
  type PendingRun,
} from "../packages/worker/src/worker";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const makeJob = (
  slug: string,
  handler?: (payload: unknown) => unknown,
): WorkerJob => ({
  slug,
  run: handler ?? (() => ({ result: "done" })),
});

const minimalClient = {
  operationsPromise: {} as Record<string, (input: unknown) => Promise<unknown>>,
  domainsPromise: {
    sdk: {} as Record<string, (input: unknown) => Promise<unknown>>,
  },
};

describe("createWorker", () => {
  test("start() resolves when signal is aborted", async () => {
    const controller = new AbortController();

    const worker = createWorker({
      client: minimalClient,
      jobs: [makeJob("test")],
      signal: controller.signal,
      pollIntervalMs: 10,
    });

    setTimeout(() => controller.abort(), 30);
    await worker.start();
    // If we reach here, start() resolved after abort
    expect(true).toBe(true);
  });

  test("activeCount starts at 0", () => {
    const worker = createWorker({
      client: minimalClient,
      jobs: [makeJob("test")],
    });
    expect(worker.activeCount()).toBe(0);
  });

  test("processedCount starts at 0", () => {
    const worker = createWorker({
      client: minimalClient,
      jobs: [makeJob("test")],
    });
    expect(worker.processedCount()).toBe(0);
  });

  test("dispatches jobs from pollForRuns to matching slugs", async () => {
    const controller = new AbortController();
    const received: unknown[] = [];

    const job = makeJob("process", (payload) => {
      received.push(payload);
      return { ok: true };
    });

    let pollCount = 0;
    const pollForRuns = (): Promise<readonly PendingRun[]> => {
      pollCount++;
      if (pollCount === 1) {
        return Promise.resolve([
          { runId: "r1", jobSlug: "process", payload: { x: 1 } },
          { runId: "r2", jobSlug: "process", payload: { x: 2 } },
        ]);
      }
      controller.abort();
      return Promise.resolve([]);
    };

    const worker = createWorker({
      client: minimalClient,
      jobs: [job],
      signal: controller.signal,
      pollIntervalMs: 10,
      pollForRuns,
    });

    await worker.start();
    await sleep(50); // wait for async jobs to finish

    expect(received).toHaveLength(2);
    expect(received[0]).toEqual({ x: 1 });
    expect(received[1]).toEqual({ x: 2 });
    expect(worker.processedCount()).toBe(2);
  });

  test("calls onFailure when job.run throws", async () => {
    const controller = new AbortController();
    let failureCaptured = false;

    const job: WorkerJob = {
      slug: "failing",
      run: () => {
        throw new Error("job failed");
      },
      onFailure: () => {
        failureCaptured = true;
      },
    };

    let pollCount = 0;
    const pollForRuns = (): Promise<readonly PendingRun[]> => {
      pollCount++;
      if (pollCount === 1) {
        return Promise.resolve([
          { runId: "r1", jobSlug: "failing", payload: {} },
        ]);
      }
      controller.abort();
      return Promise.resolve([]);
    };

    const worker = createWorker({
      client: minimalClient,
      jobs: [job],
      signal: controller.signal,
      pollIntervalMs: 10,
      pollForRuns,
    });

    await worker.start();
    await sleep(50);

    expect(failureCaptured).toBe(true);
    expect(worker.processedCount()).toBe(1);
  });

  test("ignores unknown job slugs from pollForRuns", async () => {
    const controller = new AbortController();

    let pollCount = 0;
    const pollForRuns = (): Promise<readonly PendingRun[]> => {
      pollCount++;
      if (pollCount === 1) {
        return Promise.resolve([
          { runId: "r1", jobSlug: "unknown-slug", payload: {} },
        ]);
      }
      controller.abort();
      return Promise.resolve([]);
    };

    const worker = createWorker({
      client: minimalClient,
      jobs: [makeJob("known")],
      signal: controller.signal,
      pollIntervalMs: 10,
      pollForRuns,
    });

    await worker.start();
    await sleep(30);

    expect(worker.processedCount()).toBe(0);
  });
});
