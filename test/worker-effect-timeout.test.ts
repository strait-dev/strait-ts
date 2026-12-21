import { describe, expect, test } from "bun:test";

import type { StraitClientLike } from "../src/authoring/create-run-context-from-client";
import type { ErrorContext } from "../src/errors";
import { TaskRunError } from "../src/errors";
import { createWorker } from "../src/worker";
import type { TaskAssignment, TaskResult } from "../src/worker/types";
import { createFakeTransport } from "./worker-fake-transport";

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

const makeJwtForRun = (runId: string): string => {
  const header = Buffer.from(JSON.stringify({ alg: "none" })).toString(
    "base64url"
  );
  const body = Buffer.from(JSON.stringify({ run_id: runId })).toString(
    "base64url"
  );
  return `${header}.${body}.sig`;
};

const makeAssignment = (overrides: Partial<TaskAssignment>): TaskAssignment => {
  const runId = overrides.runId ?? "run_t";
  return {
    runId,
    jobSlug: "slow",
    queue: "default",
    payloadJson: new TextEncoder().encode(JSON.stringify({})),
    timeoutSecs: 1,
    runTokenJwt: makeJwtForRun(runId),
    hmacSignature: "sig",
    hmacTimestamp: "0",
    metadata: {},
    assignmentId: "asn_default",
    attempt: 1,
    ...overrides,
  };
};

describe("createWorker — Effect.timeoutFail enforcement", () => {
  test("job exceeding timeoutSecs is aborted; wire is sanitized; onError gets TaskRunError(timedOut)", async () => {
    const fake = createFakeTransport();
    const captured: Array<{ error: unknown; ctx: ErrorContext }> = [];

    let observedSignal: AbortSignal | undefined;

    const slowJob = {
      slug: "slow",
      run: (_payload: unknown, ctx: { signal: AbortSignal }) => {
        observedSignal = ctx.signal;
        return new Promise<unknown>((resolve) => {
          // Never resolves on its own — the dispatcher should time out.
          setTimeout(() => resolve("late"), 5000);
        });
      },
    };

    const resulted = deferred<TaskResult>();
    const worker = createWorker({
      workerId: "wkr_timeout",
      name: "timeout-worker",
      queues: ["default"],
      slotsTotal: 1,
      jobs: [slowJob],
      transportFactory: () => fake.transport,
      clientFactory: () => buildClient(),
      heartbeatIntervalMs: null,
      onError: (error, ctx) => captured.push({ error, ctx }),
      onTaskResult: (result) => resulted.resolve(result),
    });

    await worker.start();

    fake.push({
      kind: "task_assignment",
      value: makeAssignment({
        runId: "run_t",
        jobSlug: "slow",
        timeoutSecs: 1,
      }),
    });

    // Resolves exactly when the dispatcher sends the result after the 1s
    // timeout fires — deterministic, no fixed-margin race. (Bun's per-test
    // timeout is the safety net if it never fires.)
    const wire = await resulted.promise;
    expect(wire.status).toBe("failed");
    expect(wire.errorMessage).toBe("task execution failed");

    expect(captured.length).toBe(1);
    const err = captured[0]?.error;
    expect(err).toBeInstanceOf(TaskRunError);
    expect((err as TaskRunError).timedOut).toBe(true);
    expect(captured[0]?.ctx.phase).toBe("execution");
    expect(captured[0]?.ctx.runId).toBe("run_t");

    // The dispatcher should have aborted the controller it handed to the job
    // so user code tied to `ctx.signal` can unwind.
    expect(observedSignal?.aborted).toBe(true);

    await worker.stop();
  });

  test("timeoutSecs <= 0 disables the deadline — slow job still completes", async () => {
    const fake = createFakeTransport();

    const fastEnoughJob = {
      slug: "ok",
      run: async () => {
        await new Promise((r) => setTimeout(r, 30));
        return { done: true };
      },
    };

    const resulted = deferred<TaskResult>();
    const worker = createWorker({
      workerId: "wkr_no_deadline",
      name: "no-deadline-worker",
      queues: ["default"],
      slotsTotal: 1,
      jobs: [fastEnoughJob],
      transportFactory: () => fake.transport,
      clientFactory: () => buildClient(),
      heartbeatIntervalMs: null,
      onTaskResult: (result) => resulted.resolve(result),
    });

    await worker.start();

    fake.push({
      kind: "task_assignment",
      value: makeAssignment({
        runId: "run_ok",
        jobSlug: "ok",
        timeoutSecs: 0,
      }),
    });

    const wire = await resulted.promise;
    expect(wire.status).toBe("success");

    await worker.stop();
  });
});
